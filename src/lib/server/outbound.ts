// Outbound webhooks: review events sent to other services. Worker-safe (no $app imports).
//
// An event is stored once per matching hook as a delivery, then sent by the DeliveryWorkflow,
// which retries with backoff (about 15 minutes in all). JSON deliveries are signed so the
// receiver can check they came from this app; Slack and Discord get a readable message.
import { env } from 'cloudflare:workers';
import { and, eq, sql } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from './db/schema';
import { decryptString, encryptString, newId, randomToken } from './crypto';
import { hookSecretKey } from './secrets';
import { isPrivateHost } from './review/tokens';
import { publish } from './realtime';
import { topics } from '../realtime/protocol';

type Db = DrizzleD1Database<typeof schema>;

export const REVIEW_EVENTS = [
	'review.thread.created',
	'review.comment.created',
	'review.thread.status_changed',
	'review.thread.assigned',
	'review.round.closed'
] as const;
export type ReviewEventType = (typeof REVIEW_EVENTS)[number];

export const EVENT_LABELS: Record<ReviewEventType, string> = {
	'review.thread.created': 'New comment threads',
	'review.comment.created': 'Replies',
	'review.thread.status_changed': 'Status changes (resolved, reopened, in progress)',
	'review.thread.assigned': 'Assignments',
	'review.round.closed': 'Rounds closed'
};

export interface Person {
	id: string | null;
	name: string;
	guest: boolean;
}

/** The body of a JSON delivery. Ids are stable; names and text are as they were at the time. */
export interface OutboundEvent {
	id: string;
	type: ReviewEventType | 'ping';
	createdAt: string;
	site: { id: string; name: string };
	review?: { id: string; name: string; url: string };
	thread?: {
		id: string;
		number: number;
		status: string;
		visibility: string;
		priority: string;
		labels: string[];
		page: string;
		/** The page on the live site, for website reviews. */
		pageUrl: string | null;
		/** The thread in this app. */
		url: string;
		author: Person;
		assignee: { id: string; name: string } | null;
	};
	comment?: { id: string; body: string; internal: boolean; author: Person };
	change?: { field: 'status' | 'assignee'; from: string | null; to: string | null };
	round?: { closed: number; next: number; carriedOver: number };
	actor: Person;
}

// ------------------------------------------------------------------ addresses

/** Why a webhook address can't be used, or null. `dev` allows http://localhost for testing. */
export function hookUrlProblem(raw: string, dev = false): string | null {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return 'Enter a full address, starting with https://.';
	}
	const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
	if (dev && local && (url.protocol === 'http:' || url.protocol === 'https:')) return null;
	if (url.protocol !== 'https:') return 'The address must start with https://.';
	if (url.username || url.password) return 'Put credentials in the secret, not the address.';
	if (isPrivateHost(url.hostname)) return 'The address must be a public host name, not an IP.';
	return null;
}

/** An address with its secret parts hidden: Slack, Discord and webhook URLs are credentials. */
export function maskUrl(raw: string) {
	try {
		const url = new URL(raw);
		const parts = url.pathname.split('/').filter(Boolean);
		const more = parts.length > 1 || url.search;
		return `${url.origin}${parts[0] ? `/${parts[0]}` : ''}${more ? '/…' : ''}`;
	} catch {
		return '…';
	}
}

export const newHookSecret = () => `whsec_${randomToken(24)}`;
export const sealSecret = async (secret: string) => encryptString(await hookSecretKey(), secret);
export const openSecret = async (sealed: string) => decryptString(await hookSecretKey(), sealed);

// ------------------------------------------------------------------ bodies

const excerpt = (text: string, n = 280) =>
	text.length > n ? text.slice(0, n - 1).trimEnd() + '…' : text;

const STATUS_WORDS: Record<string, string> = {
	open: 'open',
	in_progress: 'in progress',
	resolved: 'resolved'
};

/** One line describing the event, and the link it is about. */
export function describe(e: OutboundEvent): { text: string; url: string | null } {
	const who = e.actor.name;
	const review = e.review?.name ?? 'a review';
	const t = e.thread;
	const where = t ? `#${t.number} in “${review}”` : `“${review}”`;
	switch (e.type) {
		case 'ping':
			return { text: `Test from Hitchflow: this webhook works for ${e.site.name}.`, url: null };
		case 'review.thread.created':
			return {
				text: `${who} commented on ${where} (${t?.page ?? ''}): “${excerpt(e.comment?.body ?? '')}”`,
				url: t?.url ?? null
			};
		case 'review.comment.created':
			return {
				text: `${who} replied to ${where}: “${excerpt(e.comment?.body ?? '')}”`,
				url: t?.url ?? null
			};
		case 'review.thread.status_changed':
			return {
				text: `${who} marked ${where} ${STATUS_WORDS[e.change?.to ?? ''] ?? e.change?.to}.`,
				url: t?.url ?? null
			};
		case 'review.thread.assigned':
			return {
				text: t?.assignee
					? `${who} assigned ${where} to ${t.assignee.name}.`
					: `${who} unassigned ${where}.`,
				url: t?.url ?? null
			};
		case 'review.round.closed': {
			const r = e.round;
			return {
				text: `${who} closed round ${r?.closed} of “${review}”. ${r?.carriedOver ?? 0} open ${r?.carriedOver === 1 ? 'comment moves' : 'comments move'} to round ${r?.next}.`,
				url: e.review?.url ?? null
			};
		}
	}
}

/** Slack and Discord read `<url|text>` and markdown links differently; escape their markup. */
const slackEscape = (s: string) =>
	s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function renderBody(format: 'json' | 'slack' | 'discord', e: OutboundEvent): string {
	if (format === 'json') return JSON.stringify(e);
	const { text, url } = describe(e);
	if (format === 'slack') {
		return JSON.stringify({
			text: slackEscape(text) + (url ? ` <${url}|Open>` : ''),
			unfurl_links: false
		});
	}
	return JSON.stringify({
		content: excerpt(text, 1800) + (url ? `\n${url}` : ''),
		allowed_mentions: { parse: [] }
	});
}

/** `t=<unix seconds>,v1=<hex HMAC-SHA-256 of "<t>.<body>">`, like Stripe's. */
export async function signature(secret: string, timestamp: number, body: string) {
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const mac = await crypto.subtle.sign(
		'HMAC',
		key,
		new TextEncoder().encode(`${timestamp}.${body}`)
	);
	const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
	return `t=${timestamp},v1=${hex}`;
}

// ------------------------------------------------------------------ sending

/** Stores the event for each matching hook and starts sending it. Never throws. */
export async function enqueue(
	db: Db,
	input: { siteId: string; projectId: string | null; event: OutboundEvent }
): Promise<number> {
	try {
		const hooks = await db
			.select({
				id: schema.outboundHooks.id,
				events: schema.outboundHooks.events,
				projectId: schema.outboundHooks.projectId
			})
			.from(schema.outboundHooks)
			.where(
				and(eq(schema.outboundHooks.siteId, input.siteId), eq(schema.outboundHooks.active, true))
			);
		const matching = hooks.filter(
			(h) =>
				h.events.includes(input.event.type) && (!h.projectId || h.projectId === input.projectId)
		);
		let queued = 0;
		// Each hook stands alone: one that can't be queued doesn't hold up the others.
		for (const hook of matching) {
			try {
				await queueDelivery(db, hook.id, input.event);
				queued++;
			} catch (error) {
				logFailure('outbound_enqueue_failed', error, { hookId: hook.id });
			}
		}
		return queued;
	} catch (error) {
		logFailure('outbound_enqueue_failed', error);
		return 0;
	}
}

function logFailure(event: string, error: unknown, extra: Record<string, unknown> = {}) {
	const reason = error instanceof Error ? error.cause : undefined;
	const cause =
		reason instanceof Error ? reason.message : reason ? JSON.stringify(reason) : undefined;
	const message = error instanceof Error ? error.message.split('\n')[0] : String(error);
	console.error(JSON.stringify({ event, error: message, cause, ...extra }));
}

/** One delivery, handed to the DeliveryWorkflow (or sent now if it can't start). */
export async function queueDelivery(db: Db, hookId: string, event: OutboundEvent) {
	const id = newId();
	await db
		.insert(schema.outboundDeliveries)
		.values({ id, hookId, event: event.type, payload: event as never });
	try {
		await env.DELIVERY_WORKFLOW.create({ id: `delivery-${id}`, params: { deliveryId: id } });
	} catch (error) {
		logFailure('outbound_workflow_failed', error, { deliveryId: id });
		const result = await attemptDelivery(db, id);
		if (!result.ok) await giveUp(db, id);
	}
	return id;
}

export type AttemptResult =
	| { ok: true; status?: number; skipped?: boolean }
	| { ok: false; retry: boolean; status?: number; error: string };

/** Client errors other than these mean the receiver won't take it, however often we try. */
const RETRYABLE = new Set([408, 409, 425, 429]);

/** Sends a delivery once and records the attempt. */
export async function attemptDelivery(db: Db, deliveryId: string): Promise<AttemptResult> {
	const row = await db
		.select({ delivery: schema.outboundDeliveries, hook: schema.outboundHooks })
		.from(schema.outboundDeliveries)
		.innerJoin(schema.outboundHooks, eq(schema.outboundHooks.id, schema.outboundDeliveries.hookId))
		.where(eq(schema.outboundDeliveries.id, deliveryId))
		.get();
	if (!row || row.delivery.status !== 'pending') return { ok: true, skipped: true };
	const { delivery, hook } = row;
	if (!hook.active && delivery.event !== 'ping') {
		await db
			.update(schema.outboundDeliveries)
			.set({ status: 'failed', error: 'The webhook is paused.', finishedAt: new Date() })
			.where(eq(schema.outboundDeliveries.id, deliveryId));
		return { ok: true, skipped: true };
	}

	const body = renderBody(hook.format, delivery.payload as unknown as OutboundEvent);
	const timestamp = Math.floor(Date.now() / 1000);
	let status: number | undefined;
	let problem: string | null = null;
	try {
		const response = await fetch(hook.url, {
			method: 'POST',
			body,
			redirect: 'manual',
			signal: AbortSignal.timeout(10_000),
			headers: {
				'content-type': 'application/json',
				'user-agent': 'Hitchflow-Webhooks/1',
				'x-hitchflow-event': delivery.event,
				'x-hitchflow-delivery': delivery.id,
				'x-hitchflow-signature': await signature(await openSecret(hook.secret), timestamp, body)
			}
		});
		status = response.status;
		await response.body?.cancel();
		if (status < 200 || status >= 300) problem = `The receiver answered ${status}.`;
	} catch (error) {
		problem =
			error instanceof Error && error.name === 'TimeoutError'
				? 'The receiver took longer than 10 seconds.'
				: `Could not reach the receiver: ${error instanceof Error ? error.message : String(error)}`;
	}

	const ok = !problem;
	const tell = () => publish(`site:${hook.siteId}`, [topics.hooks(hook.siteId)]);
	await db
		.update(schema.outboundDeliveries)
		.set({
			attempts: sql`${schema.outboundDeliveries.attempts} + 1`,
			responseStatus: status ?? null,
			error: problem,
			...(ok ? { status: 'delivered' as const, finishedAt: new Date() } : {})
		})
		.where(eq(schema.outboundDeliveries.id, deliveryId));
	if (ok) {
		await db
			.update(schema.outboundHooks)
			.set({ failures: 0, lastDeliveryAt: new Date() })
			.where(eq(schema.outboundHooks.id, hook.id));
		await tell();
		return { ok: true, status };
	}
	await tell();
	const retry = status === undefined || status >= 500 || RETRYABLE.has(status);
	return { ok: false, retry, status, error: problem! };
}

/** After the last attempt: the delivery failed; 20 failures in a row pause the hook. */
export async function giveUp(db: Db, deliveryId: string) {
	const row = await db
		.select({ delivery: schema.outboundDeliveries, siteId: schema.outboundHooks.siteId })
		.from(schema.outboundDeliveries)
		.innerJoin(schema.outboundHooks, eq(schema.outboundHooks.id, schema.outboundDeliveries.hookId))
		.where(eq(schema.outboundDeliveries.id, deliveryId))
		.get();
	if (!row || row.delivery.status !== 'pending') return;
	const { delivery, siteId } = row;
	await db
		.update(schema.outboundDeliveries)
		.set({ status: 'failed', finishedAt: new Date() })
		.where(eq(schema.outboundDeliveries.id, deliveryId));
	if (delivery.event === 'ping') {
		await publish(`site:${siteId}`, [topics.hooks(siteId)]);
		return;
	}
	await db
		.update(schema.outboundHooks)
		.set({
			failures: sql`${schema.outboundHooks.failures} + 1`,
			lastDeliveryAt: new Date(),
			active: sql`case when ${schema.outboundHooks.failures} + 1 >= 20 then 0 else ${schema.outboundHooks.active} end`
		})
		.where(eq(schema.outboundHooks.id, delivery.hookId));
	await publish(`site:${siteId}`, [topics.hooks(siteId)]);
}

/** Deliveries older than 30 days go (the cron calls this). */
export async function pruneDeliveries(db: Db) {
	await db
		.delete(schema.outboundDeliveries)
		.where(sql`${schema.outboundDeliveries.createdAt} < ${Date.now() - 30 * 86_400_000}`);
}
