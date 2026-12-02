// The site's Webflow Assets, read live from Webflow (one request per page of 100).
import { command, getRequestEvent, query } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { requireSite } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { schema } from '#lib/server/db/index.js';
import { publish } from '#lib/server/realtime.js';
import {
	STALE_MS,
	refreshAssetMirror,
	removeAssets,
	type WebflowAsset
} from '#lib/server/assets/mirror.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { WebflowApiError, type WebflowClient } from '#lib/server/webflow/client.js';
import { topics } from '#lib/realtime/protocol.js';

interface ListedAsset {
	id: string;
	contentType?: string;
	size?: number;
	hostedUrl: string;
	originalFileName?: string;
	displayName?: string;
	altText?: string | null;
	createdOn?: string;
}

export const listAssets = query(
	v.object({
		siteId: v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/)),
		offset: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)), 0),
		images: v.optional(v.boolean(), false)
	}),
	async ({ siteId, offset, images }) => {
		const { site, policy } = await requireSite(siteId);
		const canPick =
			policy.modules.assets ||
			(policy.modules.cms &&
				[policy.cms.default, ...Object.values(policy.cms.collections)].some(
					(r) => r.access === 'edit'
				));
		if (!canPick) error(403, "Your role can't use this site's assets.");
		let page: { assets: ListedAsset[]; pagination?: { total?: number } };
		try {
			page = await (
				await clientForSite(site)
			).request('GET', `/sites/${encodeURIComponent(site.webflowSiteId)}/assets`, {
				query: { offset, limit: 100 }
			});
		} catch (e) {
			if (e instanceof WebflowApiError && e.isForbidden) {
				error(403, "This site's Webflow token can't read assets. Reconnect it with assets:read.");
			}
			throw e;
		}
		const assets = (page.assets ?? [])
			.filter(
				(a) =>
					!images ||
					(a.contentType ?? '').startsWith('image/') ||
					/\.(png|jpe?g|gif|webp|svg|avif)$/i.test(a.originalFileName ?? '')
			)
			.map((a) => ({
				id: a.id,
				url: a.hostedUrl,
				name: a.displayName ?? a.originalFileName ?? a.id,
				contentType: a.contentType ?? null,
				size: a.size ?? null,
				alt: a.altText ?? null,
				createdOn: a.createdOn ?? null
			}));
		return { assets, total: page.pagination?.total ?? assets.length, offset };
	}
);

// ------------------------------------------------------------------ the asset manager

const SiteId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const AssetId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}$/));
const PAGE = 60;

async function requireAssets(siteId: string) {
	const access = await requireSite(siteId);
	if (!access.policy.modules.assets) error(403, 'Your role does not include Assets.');
	return {
		...access,
		client: await clientForSite(access.site),
		// Deleting can break live pages: site managers and admins only.
		canDelete: access.policy.people
	};
}

/** In-flight refreshes, so the library and folder queries share one. */
const refreshing = new Map<string, Promise<unknown>>();

/**
 * Refreshes the mirror when it is missing or stale. Returns false when the token can't read
 * assets; a busy or unreachable Webflow keeps the copy there is (or fails if there is none).
 */
async function ensureFresh(access: Awaited<ReturnType<typeof requireAssets>>) {
	const { site, client } = access;
	if (site.assetsSyncedAt && Date.now() - site.assetsSyncedAt.getTime() <= STALE_MS) return true;
	let run = refreshing.get(site.id);
	if (!run) {
		run = refreshAssetMirror(getRequestEvent().locals.db, client, site).finally(() =>
			refreshing.delete(site.id)
		);
		refreshing.set(site.id, run);
	}
	try {
		await run;
		return true;
	} catch (e) {
		if (e instanceof WebflowApiError && e.isForbidden) return false;
		if (!site.assetsSyncedAt) explainAssets(e);
		return true;
	}
}

function explainAssets(e: unknown): never {
	if (e instanceof WebflowApiError) {
		if (e.isAuthError) error(400, "Webflow rejected this site's token. Reconnect the site.");
		if (e.isForbidden) {
			error(403, "This site's Webflow token can't change assets. Reconnect it with assets:write.");
		}
		if (e.status === 404) error(404, 'That asset is gone from Webflow.');
		if (e.status === 429) error(429, 'Webflow is busy for this site. Try again in a moment.');
		error(e.status >= 500 ? 502 : 400, `Webflow said: ${e.message}`);
	}
	throw e;
}

const KINDS = {
	image: sql`${schema.wfAssets.contentType} like 'image/%'`,
	video: sql`${schema.wfAssets.contentType} like 'video/%'`,
	document: sql`(${schema.wfAssets.contentType} like 'application/%' or ${schema.wfAssets.contentType} like 'text/%')`,
	other: sql`(${schema.wfAssets.contentType} is null or ${schema.wfAssets.contentType} not like 'image/%' and ${schema.wfAssets.contentType} not like 'video/%' and ${schema.wfAssets.contentType} not like 'application/%' and ${schema.wfAssets.contentType} not like 'text/%')`
};

export const assetLibrary = query(
	v.object({
		siteId: SiteId,
		/** A folder id, 'none' for files outside folders, or omitted for everything. */
		folder: v.optional(v.pipe(v.string(), v.maxLength(64))),
		q: v.optional(v.pipe(v.string(), v.maxLength(200))),
		kind: v.optional(v.picklist(['image', 'video', 'document', 'other'])),
		sort: v.optional(v.picklist(['newest', 'oldest', 'name', 'size']), 'newest'),
		offset: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)), 0)
	}),
	async ({ siteId, folder, q, kind, sort, offset }) => {
		const access = await requireAssets(siteId);
		const { canDelete } = access;
		const db = getRequestEvent().locals.db;
		if (!(await ensureFresh(access))) {
			return { available: false as const, assets: [], total: 0, canDelete, syncedAt: null };
		}
		const syncedAt = (
			await db
				.select({ at: schema.sites.assetsSyncedAt })
				.from(schema.sites)
				.where(eq(schema.sites.id, siteId))
				.get()
		)?.at;
		const a = schema.wfAssets;
		const where = and(
			eq(a.siteId, siteId),
			...(folder === 'none' ? [isNull(a.folderId)] : folder ? [eq(a.folderId, folder)] : []),
			...(q?.trim()
				? [sql`${a.name} like ${`%${q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`} escape '\\'`]
				: []),
			...(kind ? [KINDS[kind]] : [])
		);
		const order =
			sort === 'name'
				? [asc(a.name)]
				: sort === 'size'
					? [desc(a.size)]
					: sort === 'oldest'
						? [asc(a.createdOn)]
						: [desc(a.createdOn)];
		const [rows, count] = await Promise.all([
			db
				.select()
				.from(a)
				.where(where)
				.orderBy(...order, asc(a.id))
				.limit(PAGE)
				.offset(offset),
			db
				.select({ n: sql<number>`count(*)` })
				.from(a)
				.where(where)
				.get()
		]);
		return {
			available: true as const,
			assets: rows.map((r) => ({
				id: r.id,
				name: r.name,
				alt: r.alt,
				url: r.url,
				contentType: r.contentType,
				size: r.size,
				folderId: r.folderId,
				createdOn: r.createdOn?.toISOString() ?? null
			})),
			total: count?.n ?? 0,
			canDelete,
			syncedAt: syncedAt?.toISOString() ?? null
		};
	}
);

export const assetFolders = query(SiteId, async (siteId) => {
	await ensureFresh(await requireAssets(siteId));
	const db = getRequestEvent().locals.db;
	const [folders, counts] = await Promise.all([
		db
			.select()
			.from(schema.wfAssetFolders)
			.where(eq(schema.wfAssetFolders.siteId, siteId))
			.orderBy(asc(schema.wfAssetFolders.name)),
		db
			.select({ folderId: schema.wfAssets.folderId, n: sql<number>`count(*)` })
			.from(schema.wfAssets)
			.where(eq(schema.wfAssets.siteId, siteId))
			.groupBy(schema.wfAssets.folderId)
	]);
	const countOf = new Map(counts.map((c) => [c.folderId, c.n]));
	return {
		folders: folders.map((f) => ({
			id: f.id,
			name: f.name,
			parentId: f.parentId,
			count: countOf.get(f.id) ?? 0
		})),
		total: counts.reduce((sum, c) => sum + c.n, 0),
		unfiled: countOf.get(null) ?? 0
	};
});

async function changed(siteId: string, userId: string) {
	await publish(`site:${siteId}`, [topics.assets(siteId)], userId);
}

export const refreshAssets = command(SiteId, async (siteId) => {
	const { site, client, user } = await requireAssets(siteId);
	try {
		const result = await refreshAssetMirror(getRequestEvent().locals.db, client, site);
		await changed(siteId, user.id);
		return result;
	} catch (e) {
		explainAssets(e);
	}
});

/**
 * Whether the asset is on the site `webflowSiteId`: a token can reach several sites, and Webflow
 * changes or deletes any asset it can reach by id. Null when the asset is gone.
 */
async function assetOnSite(client: WebflowClient, webflowSiteId: string, assetId: string) {
	try {
		const asset = await client.request<WebflowAsset>(
			'GET',
			`/assets/${encodeURIComponent(assetId)}`
		);
		return asset.siteId === webflowSiteId;
	} catch (e) {
		if (e instanceof WebflowApiError && e.status === 404) return null;
		throw e;
	}
}

export const updateAsset = command(
	v.object({
		siteId: SiteId,
		assetId: AssetId,
		name: v.optional(
			v.pipe(v.string(), v.trim(), v.minLength(1, 'Give the file a name.'), v.maxLength(100))
		),
		alt: v.optional(v.pipe(v.string(), v.maxLength(1000)))
	}),
	async ({ siteId, assetId, name, alt }) => {
		const { client, user, site } = await requireAssets(siteId);
		let saved: WebflowAsset;
		try {
			if (!(await assetOnSite(client, site.webflowSiteId, assetId))) {
				error(404, 'That file is not on this site.');
			}
			saved = await client.request<WebflowAsset>(
				'PATCH',
				`/assets/${encodeURIComponent(assetId)}`,
				{
					body: {
						...(name !== undefined ? { displayName: name } : {}),
						...(alt !== undefined ? { altText: alt } : {})
					}
				}
			);
		} catch (e) {
			explainAssets(e);
		}
		const db = getRequestEvent().locals.db;
		await db
			.update(schema.wfAssets)
			.set({
				...(name !== undefined ? { name: saved.displayName || name } : {}),
				...(alt !== undefined ? { alt: saved.altText ?? alt } : {})
			})
			.where(and(eq(schema.wfAssets.siteId, siteId), eq(schema.wfAssets.id, assetId)));
		await audit(db, {
			actorUserId: user.id,
			action: 'asset.update',
			siteId,
			target: assetId,
			data: { name, alt: alt !== undefined }
		});
		await changed(siteId, user.id);
	}
);

export const deleteAssets = command(
	v.object({
		siteId: SiteId,
		assetIds: v.pipe(v.array(AssetId), v.minLength(1), v.maxLength(100))
	}),
	async ({ siteId, assetIds }) => {
		const { client, user, canDelete, site } = await requireAssets(siteId);
		if (!canDelete) error(403, 'Only site managers and admins can delete assets.');
		const deleted: string[] = [];
		const failed: string[] = [];
		for (const id of assetIds) {
			try {
				const here = await assetOnSite(client, site.webflowSiteId, id);
				if (here === false) {
					failed.push(id);
					continue;
				}
				if (here) await client.request('DELETE', `/assets/${encodeURIComponent(id)}`);
				deleted.push(id);
			} catch (e) {
				if (e instanceof WebflowApiError && e.status === 404) deleted.push(id);
				else failed.push(id);
			}
		}
		const db = getRequestEvent().locals.db;
		await removeAssets(db, siteId, deleted);
		if (deleted.length) {
			await audit(db, {
				actorUserId: user.id,
				action: 'asset.delete',
				siteId,
				data: { count: deleted.length }
			});
			await changed(siteId, user.id);
		}
		return { deleted: deleted.length, failed: failed.length };
	}
);

export const createAssetFolder = command(
	v.object({
		siteId: SiteId,
		name: v.pipe(v.string(), v.trim(), v.minLength(1, 'Name the folder.'), v.maxLength(100)),
		parentId: v.optional(AssetId)
	}),
	async ({ siteId, name, parentId }) => {
		const { site, client, user } = await requireAssets(siteId);
		let folder: { id: string; displayName: string; parentFolder?: string | null };
		try {
			folder = await client.request(
				'POST',
				`/sites/${encodeURIComponent(site.webflowSiteId)}/asset_folders`,
				{
					body: { displayName: name, ...(parentId ? { parentFolder: parentId } : {}) }
				}
			);
		} catch (e) {
			explainAssets(e);
		}
		const db = getRequestEvent().locals.db;
		await db
			.insert(schema.wfAssetFolders)
			.values({
				siteId,
				id: folder.id,
				name: folder.displayName,
				parentId: folder.parentFolder ?? null
			})
			.onConflictDoNothing();
		await audit(db, {
			actorUserId: user.id,
			action: 'asset.folder.create',
			siteId,
			target: folder.id,
			data: { name }
		});
		await changed(siteId, user.id);
		return { id: folder.id };
	}
);
