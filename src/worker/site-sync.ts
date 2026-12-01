import {
	DurableObject,
	WorkflowEntrypoint,
	type WorkflowEvent,
	type WorkflowStep
} from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/d1';
import { eq } from 'drizzle-orm';
import * as schema from '../lib/server/db/schema';
import { clientForSite } from '../lib/server/webflow/access';
import { finishCollection, syncCollections, syncItemsPage } from '../lib/server/cms/sync';
import { collectionTopic, setSyncState } from '../lib/server/cms/start';
import { publish } from '../lib/server/realtime';

const DEBOUNCE_MS = 5_000;

/**
 * One instance per connected site. Webhook deliveries call `enqueue`; bursts (a bulk import
 * fires one webhook per item) are coalesced by an alarm into a single targeted refresh.
 */
export class SiteSync extends DurableObject<Env> {
	enqueue(change: { collectionId?: string; itemId?: string; kind: string }) {
		const pending = this.ctx.storage.kv.get<(typeof change)[]>('pending') ?? [];
		pending.push(change);
		this.ctx.storage.kv.put('pending', pending);
		this.ctx.storage.kv.put('siteId', this.ctx.id.name ?? null);
		return this.ctx.storage.setAlarm(Date.now() + DEBOUNCE_MS);
	}

	pendingCount(): number {
		return (this.ctx.storage.kv.get<unknown[]>('pending') ?? []).length;
	}

	async alarm() {
		const pending = this.ctx.storage.kv.get<unknown[]>('pending') ?? [];
		if (pending.length === 0) return;
		this.ctx.storage.kv.delete('pending');
		const siteId = this.ctx.storage.kv.get<string>('siteId');
		if (!siteId) return;
		await this.env.SITE_SYNC_WORKFLOW.create({
			params: { siteId, mode: 'targeted', changes: pending }
		});
	}
}

export interface SiteSyncParams {
	siteId: string;
	mode: 'full' | 'targeted';
	reason?: string;
	changes?: unknown[];
}

const retry = {
	retries: { limit: 4, delay: '10 seconds' as const, backoff: 'exponential' as const },
	timeout: '5 minutes' as const
};

/**
 * Copies a site's CMS into D1: collections and fields, then every collection's items a page
 * (100) per step, then removes anything deleted in Webflow. Each step retries on its own,
 * and screens update as each collection finishes.
 */
export class SiteSyncWorkflow extends WorkflowEntrypoint<Env, SiteSyncParams> {
	async run(event: WorkflowEvent<SiteSyncParams>, step: WorkflowStep) {
		const { siteId } = event.payload;
		const db = drizzle(this.env.DB, { schema });
		const site = async () => {
			const row = await db.select().from(schema.sites).where(eq(schema.sites.id, siteId)).get();
			if (!row) throw new Error('site was disconnected');
			return row;
		};

		try {
			const startedAt = await step.do('begin', async () => {
				await setSyncState(db, siteId, {
					status: 'running',
					instanceId: event.instanceId,
					startedAt: new Date(),
					lastError: null,
					collectionsTotal: 0,
					collectionsDone: 0,
					itemsCopied: 0
				});
				return Date.now();
			});

			const collectionIds = await step.do('collections', retry, async () => {
				const s = await site();
				return syncCollections(db, await clientForSite(s), siteId, s.webflowSiteId);
			});
			await step.do('collections published', async () =>
				setSyncState(db, siteId, { collectionsTotal: collectionIds.length })
			);

			// Step results are replayed after a restart, so this running total stays exact.
			let copied = 0;
			for (const [index, collectionId] of collectionIds.entries()) {
				let offset: number | null = 0;
				while (offset !== null) {
					const at: number = offset;
					const before = copied;
					const page = await step.do(`items ${collectionId} @${at}`, retry, async () => {
						const s = await site();
						const result = await syncItemsPage(
							db,
							await clientForSite(s),
							siteId,
							collectionId,
							at,
							new Date(startedAt)
						);
						await setSyncState(db, siteId, { itemsCopied: before + result.count });
						return { next: result.next, count: result.count };
					});
					copied += page.count;
					offset = page.next;
				}
				await step.do(`finish ${collectionId}`, async () => {
					await finishCollection(db, collectionId, new Date(startedAt));
					await setSyncState(db, siteId, { collectionsDone: index + 1 });
					await publish(`site:${siteId}`, [collectionTopic(siteId, collectionId)]);
				});
			}

			await step.do('done', async () => {
				await setSyncState(db, siteId, {
					status: 'idle',
					finishedAt: new Date(),
					lastError: null
				});
			});
			return { collections: collectionIds.length, items: copied };
		} catch (error) {
			await step.do('record failure', async () => {
				const message = error instanceof Error ? error.message : String(error);
				await setSyncState(db, siteId, {
					status: 'error',
					finishedAt: new Date(),
					lastError: message.slice(0, 500)
				});
			});
			throw error;
		}
	}
}
