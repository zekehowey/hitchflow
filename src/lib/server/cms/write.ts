// Writing CMS items to Webflow and keeping the D1 copy in step. Worker-safe (no $app imports).
//
// Saves are field-level: the editor sends only the fields someone changed, with the values
// those fields had when they opened the item. Webflow's current item is read first; a field
// that someone else changed in the meantime is a conflict (returned with their value), while
// changes to other fields go through untouched, so two people editing different fields of the
// same item never overwrite each other.
import { and, eq, sql } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from '../db/schema';
import type { WebflowClient } from '../webflow/client';
import { WebflowApiError } from '../webflow/client';
import type { WebflowItem } from '../webflow/types';
import { upsertItems } from './sync';
import { sameValue } from '../../cms/values';

type Db = DrizzleD1Database<typeof schema>;

export interface FieldConflict {
	slug: string;
	/** The value in Webflow now. */
	theirs: unknown;
}

export type SaveResult =
	| { ok: true; item: WebflowItem; previous: WebflowItem }
	| { ok: false; reason: 'conflict'; conflicts: FieldConflict[]; item: WebflowItem }
	| { ok: false; reason: 'deleted' };

export { sameValue };

const itemsPath = (collectionId: string) =>
	`/collections/${encodeURIComponent(collectionId)}/items`;

export async function readItem(
	client: WebflowClient,
	collectionId: string,
	itemId: string,
	cmsLocaleId = ''
) {
	try {
		return await client.request<WebflowItem>(
			'GET',
			`${itemsPath(collectionId)}/${encodeURIComponent(itemId)}`,
			cmsLocaleId ? { query: { cmsLocaleId } } : {}
		);
	} catch (e) {
		if (e instanceof WebflowApiError && e.status === 404) return null;
		throw e;
	}
}

async function store(
	db: Db,
	siteId: string,
	collectionId: string,
	items: WebflowItem[],
	cmsLocaleId = ''
) {
	await upsertItems(db, siteId, collectionId, items, new Date(), cmsLocaleId);
}

async function recount(db: Db, collectionId: string) {
	await db
		.update(schema.wfCollections)
		.set({
			itemCount: sql`(select count(*) from ${schema.wfItems} where ${schema.wfItems.collectionId} = ${collectionId} and ${schema.wfItems.localeId} = '')`
		})
		.where(eq(schema.wfCollections.id, collectionId));
}

const single = (response: WebflowItem | { items: WebflowItem[] }) =>
	'items' in response ? response.items[0] : response;

/**
 * Saves changed fields. `base` holds each changed field's value as the editor loaded it; pass
 * `force` slugs to overwrite fields the person chose "keep mine" for after a conflict. With
 * `cmsLocaleId`, saves that secondary locale's version of the item (a translation).
 */
export async function saveItem(
	db: Db,
	client: WebflowClient,
	input: {
		siteId: string;
		collectionId: string;
		itemId: string;
		fieldData: Record<string, unknown>;
		base: Record<string, unknown>;
		force?: string[];
		isDraft?: boolean;
		cmsLocaleId?: string;
	}
): Promise<SaveResult> {
	const locale = input.cmsLocaleId ?? '';
	const current = await readItem(client, input.collectionId, input.itemId, locale);
	if (!current) {
		await db.delete(schema.wfItems).where(
			and(
				eq(schema.wfItems.collectionId, input.collectionId),
				eq(schema.wfItems.id, input.itemId),
				// Gone from a secondary locale only removes that language's version.
				...(locale ? [eq(schema.wfItems.localeId, locale)] : [])
			)
		);
		if (!locale) await recount(db, input.collectionId);
		return { ok: false, reason: 'deleted' };
	}
	const force = new Set(input.force ?? []);
	const conflicts = Object.keys(input.fieldData)
		.filter((slug) => !force.has(slug))
		.filter((slug) => {
			const theirs = current.fieldData?.[slug];
			return !sameValue(theirs, input.base[slug]) && !sameValue(theirs, input.fieldData[slug]);
		})
		.map((slug) => ({ slug, theirs: current.fieldData?.[slug] ?? null }));
	if (conflicts.length) {
		await store(db, input.siteId, input.collectionId, [current], locale);
		return { ok: false, reason: 'conflict', conflicts, item: current };
	}

	const response = await client.request<WebflowItem | { items: WebflowItem[] }>(
		'PATCH',
		itemsPath(input.collectionId),
		{
			body: {
				items: [
					{
						id: input.itemId,
						...(locale ? { cmsLocaleId: locale } : {}),
						fieldData: input.fieldData,
						...(input.isDraft === undefined ? {} : { isDraft: input.isDraft })
					}
				]
			}
		}
	);
	const item = single(response);
	await store(db, input.siteId, input.collectionId, [item], locale);
	return { ok: true, item, previous: current };
}

export async function createItem(
	db: Db,
	client: WebflowClient,
	input: {
		siteId: string;
		collectionId: string;
		fieldData: Record<string, unknown>;
		isDraft: boolean;
		/** The Hitchflow user creating it, for "own items" roles. */
		createdBy?: string;
	}
): Promise<WebflowItem> {
	const response = await client.request<{ items: WebflowItem[] } | WebflowItem>(
		'POST',
		`${itemsPath(input.collectionId)}/insert`,
		{ body: { items: [{ fieldData: input.fieldData, isDraft: input.isDraft }] } }
	);
	const item = single(response);
	await store(db, input.siteId, input.collectionId, [item]);
	if (input.createdBy) {
		await db
			.update(schema.wfItems)
			.set({ createdBy: input.createdBy })
			.where(
				and(eq(schema.wfItems.collectionId, input.collectionId), eq(schema.wfItems.id, item.id))
			);
	}
	await recount(db, input.collectionId);
	return item;
}

/** Creates up to 100 items in one request (Webflow's limit), in the order given. */
export async function createItems(
	db: Db,
	client: WebflowClient,
	input: {
		siteId: string;
		collectionId: string;
		entries: Record<string, unknown>[];
		isDraft: boolean;
		createdBy?: string;
	}
): Promise<WebflowItem[]> {
	const response = await client.request<{ items: WebflowItem[] } | WebflowItem>(
		'POST',
		`${itemsPath(input.collectionId)}/insert`,
		{
			body: {
				items: input.entries.map((fieldData) => ({ fieldData, isDraft: input.isDraft }))
			}
		}
	);
	const items = 'items' in response ? response.items : [response];
	await store(db, input.siteId, input.collectionId, items);
	if (input.createdBy && items.length) {
		await db
			.update(schema.wfItems)
			.set({ createdBy: input.createdBy })
			.where(
				and(
					eq(schema.wfItems.collectionId, input.collectionId),
					sql`${schema.wfItems.id} in (select value from json_each(${JSON.stringify(items.map((i) => i.id))}))`
				)
			);
	}
	await recount(db, input.collectionId);
	return items;
}

/**
 * Writes fields to up to 100 items in one request. No conflict check: an import overwrites the
 * fields it maps on purpose, and leaves the others alone.
 */
export async function updateItems(
	db: Db,
	client: WebflowClient,
	input: {
		siteId: string;
		collectionId: string;
		changes: { id: string; fieldData: Record<string, unknown> }[];
		isDraft?: boolean;
	}
): Promise<WebflowItem[]> {
	const response = await client.request<WebflowItem | { items: WebflowItem[] }>(
		'PATCH',
		itemsPath(input.collectionId),
		{
			body: {
				items: input.changes.map((c) => ({
					id: c.id,
					fieldData: c.fieldData,
					...(input.isDraft === undefined ? {} : { isDraft: input.isDraft })
				}))
			}
		}
	);
	const items = 'items' in response ? response.items : [response];
	await store(db, input.siteId, input.collectionId, items);
	return items;
}

export type ItemAction =
	'publish' | 'unpublish' | 'archive' | 'unarchive' | 'draft' | 'ready' | 'delete';

/** Re-reads items from Webflow into D1 after a change whose response does not include them. */
async function reread(
	db: Db,
	client: WebflowClient,
	siteId: string,
	collectionId: string,
	ids: string[]
) {
	const found: WebflowItem[] = [];
	for (const id of ids) {
		const item = await readItem(client, collectionId, id);
		if (item) found.push(item);
	}
	await store(db, siteId, collectionId, found);
	return found;
}

/**
 * Publishes, unpublishes, archives, restores, drafts, queues or deletes items, up to 100 at a
 * time (Webflow's bulk limit). Returns per-item errors Webflow reported (e.g. archived items
 * cannot be published).
 */
export async function applyItemAction(
	db: Db,
	client: WebflowClient,
	input: { siteId: string; collectionId: string; itemIds: string[]; action: ItemAction }
): Promise<{ errors: string[] }> {
	const { siteId, collectionId, itemIds, action } = input;
	const path = itemsPath(collectionId);
	const errors: string[] = [];

	if (action === 'publish') {
		const result = await client.request<{ publishedItemIds?: string[]; errors?: unknown[] }>(
			'POST',
			`${path}/publish`,
			{
				body: { itemIds }
			}
		);
		errors.push(
			...(result.errors ?? []).map((e) => (typeof e === 'string' ? e : JSON.stringify(e)))
		);
		await reread(db, client, siteId, collectionId, itemIds);
	} else if (action === 'unpublish') {
		await client.request('DELETE', `${path}/live`, {
			body: { items: itemIds.map((id) => ({ id })) }
		});
		await reread(db, client, siteId, collectionId, itemIds);
	} else if (action === 'delete') {
		// Take published items off the live site first, then delete the staged items.
		const live = await db
			.select({ id: schema.wfItems.id })
			.from(schema.wfItems)
			.where(
				and(
					eq(schema.wfItems.collectionId, collectionId),
					eq(schema.wfItems.localeId, ''),
					sql`${schema.wfItems.lastPublished} is not null`
				)
			);
		const liveIds = new Set(live.map((r) => r.id));
		const unpublish = itemIds.filter((id) => liveIds.has(id));
		if (unpublish.length) {
			try {
				await client.request('DELETE', `${path}/live`, {
					body: { items: unpublish.map((id) => ({ id })) }
				});
			} catch (e) {
				// Already unpublished in Webflow: carry on with the delete.
				if (!(e instanceof WebflowApiError && e.status === 404)) throw e;
			}
		}
		await client.request('DELETE', path, { body: { items: itemIds.map((id) => ({ id })) } });
		for (const id of itemIds) {
			await db
				.delete(schema.wfItems)
				.where(and(eq(schema.wfItems.collectionId, collectionId), eq(schema.wfItems.id, id)));
		}
		await recount(db, collectionId);
	} else {
		const patch =
			action === 'archive'
				? { isArchived: true }
				: action === 'unarchive'
					? { isArchived: false }
					: action === 'draft'
						? { isDraft: true }
						: { isDraft: false };
		const response = await client.request<WebflowItem | { items: WebflowItem[] }>('PATCH', path, {
			body: { items: itemIds.map((id) => ({ id, fieldData: {}, ...patch })) }
		});
		const items = 'items' in response ? response.items : [response];
		await store(db, siteId, collectionId, items);
	}
	return { errors };
}

/**
 * Publishes one secondary locale's version of items, leaving other languages as they are, and
 * re-reads them. Returns per-item errors Webflow reported.
 */
export async function publishLocale(
	db: Db,
	client: WebflowClient,
	input: { siteId: string; collectionId: string; itemIds: string[]; cmsLocaleId: string }
): Promise<{ errors: string[] }> {
	const { siteId, collectionId, itemIds, cmsLocaleId } = input;
	const result = await client.request<{ errors?: unknown[] }>(
		'POST',
		`${itemsPath(collectionId)}/publish`,
		{ body: { items: itemIds.map((id) => ({ id, cmsLocaleIds: [cmsLocaleId] })) } }
	);
	const found: WebflowItem[] = [];
	for (const id of itemIds) {
		const item = await readItem(client, collectionId, id, cmsLocaleId);
		if (item) found.push(item);
	}
	await store(db, siteId, collectionId, found, cmsLocaleId);
	return {
		errors: (result.errors ?? []).map((e) => (typeof e === 'string' ? e : JSON.stringify(e)))
	};
}
