// The asset mirror, against the mock Webflow API and a real SQLite database.
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import * as schema from '../../src/lib/server/db/schema';
import {
	assetRow,
	refreshAssetMirror,
	removeAssets,
	upsertAssets
} from '../../src/lib/server/assets/mirror';
import { SITE, connected } from './cms-fixture';

describe('asset mirror', () => {
	it('copies assets and folders, and keeps them current', async () => {
		const { db, client } = await connected();
		const site = (await db.select().from(schema.sites).where(eq(schema.sites.id, SITE)).get())!;
		const result = await refreshAssetMirror(db, client, site);
		expect(result).toEqual({ folders: 2, assets: 12 });
		const folders = await db.select().from(schema.wfAssetFolders);
		expect(folders.map((f) => f.name).sort()).toEqual(['Logos', 'Photos']);
		const photos = folders.find((f) => f.name === 'Photos')!;
		const inPhotos = await db
			.select()
			.from(schema.wfAssets)
			.where(and(eq(schema.wfAssets.siteId, SITE), eq(schema.wfAssets.folderId, photos.id)));
		expect(inPhotos).toHaveLength(6);
		const synced = await db.select().from(schema.sites).where(eq(schema.sites.id, SITE)).get();
		expect(synced?.assetsSyncedAt).toBeInstanceOf(Date);

		await upsertAssets(db, SITE, [
			{
				id: 'new1',
				hostedUrl: 'https://cdn.test/a.png',
				displayName: 'a.png',
				contentType: 'image/png'
			}
		]);
		await removeAssets(db, SITE, [inPhotos[0].id]);
		expect(await db.select().from(schema.wfAssets)).toHaveLength(12);

		// A second refresh replaces the copy with Webflow's list again.
		await refreshAssetMirror(db, client, site);
		expect(await db.select().from(schema.wfAssets)).toHaveLength(12);
		expect(
			await db.select().from(schema.wfAssets).where(eq(schema.wfAssets.id, 'new1')).get()
		).toBeUndefined();
	});

	it('maps Webflow assets to rows', () => {
		expect(
			assetRow('s1', {
				id: 'a1',
				hostedUrl: 'https://cdn.test/a.jpg',
				originalFileName: 'a.jpg',
				altText: 'A cat',
				parentFolder: 'f1',
				size: 10,
				createdOn: '2026-01-01T00:00:00.000Z'
			})
		).toMatchObject({
			siteId: 's1',
			id: 'a1',
			name: 'a.jpg',
			alt: 'A cat',
			folderId: 'f1',
			size: 10
		});
	});
});
