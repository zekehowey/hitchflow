import { notify } from '../lib/server/notifications';
import { siteUsers } from '../lib/server/site-users';
import {
	DurableObject,
	WorkflowEntrypoint,
	type WorkflowEvent,
	type WorkflowStep
} from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/d1';
import { and, eq, inArray, sql } from 'drizzle-orm';
import * as schema from '../lib/server/db/schema';
import { clientForSite } from '../lib/server/webflow/access';
import { finishCollection, syncCollections, syncItemsPage } from '../lib/server/cms/sync';
import { collectionTopic, setSyncState } from '../lib/server/cms/start';
import { publish } from '../lib/server/realtime';
import { topics } from '../lib/realtime/protocol';
import { refreshItems } from '../lib/server/cms/sync';
import { secondaryLocales, siteLocales } from '../lib/server/locales';
import { siteShop } from '../lib/server/ecommerce/webflow';
import { siteAnalytics } from '../lib/server/analytics/webflow';
import { siteEnterprise } from '../lib/server/enterprise/webflow';
import { recordRevision } from '../lib/server/cms/history';
import type { ItemChange } from '../lib/server/webflow/webhooks';

const DEBOUNCE_MS = 5_000;

/**
 * One instance per connected site. Webhook deliveries call `enqueue`; bursts (a bulk import
 * fires one webhook per item) are coalesced: the first change in a quiet period sets an alarm,
 * later ones join it, and the alarm starts one targeted refresh for all of them.
 */
export class SiteSync extends DurableObject<Env> {
	async enqueue(siteId: string, change: ItemChange) {
		const pending = this.ctx.storage.kv.get<ItemChange[]>('pending') ?? [];
		const same = (p: ItemChange) =>
			p.itemId === change.itemId &&
			p.kind === change.kind &&
			(p.cmsLocaleId ?? null) === (change.cmsLocaleId ?? null);
		if (!pending.some(same)) {
			pending.push(change);
		}
		this.ctx.storage.kv.put('pending', pending.slice(-1000));
		this.ctx.storage.kv.put('siteId', siteId);
		if ((await this.ctx.storage.getAlarm()) === null) {
			await this.ctx.storage.setAlarm(Date.now() + DEBOUNCE_MS);
		}
	}

	pendingCount(): number {
		return (this.ctx.storage.kv.get<unknown[]>('pending') ?? []).length;
	}

	async alarm() {
		const pending = this.ctx.storage.kv.get<ItemChange[]>('pending') ?? [];
		if (pending.length === 0) return;
		this.ctx.storage.kv.delete('pending');
		const siteId = this.ctx.storage.kv.get<string>('siteId');
		if (!siteId) return;
		await this.env.SITE_SYNC_WORKFLOW.create({
			id: `hooks-${siteId}-${Date.now()}`,
			params: { siteId, mode: 'targeted', reason: 'webhook', changes: pending }
		});
	}
}

export interface SiteSyncParams {
	siteId: string;
	mode: 'full' | 'targeted';
	reason?: string;
	changes?: ItemChange[];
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

		if (event.payload.mode === 'targeted') {
			return this.targeted(event.payload.siteId, event.payload.changes ?? [], step);
		}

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
			// Secondary languages to copy too. A site without Localization has none; failing to read
			// them leaves translations as they were rather than failing the sync.
			const localeIds = await step.do('locales', retry, async () => {
				const s = await site();
				try {
					const locales = await siteLocales(db, s, () => clientForSite(s), { fresh: true });
					return secondaryLocales(locales).map((l) => l.cmsLocaleId);
				} catch {
					return null;
				}
			});
			// Whether the site has a shop (Webflow Ecommerce), for the sidebar. Never fails the sync.
			await step.do('shop', async () => {
				const s = await site();
				await siteShop(db, s, () => clientForSite(s), { fresh: true }).catch(() => null);
			});
			// Which analytics products it has (Analyze, AEO, Optimize). Never fails the sync.
			await step.do('analytics', async () => {
				const s = await site();
				await siteAnalytics(db, s, () => clientForSite(s), { fresh: true }).catch(() => null);
			});
			// Whether it's on Enterprise, and which betas it has. Never fails the sync.
			await step.do('enterprise', async () => {
				const s = await site();
				await siteEnterprise(db, s, () => clientForSite(s), { fresh: true }).catch(() => null);
			});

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
				for (const cmsLocaleId of localeIds ?? []) {
					let at: number | null = 0;
					while (at !== null) {
						const from: number = at;
						at = await step.do(`items ${collectionId} ${cmsLocaleId} @${from}`, retry, async () => {
							const s = await site();
							const result = await syncItemsPage(
								db,
								await clientForSite(s),
								siteId,
								collectionId,
								from,
								new Date(startedAt),
								cmsLocaleId
							);
							return result.next;
						});
					}
				}
				await step.do(`finish ${collectionId}`, async () => {
					await finishCollection(db, collectionId, new Date(startedAt), {
						keepTranslations: localeIds === null
					});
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
			await step.do('tell the managers', async () => {
				const row = await db
					.select({ name: schema.sites.name })
					.from(schema.sites)
					.where(eq(schema.sites.id, siteId))
					.get();
				const managers = await siteUsers(db, siteId, (policy, admin) => admin || policy.people);
				await notify(db, {
					userIds: managers.map((m) => m.id),
					kind: 'sync_failed',
					siteId,
					title: `Copying ${row?.name ?? 'a site'} from Webflow failed`,
					body: (error instanceof Error ? error.message : String(error)).slice(0, 300),
					href: `/s/${siteId}/cms`
				});
			});
			throw error;
		}
	}

	/** Applies webhook changes: re-reads changed items, removes deleted ones, tells open screens. */
	async targeted(siteId: string, changes: ItemChange[], step: WorkflowStep) {
		const db = drizzle(this.env.DB, { schema });
		const byCollection = new Map<string, ItemChange[]>();
		const unknownCollection: ItemChange[] = [];
		for (const change of changes) {
			if (change.collectionId) {
				byCollection.set(change.collectionId, [
					...(byCollection.get(change.collectionId) ?? []),
					change
				]);
			} else unknownCollection.push(change);
		}
		// Deliveries without a collection id: find the item's collection in the copy.
		if (unknownCollection.length) {
			const rows = await step.do('locate items', async () =>
				db
					.select({ id: schema.wfItems.id, collectionId: schema.wfItems.collectionId })
					.from(schema.wfItems)
					.where(
						and(
							eq(schema.wfItems.siteId, siteId),
							inArray(
								schema.wfItems.id,
								unknownCollection.map((c) => c.itemId)
							)
						)
					)
			);
			for (const change of unknownCollection) {
				const cid = rows.find((r) => r.id === change.itemId)?.collectionId;
				if (cid)
					byCollection.set(cid, [
						...(byCollection.get(cid) ?? []),
						{ ...change, collectionId: cid }
					]);
			}
		}
		let touched = 0;
		for (const [collectionId, list] of byCollection) {
			touched += await step.do(`refresh ${collectionId}`, retry, async () => {
				const site = await db.select().from(schema.sites).where(eq(schema.sites.id, siteId)).get();
				if (!site) return 0;
				const known = await db
					.select({ id: schema.wfCollections.id })
					.from(schema.wfCollections)
					.where(eq(schema.wfCollections.id, collectionId))
					.get();
				const client = await clientForSite(site);
				if (!known) await syncCollections(db, client, siteId, site.webflowSiteId);
				const deleted = list.filter((c) => c.kind === 'deleted').map((c) => c.itemId);
				// Changes in a secondary locale refresh that locale's copy; the rest, the primary's.
				const secondary = new Set(
					secondaryLocales(site.localesCache ?? []).map((l) => l.cmsLocaleId)
				);
				const localeOf = (c: ItemChange) =>
					c.cmsLocaleId && secondary.has(c.cmsLocaleId) ? c.cmsLocaleId : '';
				const byLocale = new Map<string, Set<string>>();
				for (const c of list) {
					if (c.kind === 'deleted' || deleted.includes(c.itemId)) continue;
					const ids = byLocale.get(localeOf(c)) ?? new Set<string>();
					ids.add(c.itemId);
					byLocale.set(localeOf(c), ids);
				}
				for (const [cmsLocaleId, ids] of byLocale) {
					await refreshItems(db, client, siteId, collectionId, [...ids], cmsLocaleId);
				}
				if (deleted.length) {
					// Deletes made in Hitchflow are gone from the copy already; only record the rest.
					const stillHere = await db
						.select({ id: schema.wfItems.id })
						.from(schema.wfItems)
						.where(
							and(
								eq(schema.wfItems.collectionId, collectionId),
								eq(schema.wfItems.localeId, ''),
								inArray(schema.wfItems.id, deleted)
							)
						);
					for (const { id: itemId } of stillHere) {
						await recordRevision(db, {
							siteId,
							collectionId,
							itemId,
							actorUserId: null,
							kind: 'delete'
						});
					}
					await db
						.delete(schema.wfItems)
						.where(
							and(
								eq(schema.wfItems.collectionId, collectionId),
								inArray(schema.wfItems.id, deleted)
							)
						);
				}
				await db
					.update(schema.wfCollections)
					.set({
						itemCount: sql`(select count(*) from ${schema.wfItems} where ${schema.wfItems.collectionId} = ${collectionId} and ${schema.wfItems.localeId} = '')`
					})
					.where(eq(schema.wfCollections.id, collectionId));
				await publish(`site:${siteId}`, [
					...list.map((c) => topics.item(siteId, collectionId, c.itemId)),
					topics.cms(siteId)
				]);
				return list.length;
			});
		}
		return { changes: touched };
	}
}
