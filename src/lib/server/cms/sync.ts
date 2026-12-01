// Copies a site's CMS from Webflow into D1. Each function is one small, retryable unit of
// work, so the SiteSync Workflow can run them as separate steps.
import { and, eq, inArray, lt, notInArray, sql } from 'drizzle-orm';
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

export function toItemRow(siteId: string, collectionId: string, item: WebflowItem, syncedAt: Date) {
	return {
		collectionId,
		id: item.id,
		localeId: item.cmsLocaleId ?? '',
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

/** Copies one page of a collection's (staged) items. Returns the next offset, or null at the end. */
export async function syncItemsPage(
	db: Db,
	client: WebflowClient,
	siteId: string,
	collectionId: string,
	offset: number,
	runStartedAt: Date
): Promise<{ next: number | null; total: number }> {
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
	const next = offset + (page.items?.length ?? 0);
	return { next: page.items?.length && next < total ? next : null, total };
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

/** Re-reads specific items after a write or webhook, without a full sync. */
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
	await upsertItems(db, siteId, collectionId, found, now);
	if (gone.length) {
		await db
			.delete(schema.wfItems)
			.where(and(eq(schema.wfItems.collectionId, collectionId), inArray(schema.wfItems.id, gone)));
	}
	return { found: found.length, gone: gone.length };
}
