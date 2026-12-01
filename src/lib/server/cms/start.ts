// Starting a site sync. Worker-safe: used by SvelteKit (connect, "Sync now") and the cron.
import { env } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from '../db/schema';
import { publish } from '../realtime';
import { topics } from '../../realtime/protocol';

type Db = DrizzleD1Database<typeof schema>;

/** A sync still marked running after this long is assumed dead and may be restarted. */
const STALE_MS = 15 * 60 * 1000;

export const cmsTopic = topics.cms;
export const collectionTopic = topics.collection;

export async function setSyncState(
	db: Db,
	siteId: string,
	patch: Partial<typeof schema.syncState.$inferInsert> & { status: 'idle' | 'running' | 'error' }
) {
	await db
		.insert(schema.syncState)
		.values({ siteId, ...patch })
		.onConflictDoUpdate({ target: schema.syncState.siteId, set: patch });
	await publish(`site:${siteId}`, [cmsTopic(siteId)]);
}

export async function startSync(db: Db, siteId: string, reason: 'connect' | 'manual' | 'cron') {
	const state = await db
		.select()
		.from(schema.syncState)
		.where(eq(schema.syncState.siteId, siteId))
		.get();
	if (
		state?.status === 'running' &&
		state.startedAt &&
		Date.now() - state.startedAt.getTime() < STALE_MS
	) {
		return { started: false as const, instanceId: state.instanceId };
	}
	const instance = await env.SITE_SYNC_WORKFLOW.create({
		id: `sync-${siteId}-${Date.now()}`,
		params: { siteId, mode: 'full', reason }
	});
	await setSyncState(db, siteId, {
		status: 'running',
		instanceId: instance.id,
		startedAt: new Date(),
		lastError: null
	});
	return { started: true as const, instanceId: instance.id };
}
