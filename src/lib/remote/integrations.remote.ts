// Integrations: outbound webhooks that send a site's review events to other services.
// Site managers with the Review module set them up.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, desc, eq, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { schema } from '#lib/server/db/index.js';
import { requireSite } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { newId } from '#lib/server/crypto.js';
import { publish } from '#lib/server/realtime.js';
import { topics } from '#lib/realtime/protocol.js';
import {
	EVENT_LABELS,
	REVIEW_EVENTS,
	attemptDelivery,
	giveUp,
	hookUrlProblem,
	newHookSecret,
	queueDelivery,
	sealSecret,
	type OutboundEvent
} from '#lib/server/outbound.js';

const db = () => getRequestEvent().locals.db;
const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const Name = v.pipe(v.string(), v.trim(), v.minLength(1, 'Give it a name.'), v.maxLength(80));
const Url = v.pipe(v.string(), v.trim(), v.maxLength(2000));
const Format = v.picklist(['json', 'slack', 'discord']);
const Events = v.pipe(
	v.array(v.picklist(REVIEW_EVENTS)),
	v.minLength(1, 'Pick at least one event.')
);

async function requireIntegrations(siteId: string) {
	const access = await requireSite(siteId);
	if (!access.policy.people || !access.policy.modules.review) {
		error(403, 'Only site managers with Review can set up integrations.');
	}
	return access;
}

/** The address with its secret parts hidden: Slack and Discord URLs are credentials. */
function maskUrl(raw: string) {
	try {
		const url = new URL(raw);
		const [first] = url.pathname.split('/').filter(Boolean);
		const more = url.pathname.split('/').filter(Boolean).length > 1 || url.search;
		return `${url.origin}${first ? `/${first}` : ''}${more ? '/…' : ''}`;
	} catch {
		return '…';
	}
}

function checkUrl(url: string) {
	// An app running on this machine (development) may send to local test receivers.
	const local = ['localhost', '127.0.0.1'].includes(getRequestEvent().url.hostname);
	const problem = hookUrlProblem(url, local);
	if (problem) error(400, problem);
}

async function hookOf(siteId: string, hookId: string) {
	const hook = await db()
		.select()
		.from(schema.outboundHooks)
		.where(and(eq(schema.outboundHooks.id, hookId), eq(schema.outboundHooks.siteId, siteId)))
		.get();
	if (!hook) error(404, 'Webhook not found.');
	return hook;
}

async function projectInSite(siteId: string, projectId: string | null | undefined) {
	if (!projectId) return null;
	const project = await db()
		.select({ id: schema.reviewProjects.id })
		.from(schema.reviewProjects)
		.where(and(eq(schema.reviewProjects.id, projectId), eq(schema.reviewProjects.siteId, siteId)))
		.get();
	if (!project) error(400, 'That review is not on this site.');
	return project.id;
}

const changed = (siteId: string, by: string) =>
	publish(`site:${siteId}`, [topics.hooks(siteId)], by);

export const listHooks = query(Id, async (siteId) => {
	await requireIntegrations(siteId);
	const d = schema.outboundDeliveries;
	const [hooks, latest, projects] = await Promise.all([
		db()
			.select()
			.from(schema.outboundHooks)
			.where(eq(schema.outboundHooks.siteId, siteId))
			.orderBy(schema.outboundHooks.createdAt),
		// Each hook's most recent delivery (SQLite takes the other columns from the max row).
		db()
			.select({
				hookId: d.hookId,
				status: d.status,
				attempts: d.attempts,
				responseStatus: d.responseStatus,
				at: sql<number>`max(${d.createdAt})`
			})
			.from(d)
			.innerJoin(schema.outboundHooks, eq(schema.outboundHooks.id, d.hookId))
			.where(eq(schema.outboundHooks.siteId, siteId))
			.groupBy(d.hookId),
		db()
			.select({ id: schema.reviewProjects.id, name: schema.reviewProjects.name })
			.from(schema.reviewProjects)
			.where(eq(schema.reviewProjects.siteId, siteId))
			.orderBy(schema.reviewProjects.name)
	]);
	const lastOf = new Map(latest.map((l) => [l.hookId, l]));
	return {
		hooks: hooks.map((h) => ({
			id: h.id,
			name: h.name,
			url: maskUrl(h.url),
			format: h.format,
			events: h.events,
			projectId: h.projectId,
			active: h.active,
			failures: h.failures,
			lastDeliveryAt: h.lastDeliveryAt?.toISOString() ?? null,
			lastAttempt: (() => {
				const last = lastOf.get(h.id);
				return last
					? {
							status: last.status,
							attempts: last.attempts,
							responseStatus: last.responseStatus,
							at: new Date(Number(last.at)).toISOString()
						}
					: null;
			})(),
			createdAt: h.createdAt.toISOString()
		})),
		projects,
		events: REVIEW_EVENTS.map((id) => ({ id, label: EVENT_LABELS[id] }))
	};
});

/** Creates a webhook. The signing secret is returned once, for the receiver to check with. */
export const createHook = command(
	v.object({
		siteId: Id,
		name: Name,
		url: Url,
		format: Format,
		events: Events,
		projectId: v.optional(v.nullable(Id))
	}),
	async ({ siteId, name, url, format, events, projectId }) => {
		const { user } = await requireIntegrations(siteId);
		checkUrl(url);
		const id = newId();
		const secret = newHookSecret();
		await db()
			.insert(schema.outboundHooks)
			.values({
				id,
				siteId,
				name,
				url,
				format,
				events: [...new Set(events)],
				projectId: await projectInSite(siteId, projectId),
				secret: await sealSecret(secret),
				createdBy: user.id
			});
		await audit(db(), {
			actorUserId: user.id,
			action: 'integration.hook.create',
			siteId,
			target: id,
			data: { name, format, events, host: new URL(url).host }
		});
		await changed(siteId, user.id);
		void listHooks(siteId).refresh();
		return { id, secret };
	}
);

export const updateHook = command(
	v.object({
		siteId: Id,
		hookId: Id,
		name: v.optional(Name),
		/** A new address; leave out to keep the current one. */
		url: v.optional(Url),
		format: v.optional(Format),
		events: v.optional(Events),
		projectId: v.optional(v.nullable(Id)),
		active: v.optional(v.boolean())
	}),
	async ({ siteId, hookId, name, url, format, events, projectId, active }) => {
		const { user } = await requireIntegrations(siteId);
		await hookOf(siteId, hookId);
		if (url) checkUrl(url);
		await db()
			.update(schema.outboundHooks)
			.set({
				...(name ? { name } : {}),
				...(url ? { url } : {}),
				...(format ? { format } : {}),
				...(events ? { events: [...new Set(events)] } : {}),
				...(projectId !== undefined ? { projectId: await projectInSite(siteId, projectId) } : {}),
				// Turning a paused hook back on starts its failure count again.
				...(active !== undefined ? { active, ...(active ? { failures: 0 } : {}) } : {})
			})
			.where(eq(schema.outboundHooks.id, hookId));
		await audit(db(), {
			actorUserId: user.id,
			action: 'integration.hook.update',
			siteId,
			target: hookId,
			data: { name, format, events, active, url: url ? new URL(url).host : undefined }
		});
		await changed(siteId, user.id);
		void listHooks(siteId).refresh();
	}
);

export const deleteHook = command(
	v.object({ siteId: Id, hookId: Id }),
	async ({ siteId, hookId }) => {
		const { user } = await requireIntegrations(siteId);
		const hook = await hookOf(siteId, hookId);
		await db().delete(schema.outboundHooks).where(eq(schema.outboundHooks.id, hookId));
		await audit(db(), {
			actorUserId: user.id,
			action: 'integration.hook.delete',
			siteId,
			target: hookId,
			data: { name: hook.name }
		});
		await changed(siteId, user.id);
		void listHooks(siteId).refresh();
	}
);

/** A new signing secret; the old one stops working at once. */
export const rotateHookSecret = command(
	v.object({ siteId: Id, hookId: Id }),
	async ({ siteId, hookId }) => {
		const { user } = await requireIntegrations(siteId);
		await hookOf(siteId, hookId);
		const secret = newHookSecret();
		await db()
			.update(schema.outboundHooks)
			.set({ secret: await sealSecret(secret) })
			.where(eq(schema.outboundHooks.id, hookId));
		await audit(db(), {
			actorUserId: user.id,
			action: 'integration.hook.rotate',
			siteId,
			target: hookId
		});
		return { secret };
	}
);

/** Sends a test event now and reports what the receiver said. */
export const testHook = command(
	v.object({ siteId: Id, hookId: Id }),
	async ({ siteId, hookId }) => {
		const { user, site } = await requireIntegrations(siteId);
		const hook = await hookOf(siteId, hookId);
		const event: OutboundEvent = {
			id: newId(),
			type: 'ping',
			createdAt: new Date().toISOString(),
			site: { id: siteId, name: site.name },
			actor: { id: user.id, name: user.name, guest: false }
		};
		const deliveryId = newId();
		await db()
			.insert(schema.outboundDeliveries)
			.values({ id: deliveryId, hookId: hook.id, event: 'ping', payload: event as never });
		const result = await attemptDelivery(db(), deliveryId);
		if (!result.ok) await giveUp(db(), deliveryId);
		return result.ok
			? { ok: true as const, status: result.status ?? null }
			: { ok: false as const, status: result.status ?? null, error: result.error };
	}
);

export const hookDeliveries = query(
	v.object({ siteId: Id, hookId: Id }),
	async ({ siteId, hookId }) => {
		await requireIntegrations(siteId);
		await hookOf(siteId, hookId);
		const d = schema.outboundDeliveries;
		const rows = await db()
			.select({
				id: d.id,
				event: d.event,
				status: d.status,
				attempts: d.attempts,
				responseStatus: d.responseStatus,
				error: d.error,
				createdAt: d.createdAt,
				finishedAt: d.finishedAt
			})
			.from(d)
			.where(eq(d.hookId, hookId))
			.orderBy(desc(d.createdAt))
			.limit(25);
		return rows.map((r) => ({
			...r,
			createdAt: r.createdAt.toISOString(),
			finishedAt: r.finishedAt?.toISOString() ?? null
		}));
	}
);

/** Sends a past delivery's event again, as a new delivery. */
export const redeliver = command(
	v.object({ siteId: Id, hookId: Id, deliveryId: Id }),
	async ({ siteId, hookId, deliveryId }) => {
		const { user } = await requireIntegrations(siteId);
		const hook = await hookOf(siteId, hookId);
		if (!hook.active) error(400, 'Turn the webhook on first.');
		const past = await db()
			.select()
			.from(schema.outboundDeliveries)
			.where(
				and(
					eq(schema.outboundDeliveries.id, deliveryId),
					eq(schema.outboundDeliveries.hookId, hookId)
				)
			)
			.get();
		if (!past) error(404, 'Delivery not found.');
		await queueDelivery(db(), hookId, past.payload as unknown as OutboundEvent);
		await changed(siteId, user.id);
	}
);
