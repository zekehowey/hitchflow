// Notifications: stored for the bell, pushed live, and emailed (instantly or in a daily digest)
// when a provider is configured. Never fails the action that caused it.
import { and, eq, gt, inArray, isNotNull, isNull, lt, or } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { schema } from './db';
import { newId } from './crypto';
import { publish } from './realtime';
import { appUrl, emailConfigured, sendEmail } from './email';
import { getBranding } from './branding';
import { topics } from '../realtime/protocol';
import { KIND_LIST, NOTIFICATION_KINDS, prefsFor, type NotificationKind } from '../notifications';

type Db = DrizzleD1Database<typeof schema>;

export interface NotifyInput {
	userIds: string[];
	kind: NotificationKind;
	siteId?: string | null;
	title: string;
	body?: string | null;
	/** A path in the app. */
	href?: string | null;
	/** Whoever caused it is never notified about their own action. */
	actorId?: string | null;
	/** The app's origin, for links in emails (falls back to APP_URL). */
	origin?: string | null;
}

function chunk<T>(list: T[], size: number) {
	const out: T[][] = [];
	for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
	return out;
}

async function prefsOf(db: Db, userIds: string[]) {
	const rows: (typeof schema.notificationPrefs.$inferSelect)[] = [];
	for (const part of chunk(userIds, 90)) {
		rows.push(
			...(await db
				.select()
				.from(schema.notificationPrefs)
				.where(inArray(schema.notificationPrefs.userId, part)))
		);
	}
	return new Map(rows.map((r) => [r.userId, r]));
}

export async function notify(db: Db, input: NotifyInput) {
	try {
		const ids = [...new Set(input.userIds)].filter((id) => id && id !== input.actorId);
		if (!ids.length) return;
		const prefs = await prefsOf(db, ids);
		const rows: (typeof schema.notifications.$inferInsert)[] = [];
		const instant: string[] = [];
		for (const userId of ids) {
			const p = prefsFor(prefs.get(userId)?.prefs, input.kind);
			if (!p.inApp && p.email === 'off') continue;
			rows.push({
				id: newId(),
				userId,
				siteId: input.siteId ?? null,
				kind: input.kind,
				title: input.title.slice(0, 300),
				body: input.body?.slice(0, 1000) ?? null,
				href: input.href ?? null,
				inApp: p.inApp
			});
			if (p.email === 'instant') instant.push(userId);
		}
		// 9 columns: 10 rows per insert stay under D1's 100 bound parameters.
		for (const part of chunk(rows, 10)) await db.insert(schema.notifications).values(part);
		for (const row of rows.filter((r) => r.inApp)) {
			await publish('deployment', [topics.notifications(row.userId)]);
		}
		if (instant.length && emailConfigured()) {
			await emailNow(
				db,
				rows.filter((r) => instant.includes(r.userId)),
				input.origin ?? appUrl()
			);
		}
	} catch (error) {
		console.error(
			JSON.stringify({ event: 'notify_failed', kind: input.kind, error: String(error) })
		);
	}
}

async function emailNow(
	db: Db,
	rows: (typeof schema.notifications.$inferInsert)[],
	origin: string | null
) {
	const users = await db
		.select({ id: schema.users.id, email: schema.users.email })
		.from(schema.users)
		.where(inArray(schema.users.id, rows.map((r) => r.userId).slice(0, 90)));
	const emailOf = new Map(users.map((u) => [u.id, u.email]));
	const product = await productName(db);
	for (const row of rows) {
		const to = emailOf.get(row.userId);
		if (!to) continue;
		const link = origin && row.href ? `\n\nOpen: ${origin}${row.href}` : '';
		const sent = await sendEmail({
			to,
			subject: `${row.title} · ${product}`,
			text: `${row.title}${row.body ? `\n\n${row.body}` : ''}${link}\n\nChange what you're emailed about: ${origin ?? ''}/account/notifications`
		});
		if (sent) {
			await db
				.update(schema.notifications)
				.set({ emailedAt: new Date() })
				.where(eq(schema.notifications.id, row.id));
		}
	}
}

async function productName(db: Db) {
	try {
		return (await getBranding(db as Parameters<typeof getBranding>[0])).productName;
	} catch {
		return 'Hitchflow';
	}
}

/**
 * Daily digests (run by the cron): for each person with digest kinds, once their hour has come
 * and at least 20 hours since the last one, everything not yet emailed in one message.
 */
export async function sendDigests(db: Db, now = new Date()) {
	if (!emailConfigured()) return { sent: 0 };
	const all = await db.select().from(schema.notificationPrefs);
	const origin = appUrl();
	const product = await productName(db);
	let sent = 0;
	for (const pref of all) {
		const kinds = KIND_LIST.filter((k) => prefsFor(pref.prefs, k).email === 'digest');
		if (!kinds.length || now.getUTCHours() < pref.digestHour) continue;
		if (pref.lastDigestAt && now.getTime() - pref.lastDigestAt.getTime() < 20 * 3600_000) continue;
		const since = pref.lastDigestAt ?? new Date(now.getTime() - 86_400_000);
		const items = await db
			.select()
			.from(schema.notifications)
			.where(
				and(
					eq(schema.notifications.userId, pref.userId),
					inArray(schema.notifications.kind, kinds),
					isNull(schema.notifications.emailedAt),
					gt(schema.notifications.createdAt, since)
				)
			)
			.limit(100);
		await db
			.update(schema.notificationPrefs)
			.set({ lastDigestAt: now })
			.where(eq(schema.notificationPrefs.userId, pref.userId));
		if (!items.length) continue;
		const user = await db
			.select({ email: schema.users.email })
			.from(schema.users)
			.where(eq(schema.users.id, pref.userId))
			.get();
		if (!user) continue;
		const lines = items.map(
			(n) =>
				`• ${n.title}${n.body ? ` — ${n.body.slice(0, 140)}` : ''}${origin && n.href ? `\n  ${origin}${n.href}` : ''}`
		);
		const ok = await sendEmail({
			to: user.email,
			subject: `${items.length} update${items.length === 1 ? '' : 's'} · ${product}`,
			text: `Here's what happened since your last digest:\n\n${lines.join('\n\n')}\n\nChange what you're emailed about: ${origin ?? ''}/account/notifications`
		});
		if (ok) {
			sent++;
			for (const part of chunk(
				items.map((i) => i.id),
				90
			)) {
				await db
					.update(schema.notifications)
					.set({ emailedAt: now })
					.where(inArray(schema.notifications.id, part));
			}
		}
	}
	return { sent };
}

/** Keeps the table small: read ones after 90 days, everything after a year. */
export async function pruneNotifications(db: Db, now = Date.now()) {
	const n = schema.notifications;
	await db
		.delete(n)
		.where(
			or(
				and(isNotNull(n.readAt), lt(n.createdAt, new Date(now - 90 * 86_400_000))),
				lt(n.createdAt, new Date(now - 365 * 86_400_000))
			)
		);
}

export const kindLabel = (kind: NotificationKind) => NOTIFICATION_KINDS[kind].label;
