// CMS reads come from the D1 copy, so screens are fast and never spend Webflow rate limit.
// The copy is kept current by the SiteSync Workflow (on connect, every few hours, on demand)
// and, from the next PR, by our own writes and Webflow webhooks.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import * as v from 'valibot';
import {
	canCms,
	collectionRights,
	collectionRule,
	fieldMode,
	richTextViolations,
	type CmsAction,
	type CollectionRule,
	type FieldMode,
	type Policy,
	mayApprove,
	mayRequest,
	type RequestKind
} from '#lib/permissions/policy.js';
import { itemScopeSql } from '#lib/server/permissions.js';
import { schema } from '#lib/server/db/index.js';
import { requireSite } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { publish } from '#lib/server/realtime.js';
import { startSync } from '#lib/server/cms/start.js';
import { refreshItems } from '#lib/server/cms/sync.js';
import { changedFields, recordRevision } from '#lib/server/cms/history.js';
import { newId } from '#lib/server/crypto.js';
import { applyItemAction, createItem as create, saveItem as save } from '#lib/server/cms/write.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { WebflowApiError } from '#lib/server/webflow/client.js';
import { topics } from '#lib/realtime/protocol.js';
import { notify } from '#lib/server/notifications.js';
import { siteUsers } from '#lib/server/site-users.js';

const REQUEST_VERB: Record<RequestKind, string> = {
	edit: 'edit',
	create: 'create',
	publish: 'publish',
	unpublish: 'unpublish',
	archive: 'archive',
	unarchive: 'restore',
	delete: 'delete'
};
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
	const { user, policy } = await requireSite(siteId);
	if (!policy.modules.cms) error(403, 'Your role does not include the CMS.');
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
	const visible = collections.filter((c) => collectionRule(policy, c.id).access !== 'none');
	// Someone limited to some items sees how many of those there are, not the whole collection.
	const counts = await Promise.all(
		visible.map(async (c) => {
			const scope = itemScopeSql(collectionRule(policy, c.id), user.id);
			if (!scope) return c.itemCount;
			const row = await db()
				.select({ n: sql<number>`count(*)` })
				.from(t)
				.where(and(eq(t.collectionId, c.id), eq(t.localeId, ''), scope))
				.get();
			return row?.n ?? 0;
		})
	);
	return {
		collections: visible.map(({ fields, syncedAt, ...c }, i) => ({
			...c,
			itemCount: counts[i],
			fieldCount: fields.filter((f) => fieldMode(collectionRule(policy, c.id), f.slug) !== 'hidden')
				.length,
			syncedAt: syncedAt.toISOString(),
			rights: collectionRights(policy, c.id, c.displayName)
		})),
		sync: await syncStatus(siteId),
		canSync: policy.sync
	};
});

/** A collection the person may see, with their rule for it and the fields they may see. */
async function visibleCollection(policy: Policy, siteId: string, collectionId: string) {
	const collection = await loadCollection(siteId, collectionId);
	const decision = canCms(policy, 'view', collectionId, collection.displayName);
	if (!decision.ok) error(404, 'Collection not found.');
	const rule = collectionRule(policy, collectionId);
	const modes: Record<string, FieldMode> = {};
	for (const f of collection.fields) modes[f.slug] = fieldMode(rule, f.slug);
	const fields = collection.fields.filter((f) => modes[f.slug] !== 'hidden');
	return { collection, rule, fields, modes };
}

/** Field data without the fields this person may not see. */
function stripHidden(data: Record<string, unknown>, modes: Record<string, FieldMode>) {
	return Object.fromEntries(Object.entries(data).filter(([slug]) => modes[slug] !== 'hidden'));
}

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
		const { policy } = await requireSite(siteId);
		const { collection: c, fields, modes } = await visibleCollection(policy, siteId, collectionId);
		return {
			id: c.id,
			displayName: c.displayName,
			singularName: c.singularName,
			fields,
			modes,
			rights: collectionRights(policy, c.id, c.displayName)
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
		const { user, policy } = await requireSite(siteId);
		const { fields, rule } = await visibleCollection(policy, siteId, collectionId);

		const base = [eq(t.collectionId, collectionId), eq(t.localeId, '')];
		const scope = itemScopeSql(rule, user.id);
		if (scope) base.push(scope);
		if (search) {
			const pattern = `%${search.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
			base.push(
				or(sql`${t.name} like ${pattern} escape '\\'`, sql`${t.slug} like ${pattern} escape '\\'`)!
			);
		}
		const where = and(...base, ...(status === 'all' ? [] : [statusWhere[status]]));

		const thumb = thumbnailPath(fields);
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
		const { user, policy } = await requireSite(siteId);
		const { collection, fields, modes, rule } = await visibleCollection(
			policy,
			siteId,
			collectionId
		);
		const scope = itemScopeSql(rule, user.id);
		const item = await db()
			.select()
			.from(t)
			.where(
				and(
					eq(t.collectionId, collectionId),
					eq(t.id, itemId),
					eq(t.localeId, ''),
					...(scope ? [scope] : [])
				)
			)
			.get();
		if (!item) error(404, 'Item not found. It may have been deleted in Webflow.');

		// Names of referenced items, so Reference fields can show and link to them.
		const refIds = new Set<string>();
		for (const field of fields) {
			if (!referencedCollection(field)) continue;
			const value = item.fieldData[field.slug];
			for (const id of Array.isArray(value) ? value : [value]) {
				if (typeof id === 'string' && id) refIds.add(id);
			}
		}
		const refs = (
			refIds.size
				? await db()
						.select({ id: t.id, name: t.name, collectionId: t.collectionId })
						.from(t)
						.where(and(eq(t.siteId, siteId), eq(t.localeId, ''), inArray(t.id, [...refIds])))
				: []
		).filter((r) => canCms(policy, 'view', r.collectionId).ok);

		return {
			collection: {
				id: collection.id,
				displayName: collection.displayName,
				singularName: collection.singularName,
				fields
			},
			modes,
			item: {
				id: item.id,
				name: item.name,
				slug: item.slug,
				fieldData: stripHidden(item.fieldData, modes),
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
			rights: collectionRights(policy, collection.id, collection.displayName)
		};
	}
);

export const syncNow = command(Id, async (siteId) => {
	const { policy } = await requireSite(siteId);
	if (!policy.sync) error(403, 'Only site managers and admins can start a sync.');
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
		const { user, policy } = await requireSite(siteId);
		const { rule } = await visibleCollection(policy, siteId, collectionId);
		const where = [eq(t.collectionId, collectionId), eq(t.localeId, '')];
		const scope = itemScopeSql(rule, user.id);
		if (scope) where.push(scope);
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

/** Loads what a write needs, after checking the person's role allows `need` on the collection. */
async function writer(siteId: string, collectionId: string, need: CmsAction) {
	const access = await requireSite(siteId);
	const { collection, rule, modes } = await visibleCollection(access.policy, siteId, collectionId);
	const decision = canCms(access.policy, need, collectionId, collection.displayName);
	if (!decision.ok) error(403, decision.reason);
	return { ...access, collection, rule, modes, client: await clientForSite(access.site) };
}

/** Stores a change for approval instead of writing it to Webflow. */
async function requestChange(entry: {
	siteId: string;
	collectionId: string;
	itemId: string | null;
	kind: RequestKind;
	fieldData?: Record<string, unknown>;
	userId: string;
}) {
	const { db } = getRequestEvent().locals;
	const current = entry.itemId
		? await db
				.select({ name: t.name, fieldData: t.fieldData })
				.from(t)
				.where(
					and(eq(t.collectionId, entry.collectionId), eq(t.id, entry.itemId), eq(t.localeId, ''))
				)
				.get()
		: null;
	if (entry.itemId && !current) error(404, 'Item not found.');
	const fieldData = entry.fieldData ?? {};
	const id = newId();
	await db.insert(schema.changeRequests).values({
		id,
		siteId: entry.siteId,
		collectionId: entry.collectionId,
		itemId: entry.itemId,
		itemName: (typeof fieldData.name === 'string' && fieldData.name) || current?.name || 'Untitled',
		kind: entry.kind,
		fieldData,
		base: Object.fromEntries(Object.keys(fieldData).map((k) => [k, current?.fieldData[k] ?? null])),
		requestedBy: entry.userId
	});
	await audit(db, {
		actorUserId: entry.userId,
		action: 'request.create',
		siteId: entry.siteId,
		target: id,
		data: { kind: entry.kind, item: entry.itemId }
	});
	await publish(`site:${entry.siteId}`, [topics.approvals(entry.siteId)], entry.userId);
	const fields = Object.keys(fieldData);
	const [approvers, requester] = await Promise.all([
		siteUsers(db, entry.siteId, (policy) =>
			mayApprove(policy, entry.kind, entry.collectionId, fields)
		),
		db
			.select({ name: schema.users.name })
			.from(schema.users)
			.where(eq(schema.users.id, entry.userId))
			.get()
	]);
	const itemName =
		(typeof fieldData.name === 'string' && fieldData.name) || current?.name || 'an item';
	await notify(db, {
		userIds: approvers.map((u) => u.id),
		kind: 'approval_requested',
		siteId: entry.siteId,
		title: `${requester?.name ?? 'Someone'} asked to ${REQUEST_VERB[entry.kind]} “${itemName}”`,
		href: `/s/${entry.siteId}/approvals/${id}`,
		actorId: entry.userId,
		origin: getRequestEvent().url.origin
	});
	return id;
}

/** Refuses items outside the person's item scope (e.g. someone else's, for "own items" roles). */
async function requireInScope(
	rule: CollectionRule,
	userId: string,
	collectionId: string,
	ids: string[]
) {
	const scope = itemScopeSql(rule, userId);
	if (!scope) return;
	const rows = await db()
		.select({ id: t.id })
		.from(t)
		.where(and(eq(t.collectionId, collectionId), eq(t.localeId, ''), inArray(t.id, ids), scope));
	if (rows.length !== new Set(ids).size) {
		error(
			403,
			'Your role can only change some items in this collection, and this is not one of them.'
		);
	}
}

/** Only fields the collection lets people edit and this person's role makes editable. */
function checkFields(
	fields: CmsField[],
	modes: Record<string, FieldMode>,
	data: Record<string, unknown>
) {
	const editable = new Set(
		fields.filter((f) => f.isEditable && modes[f.slug] === 'edit').map((f) => f.slug)
	);
	const refused = Object.keys(data).filter((slug) => !editable.has(slug));
	if (refused.length) {
		const names = refused.map((slug) => fields.find((f) => f.slug === slug)?.displayName ?? slug);
		error(403, `Your role can't change ${names.join(', ')}.`);
	}
}

/** Refuses rich text that adds formatting the role does not allow (what was there may stay). */
function checkRichText(
	fields: CmsField[],
	rule: CollectionRule,
	data: Record<string, unknown>,
	base: Record<string, unknown>
) {
	for (const field of fields.filter((f) => f.type === 'RichText' && f.slug in data)) {
		const html = (v: unknown) => (typeof v === 'string' ? v : '');
		const now = richTextViolations(html(data[field.slug]), rule.richText);
		const before = richTextViolations(html(base[field.slug]), rule.richText);
		for (const kind of ['headings', 'images', 'embeds'] as const) {
			if (now[kind] > before[kind]) {
				error(403, `Your role can't add ${kind} to ${field.displayName}.`);
			}
		}
	}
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
	async (input) => saveFields(input, 'edit')
);

async function saveFields(
	input: {
		siteId: string;
		collectionId: string;
		itemId: string;
		fieldData: Record<string, unknown>;
		base: Record<string, unknown>;
		force?: string[];
		isDraft?: boolean;
		publish?: boolean;
	},
	kind: 'edit' | 'restore'
) {
	{
		const { user, site, collection, client, rule, modes } = await writer(
			input.siteId,
			input.collectionId,
			input.publish ? 'publish' : 'edit'
		);
		await requireInScope(rule, user.id, input.collectionId, [input.itemId]);
		checkFields(collection.fields, modes, input.fieldData);
		checkRichText(collection.fields, rule, input.fieldData, input.base);
		if (rule.writeMode === 'approval') {
			const requestId = await requestChange({
				siteId: site.id,
				collectionId: input.collectionId,
				itemId: input.itemId,
				kind: 'edit',
				fieldData: input.fieldData,
				userId: user.id
			});
			return { ok: true as const, pending: true as const, requestId };
		}
		// Drafts-only roles never queue anything to go live.
		if (rule.writeMode !== 'direct') input.isDraft = true;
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
			if ('previous' in result) {
				const diff = changedFields(
					Object.fromEntries(
						Object.keys(input.fieldData).map((k) => [k, result.previous.fieldData?.[k] ?? null])
					),
					Object.fromEntries(
						Object.keys(input.fieldData).map((k) => [k, result.item.fieldData?.[k] ?? null])
					)
				);
				if (diff) {
					await recordRevision(db, {
						siteId: site.id,
						collectionId: input.collectionId,
						itemId: input.itemId,
						actorUserId: user.id,
						kind,
						...diff
					});
				}
			}
			if (input.publish) {
				await recordRevision(db, {
					siteId: site.id,
					collectionId: input.collectionId,
					itemId: input.itemId,
					actorUserId: user.id,
					kind: 'publish'
				});
			}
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
}

export const createItem = command(
	v.object({
		siteId: Id,
		collectionId: Id,
		fieldData: FieldData,
		isDraft: v.boolean(),
		publish: v.optional(v.boolean())
	}),
	async (input) => {
		const { user, site, collection, client, rule, modes } = await writer(
			input.siteId,
			input.collectionId,
			input.publish ? 'publish' : 'create'
		);
		if (input.publish) {
			const createDecision = canCms(
				(await requireSite(input.siteId)).policy,
				'create',
				input.collectionId
			);
			if (!createDecision.ok) error(403, createDecision.reason);
		}
		checkFields(collection.fields, modes, input.fieldData);
		checkRichText(collection.fields, rule, input.fieldData, {});
		if (rule.writeMode === 'approval') {
			const requestId = await requestChange({
				siteId: site.id,
				collectionId: input.collectionId,
				itemId: null,
				kind: 'create',
				fieldData: input.fieldData,
				userId: user.id
			});
			return { id: null, requestId };
		}
		if (rule.writeMode !== 'direct') input.isDraft = true;
		const { db } = getRequestEvent().locals;
		if (rule.maxItems !== null) {
			const mine = await db
				.select({ n: sql<number>`count(*)` })
				.from(t)
				.where(and(eq(t.collectionId, input.collectionId), eq(t.createdBy, user.id)))
				.get();
			if ((mine?.n ?? 0) >= rule.maxItems) {
				error(
					403,
					`Your role can create at most ${rule.maxItems} items in ${collection.displayName}.`
				);
			}
		}
		let id: string;
		try {
			const item = await create(db, client, { ...input, siteId: site.id, createdBy: user.id });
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
		await recordRevision(db, {
			siteId: site.id,
			collectionId: input.collectionId,
			itemId: id,
			actorUserId: user.id,
			kind: 'create',
			after: input.fieldData
		});
		await audit(db, {
			actorUserId: user.id,
			action: 'cms.item.create',
			siteId: site.id,
			target: id,
			data: { collection: collection.displayName, name: input.fieldData.name }
		});
		await announce(site.id, input.collectionId, [id], user.id, true);
		void listCollections(site.id).refresh();
		return { id, requestId: null };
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
		// Roles whose changes need approval ask instead of acting.
		const asking = await requireSite(siteId);
		const askRule = collectionRule(asking.policy, collectionId);
		if (askRule.writeMode === 'approval' && action !== 'draft') {
			const kind: RequestKind = action === 'ready' ? 'publish' : action;
			if (!mayRequest(asking.policy, kind, collectionId)) {
				error(403, `Your role can't ask to ${kind} items in this collection.`);
			}
			await visibleCollection(asking.policy, siteId, collectionId);
			await requireInScope(askRule, asking.user.id, collectionId, itemIds);
			for (const itemId of itemIds) {
				await requestChange({ siteId, collectionId, itemId, kind, userId: asking.user.id });
			}
			return { errors: [] as string[], requested: itemIds.length };
		}
		// Queuing an item for the next publish puts it live, so it needs the publish right too.
		const need: CmsAction =
			action === 'delete'
				? 'delete'
				: action === 'publish' || action === 'unpublish' || action === 'ready'
					? 'publish'
					: action === 'draft'
						? 'edit'
						: 'archive';
		const { user, site, collection, client, rule } = await writer(siteId, collectionId, need);
		await requireInScope(rule, user.id, collectionId, itemIds);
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
		for (const itemId of itemIds) {
			await recordRevision(db, {
				siteId: site.id,
				collectionId,
				itemId,
				actorUserId: user.id,
				kind: action
			});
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
		return { errors, requested: 0 };
	}
);

/**
 * Re-reads one item from Webflow when someone opens it to edit, so they start from Webflow's
 * current values even if it was changed there since the last sync. Cheap: one request.
 */
export const freshenItem = command(
	v.object({ siteId: Id, collectionId: Id, itemId: Id }),
	async ({ siteId, collectionId, itemId }) => {
		const { user, site, client, rule } = await writer(siteId, collectionId, 'edit');
		await requireInScope(rule, user.id, collectionId, [itemId]);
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

/** An item's history, newest first, without fields the person may not see. */
export const getItemHistory = query(
	v.object({ siteId: Id, collectionId: Id, itemId: Id }),
	async ({ siteId, collectionId, itemId }) => {
		const { user, policy } = await requireSite(siteId);
		const { modes, rule } = await visibleCollection(policy, siteId, collectionId);
		const scope = itemScopeSql(rule, user.id);
		if (scope) {
			const visible = await db()
				.select({ id: t.id })
				.from(t)
				.where(and(eq(t.collectionId, collectionId), eq(t.id, itemId), scope))
				.get();
			if (!visible) error(404, 'Item not found.');
		}
		const r = schema.itemRevisions;
		const rows = await db()
			.select({
				id: r.id,
				kind: r.kind,
				before: r.before,
				after: r.after,
				createdAt: r.createdAt,
				actor: schema.users.name
			})
			.from(r)
			.leftJoin(schema.users, eq(schema.users.id, r.actorUserId))
			.where(and(eq(r.collectionId, collectionId), eq(r.itemId, itemId)))
			.orderBy(desc(r.createdAt))
			.limit(100);
		return rows.map((row) => ({
			...row,
			before: stripHidden(row.before, modes),
			after: stripHidden(row.after, modes),
			createdAt: row.createdAt.toISOString()
		}));
	}
);

/** Puts fields back the way a revision had them ("before" undoes it; "after" redoes it). */
export const restoreRevision = command(
	v.object({
		siteId: Id,
		collectionId: Id,
		itemId: Id,
		revisionId: Id,
		side: v.picklist(['before', 'after'])
	}),
	async ({ siteId, collectionId, itemId, revisionId, side }) => {
		const { user } = await requireSite(siteId);
		const revision = await db()
			.select()
			.from(schema.itemRevisions)
			.where(
				and(
					eq(schema.itemRevisions.id, revisionId),
					eq(schema.itemRevisions.collectionId, collectionId),
					eq(schema.itemRevisions.itemId, itemId)
				)
			)
			.get();
		if (!revision) error(404, 'That version was not found.');
		const fieldData = revision[side];
		if (!Object.keys(fieldData).length) error(400, 'That entry has no field values to restore.');
		const current = await db()
			.select({ fieldData: t.fieldData })
			.from(t)
			.where(and(eq(t.collectionId, collectionId), eq(t.id, itemId), eq(t.localeId, '')))
			.get();
		if (!current) error(404, 'Item not found.');
		const base = Object.fromEntries(
			Object.keys(fieldData).map((k) => [k, current.fieldData[k] ?? null])
		);
		void user;
		return saveFields(
			{ siteId, collectionId, itemId, fieldData, base, force: Object.keys(fieldData) },
			'restore'
		);
	}
);
