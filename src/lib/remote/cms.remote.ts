// CMS reads come from the D1 copy, so screens are fast and never spend Webflow rate limit.
// The copy is kept current by the SiteSync Workflow (on connect, every few hours, on demand)
// and, from the next PR, by our own writes and Webflow webhooks.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import * as v from 'valibot';
import { canManageSitePeople, cmsAccess } from '#lib/access.js';
import { schema } from '#lib/server/db/index.js';
import { requireSite } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { publish } from '#lib/server/realtime.js';
import { startSync } from '#lib/server/cms/start.js';
import { refreshItems } from '#lib/server/cms/sync.js';
import { applyItemAction, createItem as create, saveItem as save } from '#lib/server/cms/write.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { WebflowApiError } from '#lib/server/webflow/client.js';
import { topics } from '#lib/realtime/protocol.js';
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
		canSync: canManageSitePeople(user.role, role),
		access: cmsAccess(user.role, role)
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

/** A collection's fields, for the new-item form. */
export const getCollection = query(
	v.object({ siteId: Id, collectionId: Id }),
	async ({ siteId, collectionId }) => {
		const { user, role } = await requireSite(siteId);
		const c = await loadCollection(siteId, collectionId);
		return {
			id: c.id,
			displayName: c.displayName,
			singularName: c.singularName,
			fields: c.fields,
			access: cmsAccess(user.role, role)
		};
	}
);

const STATUSES = ['published', 'changes', 'draft', 'queued', 'archived'] as const;
const SORTS = ['name', 'updated', 'published', 'created'] as const;
const ITEMS_PER_PAGE = 50;

const t = schema.wfItems;
// Mirrors itemStatus() in #lib/cms/types.
const savedSincePublish = sql`julianday(${t.lastUpdated}) > julianday(${t.lastPublished}) + 1.0 / 86400`;
const statusWhere: Record<ItemStatus, SQL> = {
	archived: eq(t.isArchived, true),
	published: and(
		eq(t.isArchived, false),
		isNotNull(t.lastPublished),
		eq(t.isDraft, false),
		sql`not (${savedSincePublish})`
	)!,
	changes: and(eq(t.isArchived, false), isNotNull(t.lastPublished), eq(t.isDraft, true))!,
	draft: and(eq(t.isArchived, false), isNull(t.lastPublished), eq(t.isDraft, true))!,
	queued: and(
		eq(t.isArchived, false),
		eq(t.isDraft, false),
		or(isNull(t.lastPublished), savedSincePublish)
	)!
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
		const { user, role } = await requireSite(siteId);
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
			),
			access: cmsAccess(user.role, role)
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

/** Items to pick in a Reference or MultiReference field: by search, or by id to show picks. */
export const searchItems = query(
	v.object({
		siteId: Id,
		collectionId: Id,
		search: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(200)), ''),
		ids: v.optional(v.pipe(v.array(Id), v.maxLength(100)))
	}),
	async ({ siteId, collectionId, search, ids }) => {
		await requireSite(siteId);
		await loadCollection(siteId, collectionId);
		const where = [eq(t.collectionId, collectionId), eq(t.localeId, '')];
		if (ids) where.push(inArray(t.id, ids.length ? ids : ['']));
		else if (search) {
			const pattern = `%${search.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
			where.push(sql`${t.name} like ${pattern} escape '\\'`);
		}
		const rows = await db()
			.select({
				id: t.id,
				name: t.name,
				slug: t.slug,
				isDraft: t.isDraft,
				isArchived: t.isArchived,
				lastPublished: t.lastPublished,
				lastUpdated: t.lastUpdated
			})
			.from(t)
			.where(and(...where))
			.orderBy(sql`${t.name} collate nocase`)
			.limit(ids ? 100 : 20);
		return rows.map((r) => ({ id: r.id, name: r.name, slug: r.slug, status: itemStatus(r) }));
	}
);

// ------------------------------------------------------------------------------ writing

/** Turns a Webflow error into a message for the person who clicked. */
function explain(e: unknown): never {
	if (e instanceof WebflowApiError) {
		if (e.isAuthError) error(400, "Webflow rejected this site's token. Reconnect the site.");
		if (e.isForbidden) {
			error(403, "This site's Webflow token can't write to the CMS. Reconnect it with cms:write.");
		}
		if (e.status === 429) error(429, 'Webflow is busy for this site. Try again in a moment.');
		const details = (e.details ?? [])
			.map((d) =>
				d && typeof d === 'object'
					? [(d as { param?: string }).param, (d as { description?: string }).description]
							.filter(Boolean)
							.join(': ')
					: String(d)
			)
			.filter(Boolean);
		error(e.status >= 500 ? 502 : 400, `Webflow said: ${[e.message, ...details].join(' — ')}`);
	}
	throw e;
}

async function writer(siteId: string, collectionId: string, need: 'edit' | 'publish' | 'delete') {
	const access = await requireSite(siteId);
	if (!cmsAccess(access.user.role, access.role)[need]) {
		error(403, `Your role on this site cannot ${need} CMS items.`);
	}
	const collection = await loadCollection(siteId, collectionId);
	return { ...access, collection, client: await clientForSite(access.site) };
}

/** Only fields the collection has and lets people edit. */
function checkFields(fields: CmsField[], data: Record<string, unknown>) {
	const editable = new Set(fields.filter((f) => f.isEditable).map((f) => f.slug));
	const unknown = Object.keys(data).filter((slug) => !editable.has(slug));
	if (unknown.length) error(400, `These fields can't be edited: ${unknown.join(', ')}.`);
}

async function announce(
	siteId: string,
	collectionId: string,
	itemIds: string[],
	by: string,
	counts = false
) {
	await publish(
		`site:${siteId}`,
		[
			...itemIds.map((id) => topics.item(siteId, collectionId, id)),
			...(counts ? [topics.cms(siteId)] : [])
		],
		by
	);
}

const FieldData = v.record(v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,100}$/)), v.unknown());

export const saveItem = command(
	v.object({
		siteId: Id,
		collectionId: Id,
		itemId: Id,
		fieldData: FieldData,
		base: FieldData,
		force: v.optional(v.array(v.string())),
		/** true: hold the changes back as a draft; false: queue them for the next publish. */
		isDraft: v.optional(v.boolean()),
		/** Publish the item right after saving. */
		publish: v.optional(v.boolean())
	}),
	async (input) => {
		const { user, site, collection, client } = await writer(
			input.siteId,
			input.collectionId,
			input.publish ? 'publish' : 'edit'
		);
		checkFields(collection.fields, input.fieldData);
		const { db } = getRequestEvent().locals;
		let result;
		try {
			result =
				Object.keys(input.fieldData).length || input.isDraft !== undefined
					? await save(db, client, { ...input, siteId: site.id })
					: ({ ok: true } as const);
			if (result.ok && input.publish) {
				await applyItemAction(db, client, {
					siteId: site.id,
					collectionId: input.collectionId,
					itemIds: [input.itemId],
					action: 'publish'
				});
			}
		} catch (e) {
			explain(e);
		}
		if (result.ok) {
			await audit(db, {
				actorUserId: user.id,
				action: input.publish ? 'cms.item.publish' : 'cms.item.update',
				siteId: site.id,
				target: input.itemId,
				data: { collection: collection.displayName, fields: Object.keys(input.fieldData) }
			});
		}
		await announce(
			site.id,
			input.collectionId,
			[input.itemId],
			user.id,
			!result.ok && result.reason === 'deleted'
		);
		void getItem({
			siteId: site.id,
			collectionId: input.collectionId,
			itemId: input.itemId
		}).refresh();
		if (result.ok) return { ok: true as const };
		if (result.reason === 'deleted') return { ok: false as const, reason: 'deleted' as const };
		return { ok: false as const, reason: 'conflict' as const, conflicts: result.conflicts };
	}
);

export const createItem = command(
	v.object({
		siteId: Id,
		collectionId: Id,
		fieldData: FieldData,
		isDraft: v.boolean(),
		publish: v.optional(v.boolean())
	}),
	async (input) => {
		const { user, site, collection, client } = await writer(
			input.siteId,
			input.collectionId,
			input.publish ? 'publish' : 'edit'
		);
		checkFields(collection.fields, input.fieldData);
		const { db } = getRequestEvent().locals;
		let id: string;
		try {
			const item = await create(db, client, { ...input, siteId: site.id });
			id = item.id;
			if (input.publish) {
				await applyItemAction(db, client, {
					siteId: site.id,
					collectionId: input.collectionId,
					itemIds: [id],
					action: 'publish'
				});
			}
		} catch (e) {
			explain(e);
		}
		await audit(db, {
			actorUserId: user.id,
			action: 'cms.item.create',
			siteId: site.id,
			target: id,
			data: { collection: collection.displayName, name: input.fieldData.name }
		});
		await announce(site.id, input.collectionId, [id], user.id, true);
		void listCollections(site.id).refresh();
		return { id };
	}
);

const ACTIONS = [
	'publish',
	'unpublish',
	'archive',
	'unarchive',
	'draft',
	'ready',
	'delete'
] as const;

export const itemAction = command(
	v.object({
		siteId: Id,
		collectionId: Id,
		itemIds: v.pipe(v.array(Id), v.minLength(1), v.maxLength(100)),
		action: v.picklist(ACTIONS)
	}),
	async ({ siteId, collectionId, itemIds, action }) => {
		const need = action === 'delete' ? 'delete' : action.endsWith('publish') ? 'publish' : 'edit';
		const { user, site, collection, client } = await writer(siteId, collectionId, need);
		const { db } = getRequestEvent().locals;
		let errors: string[];
		try {
			({ errors } = await applyItemAction(db, client, {
				siteId: site.id,
				collectionId,
				itemIds,
				action
			}));
		} catch (e) {
			explain(e);
		}
		await audit(db, {
			actorUserId: user.id,
			action: `cms.item.${action}`,
			siteId: site.id,
			target: itemIds.length === 1 ? itemIds[0] : null,
			data: { collection: collection.displayName, count: itemIds.length }
		});
		await announce(site.id, collectionId, itemIds, user.id, action === 'delete');
		if (action === 'delete') void listCollections(site.id).refresh();
		else if (itemIds.length === 1)
			void getItem({ siteId: site.id, collectionId, itemId: itemIds[0] }).refresh();
		return { errors };
	}
);

/**
 * Re-reads one item from Webflow when someone opens it to edit, so they start from Webflow's
 * current values even if it was changed there since the last sync. Cheap: one request.
 */
export const freshenItem = command(
	v.object({ siteId: Id, collectionId: Id, itemId: Id }),
	async ({ siteId, collectionId, itemId }) => {
		const { user, site, client } = await writer(siteId, collectionId, 'edit');
		const { db } = getRequestEvent().locals;
		const before = await db
			.select({ lastUpdated: t.lastUpdated })
			.from(t)
			.where(and(eq(t.collectionId, collectionId), eq(t.id, itemId), eq(t.localeId, '')))
			.get();
		try {
			await refreshItems(db, client, site.id, collectionId, [itemId]);
		} catch (e) {
			explain(e);
		}
		const after = await db
			.select({ lastUpdated: t.lastUpdated })
			.from(t)
			.where(and(eq(t.collectionId, collectionId), eq(t.id, itemId), eq(t.localeId, '')))
			.get();
		const changed = before?.lastUpdated !== after?.lastUpdated;
		if (changed) {
			await announce(site.id, collectionId, [itemId], user.id, !after);
			void getItem({ siteId: site.id, collectionId, itemId }).refresh();
		}
		return { changed, deleted: !after };
	}
);
