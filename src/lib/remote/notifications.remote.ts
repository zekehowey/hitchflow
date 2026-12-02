// The signed-in person's notifications and their choices about them.
import { command, query, getRequestEvent } from '$app/server';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { requireUser } from '#lib/server/guard.js';
import { schema } from '#lib/server/db/index.js';
import { emailConfigured } from '#lib/server/email.js';
import { publish } from '#lib/server/realtime.js';
import { topics } from '#lib/realtime/protocol.js';
import {
	KIND_LIST,
	NOTIFICATION_KINDS,
	prefsFor,
	type NotificationKind
} from '#lib/notifications.js';

const db = () => getRequestEvent().locals.db;
const n = schema.notifications;

export const myNotifications = query(async () => {
	const user = requireUser();
	const [items, unread] = await Promise.all([
		db()
			.select()
			.from(n)
			.where(and(eq(n.userId, user.id), eq(n.inApp, true)))
			.orderBy(desc(n.createdAt))
			.limit(30),
		db()
			.select({ count: sql<number>`count(*)` })
			.from(n)
			.where(and(eq(n.userId, user.id), eq(n.inApp, true), isNull(n.readAt)))
			.get()
	]);
	return {
		unread: unread?.count ?? 0,
		items: items.map((i) => ({
			id: i.id,
			kind: i.kind,
			title: i.title,
			body: i.body,
			href: i.href,
			read: !!i.readAt,
			createdAt: i.createdAt.toISOString()
		}))
	};
});

export const markRead = command(
	v.object({
		ids: v.optional(v.pipe(v.array(v.pipe(v.string(), v.maxLength(64))), v.maxLength(90)))
	}),
	async ({ ids }) => {
		const user = requireUser();
		await db()
			.update(n)
			.set({ readAt: new Date() })
			.where(and(eq(n.userId, user.id), isNull(n.readAt), ...(ids ? [inArray(n.id, ids)] : [])));
		await publish('deployment', [topics.notifications(user.id)], user.id);
		void myNotifications().refresh();
	}
);

export const notificationSettings = query(async () => {
	const user = requireUser();
	const row = await db()
		.select()
		.from(schema.notificationPrefs)
		.where(eq(schema.notificationPrefs.userId, user.id))
		.get();
	return {
		email: emailConfigured(),
		digestHour: row?.digestHour ?? 8,
		kinds: KIND_LIST.map((kind) => ({
			kind,
			label: NOTIFICATION_KINDS[kind].label,
			description: NOTIFICATION_KINDS[kind].description,
			...prefsFor(row?.prefs, kind)
		}))
	};
});

const Pref = v.object({ inApp: v.boolean(), email: v.picklist(['off', 'instant', 'digest']) });

export const saveNotificationSettings = command(
	v.object({
		prefs: v.record(v.picklist(KIND_LIST), Pref),
		digestHour: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(23))
	}),
	async ({ prefs, digestHour }) => {
		const user = requireUser();
		const clean = Object.fromEntries(
			Object.entries(prefs).filter(([k]) => KIND_LIST.includes(k as NotificationKind))
		);
		await db()
			.insert(schema.notificationPrefs)
			.values({ userId: user.id, prefs: clean, digestHour })
			.onConflictDoUpdate({
				target: schema.notificationPrefs.userId,
				set: { prefs: clean, digestHour }
			});
		void notificationSettings().refresh();
	}
);
