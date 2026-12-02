// The asset mirror: a D1 copy of a site's Webflow Assets and asset folders. Refreshed when the
// asset manager opens and it is more than a few minutes old, and kept current by every change made
// through Hitchflow.
import { and, eq, inArray } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { schema } from '../db';
import type { WebflowClient } from '../webflow/client';

export interface WebflowAsset {
	id: string;
	/** The Webflow site the asset belongs to. */
	siteId?: string;
	contentType?: string | null;
	size?: number | null;
	hostedUrl: string;
	originalFileName?: string | null;
	displayName?: string | null;
	altText?: string | null;
	folderId?: string | null;
	parentFolder?: string | null;
	createdOn?: string | null;
}

interface WebflowFolder {
	id: string;
	displayName: string;
	parentFolder?: string | null;
}

type Db = DrizzleD1Database<typeof schema>;

export const STALE_MS = 10 * 60_000;
/** D1 binds at most 100 parameters per statement: 9 columns, so 10 rows per insert. */
const ROWS = 10;

export function assetRow(siteId: string, a: WebflowAsset): typeof schema.wfAssets.$inferInsert {
	return {
		siteId,
		id: a.id,
		folderId: a.folderId ?? a.parentFolder ?? null,
		name: a.displayName || a.originalFileName || a.id,
		alt: a.altText ?? null,
		url: a.hostedUrl,
		contentType: a.contentType ?? null,
		size: a.size ?? null,
		createdOn: a.createdOn ? new Date(a.createdOn) : null
	};
}

async function all<T>(client: WebflowClient, path: string, key: string, cap: number): Promise<T[]> {
	const out: T[] = [];
	for (let offset = 0; offset < cap; offset += 100) {
		const page = await client.request<Record<string, T[] | undefined>>('GET', path, {
			query: { limit: 100, offset },
			priority: 'background'
		});
		const items = page[key] ?? [];
		out.push(...items);
		if (items.length < 100) break;
	}
	return out;
}

/** Replaces the mirror with Webflow's current assets and folders. */
export async function refreshAssetMirror(db: Db, client: WebflowClient, site: schema.Site) {
	const base = `/sites/${encodeURIComponent(site.webflowSiteId)}`;
	const [folders, assets] = await Promise.all([
		all<WebflowFolder>(client, `${base}/asset_folders`, 'assetFolders', 2_000),
		all<WebflowAsset>(client, `${base}/assets`, 'assets', 20_000)
	]);
	const statements = [
		db.delete(schema.wfAssetFolders).where(eq(schema.wfAssetFolders.siteId, site.id)),
		db.delete(schema.wfAssets).where(eq(schema.wfAssets.siteId, site.id)),
		...chunk(folders, 20).map((rows) =>
			db.insert(schema.wfAssetFolders).values(
				rows.map((f) => ({
					siteId: site.id,
					id: f.id,
					name: f.displayName,
					parentId: f.parentFolder ?? null
				}))
			)
		),
		...chunk(assets, ROWS).map((rows) =>
			db.insert(schema.wfAssets).values(rows.map((a) => assetRow(site.id, a)))
		),
		db.update(schema.sites).set({ assetsSyncedAt: new Date() }).where(eq(schema.sites.id, site.id))
	];
	// One batch: readers never see a half-filled mirror.
	await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
	return { folders: folders.length, assets: assets.length };
}

export async function upsertAssets(db: Db, siteId: string, assets: WebflowAsset[]) {
	for (const rows of chunk(assets, ROWS)) {
		await db
			.insert(schema.wfAssets)
			.values(rows.map((a) => assetRow(siteId, a)))
			.onConflictDoNothing();
	}
}

export async function removeAssets(db: Db, siteId: string, ids: string[]) {
	for (const part of chunk(ids, 90)) {
		await db
			.delete(schema.wfAssets)
			.where(and(eq(schema.wfAssets.siteId, siteId), inArray(schema.wfAssets.id, part)));
	}
}

function chunk<T>(list: T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
	return out;
}
