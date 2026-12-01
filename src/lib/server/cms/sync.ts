// Copies a site's CMS from Webflow into D1. Each function is one small, retryable unit of
// work, so the SiteSync Workflow can run them as separate steps.
import { and, eq, inArray, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from '../db/schema';
import type { WebflowClient } from '../webflow/client';
import type {
	WebflowCollection,
	WebflowCollectionSummary,
	WebflowItem,
	WebflowItemList
} from '../webflow/types';
import type { CmsField } from '../../cms/types';
import { changedFields, recordRevision } from './history';

type Db = DrizzleD1Database<typeof schema>;

export const ITEMS_PAGE = 100;

export function toCmsField(f: WebflowCollection['fields'][number]): CmsField {
	return {
		id: f.id,
		slug: f.slug,
		displayName: f.displayName,
		type: f.type,
		isRequired: !!f.isRequired,
		isEditable: f.isEditable !== false,
		helpText: f.helpText ?? null,
		validations: f.validations ?? null
	};
}

/**
 * A D1 row for an item read without `cmsLocaleId`, which Webflow answers in the primary locale.
 * Webflow still sends the primary locale's id on each item, so it is not used as the key: the
 * primary locale is always stored as ''.
 */
export function toItemRow(siteId: string, collectionId: string, item: WebflowItem, syncedAt: Date) {
	return {
		collectionId,
		id: item.id,
		localeId: '',
		siteId,
		name: String(item.fieldData?.name ?? ''),
		slug: String(item.fieldData?.slug ?? ''),
		fieldData: item.fieldData ?? {},
		isDraft: !!item.isDraft,
		isArchived: !!item.isArchived,
		lastPublished: item.lastPublished ?? null,
		lastUpdated: item.lastUpdated ?? null,
		createdOn: item.createdOn ?? null,
		syncedAt
	};
}

/** Lists the site's collections, stores their fields, and drops collections deleted in Webflow. */
export async function syncCollections(
	db: Db,
	client: WebflowClient,
	siteId: string,
	webflowSiteId: string
) {
	const { collections } = await client.request<{ collections: WebflowCollectionSummary[] }>(
		'GET',
		`/sites/${encodeURIComponent(webflowSiteId)}/collections`,
		{ priority: 'background' }
	);
	const now = new Date();
	for (const summary of collections) {
		const details = await client.request<WebflowCollection>(
			'GET',
			`/collections/${encodeURIComponent(summary.id)}`,
			{ priority: 'background' }
		);
		const row = {
			id: details.id,
			siteId,
			displayName: details.displayName,
			singularName: details.singularName,
			slug: details.slug,
			fields: (details.fields ?? []).map(toCmsField),
			lastUpdated: details.lastUpdated ?? null,
			syncedAt: now
		};
		await db
			.insert(schema.wfCollections)
			.values(row)
			.onConflictDoUpdate({ target: schema.wfCollections.id, set: row });
	}
	const ids = collections.map((c) => c.id);
	await db
		.delete(schema.wfCollections)
		.where(
			ids.length
				? and(eq(schema.wfCollections.siteId, siteId), notInArray(schema.wfCollections.id, ids))
				: eq(schema.wfCollections.siteId, siteId)
		);
	return ids;
}

export async function upsertItems(
	db: Db,
	siteId: string,
	collectionId: string,
	items: WebflowItem[],
	syncedAt: Date
) {
	// D1 limits bound parameters per statement; 14 columns x 6 rows stays well under it.
	for (let i = 0; i < items.length; i += 6) {
		const rows = items
			.slice(i, i + 6)
			.map((item) => toItemRow(siteId, collectionId, item, syncedAt));
		await db
			.insert(schema.wfItems)
			.values(rows)
			.onConflictDoUpdate({
				target: [schema.wfItems.collectionId, schema.wfItems.id, schema.wfItems.localeId],
				set: {
					name: sql`excluded.name`,
					slug: sql`excluded.slug`,
					fieldData: sql`excluded.field_data`,
					isDraft: sql`excluded.is_draft`,
					isArchived: sql`excluded.is_archived`,
					lastPublished: sql`excluded.last_published`,
					lastUpdated: sql`excluded.last_updated`,
					createdOn: sql`excluded.created_on`,
					syncedAt: sql`excluded.synced_at`
				}
			});
	}
}

/**
 * Copies one page of a collection's (staged) items. Returns the next offset (null at the end),
 * how many items the page held, and the collection's total.
 */
export async function syncItemsPage(
	db: Db,
	client: WebflowClient,
	siteId: string,
	collectionId: string,
	offset: number,
	runStartedAt: Date
): Promise<{ next: number | null; count: number; total: number }> {
	const page = await client.request<WebflowItemList>(
		'GET',
		`/collections/${encodeURIComponent(collectionId)}/items`,
		{
			query: { offset, limit: ITEMS_PAGE },
			priority: 'background'
		}
	);
	await upsertItems(db, siteId, collectionId, page.items ?? [], runStartedAt);
	const total = page.pagination?.total ?? 0;
	const count = page.items?.length ?? 0;
	const next = offset + count;
	return { next: count && next < total ? next : null, count, total };
}

/** A sync still marked running after this long is assumed dead and may be restarted. */
export const STALE_SYNC_MS = 15 * 60 * 1000;

/**
 * Marks a site's sync as running unless one already is. Atomic, so two tabs opening the CMS at
 * once (or a click during the cron) start one Workflow, not two. Returns whether we claimed it.
 */
export async function claimSync(db: Db, siteId: string, now = new Date()): Promise<boolean> {
	const fresh = {
		status: 'running' as const,
		instanceId: null,
		startedAt: now,
		finishedAt: null,
		lastError: null,
		collectionsTotal: 0,
		collectionsDone: 0,
		itemsCopied: 0
	};
	const claimed = await db
		.insert(schema.syncState)
		.values({ siteId, ...fresh })
		.onConflictDoUpdate({
			target: schema.syncState.siteId,
			set: fresh,
			setWhere: or(
				ne(schema.syncState.status, 'running'),
				lt(schema.syncState.startedAt, new Date(now.getTime() - STALE_SYNC_MS))
			)
		})
		.returning({ siteId: schema.syncState.siteId });
	return claimed.length > 0;
}

/** Removes items deleted in Webflow (not seen by this run) and stores the item count. */
export async function finishCollection(db: Db, collectionId: string, runStartedAt: Date) {
	await db
		.delete(schema.wfItems)
		.where(
			and(eq(schema.wfItems.collectionId, collectionId), lt(schema.wfItems.syncedAt, runStartedAt))
		);
	const row = await db
		.select({ n: sql<number>`count(*)` })
		.from(schema.wfItems)
		.where(and(eq(schema.wfItems.collectionId, collectionId), eq(schema.wfItems.localeId, '')))
		.get();
	await db
		.update(schema.wfCollections)
		.set({ itemCount: row?.n ?? 0 })
		.where(eq(schema.wfCollections.id, collectionId));
}

/**
 * Re-reads specific items after a write or webhook, without a full sync. Changes made in Webflow
 * since the copy was taken go into the item's history.
 */
export async function refreshItems(
	db: Db,
	client: WebflowClient,
	siteId: string,
	collectionId: string,
	itemIds: string[]
) {
	const now = new Date();
	const found: WebflowItem[] = [];
	const gone: string[] = [];
	for (const id of itemIds) {
		try {
			found.push(
				await client.request<WebflowItem>(
					'GET',
					`/collections/${encodeURIComponent(collectionId)}/items/${encodeURIComponent(id)}`
				)
			);
		} catch (e) {
			if ((e as { status?: number }).status === 404) gone.push(id);
			else throw e;
		}
	}
	const previous = found.length
		? await db
				.select({ id: schema.wfItems.id, fieldData: schema.wfItems.fieldData })
				.from(schema.wfItems)
				.where(
					and(
						eq(schema.wfItems.collectionId, collectionId),
						eq(schema.wfItems.localeId, ''),
						inArray(
							schema.wfItems.id,
							found.map((i) => i.id)
						)
					)
				)
		: [];
	for (const item of found) {
		const old = previous.find((p) => p.id === item.id);
		const diff = old ? changedFields(old.fieldData, item.fieldData ?? {}) : null;
		if (diff) {
			await recordRevision(db, {
				siteId,
				collectionId,
				itemId: item.id,
				actorUserId: null,
				kind: 'webflow',
				...diff
			});
		}
	}
	await upsertItems(db, siteId, collectionId, found, now);
	if (gone.length) {
		await db
			.delete(schema.wfItems)
			.where(and(eq(schema.wfItems.collectionId, collectionId), inArray(schema.wfItems.id, gone)));
	}
	return { found: found.length, gone: gone.length };
}
