// Starting a site sync. Worker-safe: used by SvelteKit (connect, first visit, "Sync now") and
// the cron.
import { env } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from '../db/schema';
import { publish } from '../realtime';
import { topics } from '../../realtime/protocol';
import { claimSync } from './sync';

type Db = DrizzleD1Database<typeof schema>;

export const cmsTopic = topics.cms;
export const collectionTopic = topics.collection;

export async function setSyncState(
	db: Db,
	siteId: string,
	patch: Partial<typeof schema.syncState.$inferInsert> & { status?: 'idle' | 'running' | 'error' }
) {
	await db
		.insert(schema.syncState)
		.values({ siteId, status: 'running', ...patch })
		.onConflictDoUpdate({ target: schema.syncState.siteId, set: patch });
	await publish(`site:${siteId}`, [cmsTopic(siteId)]);
}

export type SyncReason = 'connect' | 'first-visit' | 'manual' | 'cron';

/** Starts a full sync unless one is already running. */
export async function startSync(db: Db, siteId: string, reason: SyncReason) {
	if (!(await claimSync(db, siteId))) {
		const state = await db
			.select({ instanceId: schema.syncState.instanceId })
			.from(schema.syncState)
			.where(eq(schema.syncState.siteId, siteId))
			.get();
		return { started: false as const, instanceId: state?.instanceId ?? null };
	}
	try {
		const instance = await env.SITE_SYNC_WORKFLOW.create({
			id: `sync-${siteId}-${Date.now()}`,
			params: { siteId, mode: 'full', reason }
		});
		await setSyncState(db, siteId, { instanceId: instance.id });
		return { started: true as const, instanceId: instance.id };
	} catch (error) {
		await setSyncState(db, siteId, {
			status: 'error',
			finishedAt: new Date(),
			lastError: `Could not start the sync: ${error instanceof Error ? error.message : String(error)}`
		});
		throw error;
	}
}
