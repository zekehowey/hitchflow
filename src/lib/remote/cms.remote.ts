// CMS reads come from the D1 copy, so screens are fast and never spend Webflow rate limit.
// The copy is kept current by the SiteSync Workflow (on connect, every few hours, on demand)
// and, from the next PR, by our own writes and Webflow webhooks.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import * as v from 'valibot';
import { canManageSitePeople } from '#lib/access.js';
import { schema } from '#lib/server/db/index.js';
import { requireSite } from '#lib/server/guard.js';
import { startSync } from '#lib/server/cms/start.js';
import {
	itemStatus,
	referencedCollection,
	type CmsField,
	type ItemStatus
} from '#lib/cms/types.js';

const db = () => getRequestEvent().locals.db;
const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));

export interface SyncStatus {
	status: 'never' | 'idle' | 'running' | 'error';
	startedAt: string | null;
	finishedAt: string | null;
	lastError: string | null;
	collectionsTotal: number;
	collectionsDone: number;
	itemsCopied: number;
}

async function syncStatus(siteId: string): Promise<SyncStatus> {
	let row = await db()
		.select()
		.from(schema.syncState)
		.where(eq(schema.syncState.siteId, siteId))
		.get();
	if (!row) {
		// Never copied (a site connected before the CMS existed, or a failed start): start now
		// rather than make someone find a button. startSync is atomic, so this runs once.
		try {
			await startSync(db(), siteId, 'first-visit');
		} catch (e) {
			console.error(JSON.stringify({ event: 'sync_start_failed', siteId, error: String(e) }));
		}
		row = await db()
			.select()
			.from(schema.syncState)
			.where(eq(schema.syncState.siteId, siteId))
			.get();
	}
	return {
		status: row?.status ?? 'never',
		startedAt: row?.startedAt?.toISOString() ?? null,
		finishedAt: row?.finishedAt?.toISOString() ?? null,
		lastError: row?.lastError ?? null,
		collectionsTotal: row?.collectionsTotal ?? 0,
		collectionsDone: row?.collectionsDone ?? 0,
		itemsCopied: row?.itemsCopied ?? 0
	};
}

export const listCollections = query(Id, async (siteId) => {
	const { user, role } = await requireSite(siteId);
	const collections = await db()
		.select({
			id: schema.wfCollections.id,
			displayName: schema.wfCollections.displayName,
			singularName: schema.wfCollections.singularName,
			slug: schema.wfCollections.slug,
			fields: schema.wfCollections.fields,
			itemCount: schema.wfCollections.itemCount,
			lastUpdated: schema.wfCollections.lastUpdated,
			syncedAt: schema.wfCollections.syncedAt
		})
		.from(schema.wfCollections)
		.where(eq(schema.wfCollections.siteId, siteId))
		.orderBy(asc(schema.wfCollections.displayName));
	return {
		collections: collections.map(({ fields, syncedAt, ...c }) => ({
			...c,
			fieldCount: fields.length,
			syncedAt: syncedAt.toISOString()
		})),
		sync: await syncStatus(siteId),
		canSync: canManageSitePeople(user.role, role)
	};
});

async function loadCollection(siteId: string, collectionId: string) {
	const collection = await db()
		.select()
		.from(schema.wfCollections)
		.where(and(eq(schema.wfCollections.id, collectionId), eq(schema.wfCollections.siteId, siteId)))
		.get();
	if (!collection) error(404, 'Collection not found.');
	return collection;
}

const STATUSES = ['published', 'changes', 'draft', 'queued', 'archived'] as const;
const SORTS = ['name', 'updated', 'published', 'created'] as const;
const ITEMS_PER_PAGE = 50;

const t = schema.wfItems;
const statusWhere: Record<ItemStatus, SQL> = {
	archived: eq(t.isArchived, true),
	published: and(eq(t.isArchived, false), isNotNull(t.lastPublished), eq(t.isDraft, false))!,
	changes: and(eq(t.isArchived, false), isNotNull(t.lastPublished), eq(t.isDraft, true))!,
	draft: and(eq(t.isArchived, false), isNull(t.lastPublished), eq(t.isDraft, true))!,
	queued: and(eq(t.isArchived, false), isNull(t.lastPublished), eq(t.isDraft, false))!
};
const sortColumn = {
	name: sql`${t.name} collate nocase`,
	updated: t.lastUpdated,
	published: t.lastPublished,
	created: t.createdOn
};

/** The first Image (or MultiImage) field, used as the row thumbnail. */
function thumbnailPath(fields: CmsField[]): string | null {
	const image =
		fields.find((f) => f.type === 'Image') ?? fields.find((f) => f.type === 'MultiImage');
	if (!image || !/^[A-Za-z0-9_-]+$/.test(image.slug)) return null;
	return image.type === 'Image' ? `$."${image.slug}".url` : `$."${image.slug}"[0].url`;
}

export const listItems = query(
	v.object({
		siteId: Id,
		collectionId: Id,
		search: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(200)), ''),
		status: v.optional(v.picklist(['all', ...STATUSES]), 'all'),
		sort: v.optional(v.picklist(SORTS), 'updated'),
		dir: v.optional(v.picklist(['asc', 'desc']), 'desc'),
		page: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(10_000)), 1)
	}),
	async ({ siteId, collectionId, search, status, sort, dir, page }) => {
		await requireSite(siteId);
		const collection = await loadCollection(siteId, collectionId);

		const base = [eq(t.collectionId, collectionId), eq(t.localeId, '')];
		if (search) {
			const pattern = `%${search.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
			base.push(
				or(sql`${t.name} like ${pattern} escape '\\'`, sql`${t.slug} like ${pattern} escape '\\'`)!
			);
		}
		const where = and(...base, ...(status === 'all' ? [] : [statusWhere[status]]));

		const thumb = thumbnailPath(collection.fields);
		const order = dir === 'asc' ? asc : desc;
		const [rows, totals] = await Promise.all([
			db()
				.select({
					id: t.id,
					name: t.name,
					slug: t.slug,
					isDraft: t.isDraft,
					isArchived: t.isArchived,
					lastPublished: t.lastPublished,
					lastUpdated: t.lastUpdated,
					createdOn: t.createdOn,
					thumb: thumb
						? sql<string | null>`json_extract(${t.fieldData}, ${thumb})`
						: sql<null>`null`
				})
				.from(t)
				.where(where)
				.orderBy(order(sortColumn[sort]), asc(t.id))
				.limit(ITEMS_PER_PAGE)
				.offset((page - 1) * ITEMS_PER_PAGE),
			// Counts per status for the filter tabs, honouring the search.
			db()
				.select({
					all: sql<number>`count(*)`,
					...Object.fromEntries(
						STATUSES.map((s) => [
							s,
							sql<number>`coalesce(sum(case when ${statusWhere[s]} then 1 else 0 end), 0)`
						])
					)
				} as Record<'all' | ItemStatus, SQL.Aliased<number> | SQL<number>>)
				.from(t)
				.where(and(...base))
				.get()
		]);

		const counts = totals as Record<'all' | ItemStatus, number>;
		return {
			items: rows.map((r) => ({ ...r, status: itemStatus(r) })),
			counts,
			total: status === 'all' ? counts.all : counts[status],
			page,
			perPage: ITEMS_PER_PAGE
		};
	}
);

export const getItem = query(
	v.object({ siteId: Id, collectionId: Id, itemId: Id }),
	async ({ siteId, collectionId, itemId }) => {
		await requireSite(siteId);
		const collection = await loadCollection(siteId, collectionId);
		const item = await db()
			.select()
			.from(t)
			.where(and(eq(t.collectionId, collectionId), eq(t.id, itemId), eq(t.localeId, '')))
			.get();
		if (!item) error(404, 'Item not found. It may have been deleted in Webflow.');

		// Names of referenced items, so Reference fields can show and link to them.
		const refIds = new Set<string>();
		for (const field of collection.fields) {
			if (!referencedCollection(field)) continue;
			const value = item.fieldData[field.slug];
			for (const id of Array.isArray(value) ? value : [value]) {
				if (typeof id === 'string' && id) refIds.add(id);
			}
		}
		const refs = refIds.size
			? await db()
					.select({ id: t.id, name: t.name, collectionId: t.collectionId })
					.from(t)
					.where(and(eq(t.siteId, siteId), eq(t.localeId, ''), inArray(t.id, [...refIds])))
			: [];

		return {
			collection: {
				id: collection.id,
				displayName: collection.displayName,
				singularName: collection.singularName,
				fields: collection.fields
			},
			item: {
				id: item.id,
				name: item.name,
				slug: item.slug,
				fieldData: item.fieldData,
				isDraft: item.isDraft,
				isArchived: item.isArchived,
				lastPublished: item.lastPublished,
				lastUpdated: item.lastUpdated,
				createdOn: item.createdOn,
				syncedAt: item.syncedAt.toISOString(),
				status: itemStatus(item)
			},
			refs: Object.fromEntries(
				refs.map((r) => [r.id, { name: r.name, collectionId: r.collectionId }])
			)
		};
	}
);

export const syncNow = command(Id, async (siteId) => {
	const { user, role } = await requireSite(siteId);
	if (!canManageSitePeople(user.role, role)) {
		error(403, 'Only site managers and admins can start a sync.');
	}
	const result = await startSync(db(), siteId, 'manual');
	void listCollections(siteId).refresh();
	return result;
});
