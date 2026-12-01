// The CMS copy, end to end against the mock Webflow API and a real SQLite database
// (node:sqlite behind Drizzle's proxy driver, with the same migrations D1 runs).
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import * as schema from '../../src/lib/server/db/schema';
import {
	claimSync,
	finishCollection,
	refreshItems,
	syncCollections,
	syncItemsPage
} from '../../src/lib/server/cms/sync';
import { createWebflowClient } from '../../src/lib/server/webflow/client';
import { itemStatus } from '../../src/lib/cms/types';
import { videoEmbed } from '../../src/lib/cms/fields';
import { buildMockCms } from '../mock-webflow/cms';
import { createMockWebflow } from '../mock-webflow/mock';

const WF_SITE = '6407f0b1a6d5cba5bd2a1e83';
const SITE = 'site_local_1';

const MIGRATIONS = path.resolve(import.meta.dirname, '../../migrations');
const migrationFiles = () =>
	fs
		.readdirSync(MIGRATIONS)
		.filter((f) => f.endsWith('.sql'))
		.sort();

function migrate(sqlite: DatabaseSync, files: string[]) {
	for (const file of files) {
		for (const statement of fs
			.readFileSync(path.join(MIGRATIONS, file), 'utf8')
			.split('--> statement-breakpoint')) {
			if (statement.trim()) sqlite.exec(statement);
		}
	}
}

/** A database with every migration applied, or only those before `stopBefore`. */
function database(stopBefore?: string) {
	const sqlite = new DatabaseSync(':memory:');
	sqlite.exec('PRAGMA foreign_keys = ON');
	migrate(
		sqlite,
		migrationFiles().filter((f) => !stopBefore || f < stopBefore)
	);
	const db = drizzle(
		async (sql, params, method) => {
			const statement = sqlite.prepare(sql);
			statement.setReturnArrays(true);
			const args = params as (string | number | null)[];
			if (method === 'run') {
				statement.run(...args);
				return { rows: [] };
			}
			if (method === 'get')
				return { rows: (statement.get(...args) ?? undefined) as unknown as unknown[] };
			return { rows: statement.all(...args) as unknown[] };
		},
		{ schema }
	);
	return { sqlite, db: db as unknown as Parameters<typeof syncCollections>[0] };
}

function setup() {
	const cms = buildMockCms([WF_SITE]);
	const mock = createMockWebflow({
		cms,
		sites: [{ id: WF_SITE, displayName: 'Acme' }],
		tokens: {
			t: { scopes: ['sites:read', 'cms:read', 'cms:write'], siteIds: [WF_SITE], rateLimit: 10_000 }
		}
	});
	const client = createWebflowClient({
		token: 't',
		baseUrl: 'https://mock.webflow.test/v2',
		fetch: mock.fetch as typeof fetch,
		gate: { acquire: () => ({ ok: true as const, retryInMs: 0 }), report: () => {} }
	});
	const { sqlite, db } = database();
	return { cms, mock, client, sqlite, db };
}

async function connected() {
	const ctx = setup();
	await ctx.db.insert(schema.sites).values({
		id: SITE,
		webflowSiteId: WF_SITE,
		name: 'Acme',
		tokenCiphertext: 'x',
		tokenFingerprint: 'h',
		scopes: []
	});
	return ctx;
}

async function fullSync({ db, client }: Awaited<ReturnType<typeof connected>>) {
	const startedAt = new Date();
	const ids = await syncCollections(db, client, SITE, WF_SITE);
	for (const id of ids) {
		let offset: number | null = 0;
		while (offset !== null)
			offset = (await syncItemsPage(db, client, SITE, id, offset, startedAt)).next;
		await finishCollection(db, id, startedAt);
	}
	return ids;
}

describe('CMS sync', () => {
	it('copies collections, fields and every page of items', async () => {
		const ctx = await connected();
		const ids = await fullSync(ctx);
		expect(ids).toHaveLength(3);

		const collections = await ctx.db.select().from(schema.wfCollections);
		const posts = collections.find((c) => c.displayName === 'Blog Posts')!;
		expect(posts.itemCount).toBe(120);
		expect(posts.fields.map((f) => f.type)).toEqual(
			expect.arrayContaining(['RichText', 'Reference', 'MultiReference', 'Option', 'MultiImage'])
		);
		// 120 items is two pages of 100.
		expect(
			ctx.mock.log.filter((l) => l.path.endsWith(`/collections/${posts.id}/items`))
		).toHaveLength(2);

		const source = ctx.cms.find((c) => c.id === posts.id)!.items[7];
		const row = await ctx.db
			.select()
			.from(schema.wfItems)
			.where(and(eq(schema.wfItems.collectionId, posts.id), eq(schema.wfItems.id, source.id)))
			.get();
		expect(row?.name).toBe(source.fieldData.name);
		// Webflow labels every item with the primary locale's id; we store the primary locale as ''.
		expect(source.cmsLocaleId).toMatch(/^1/);
		expect(row?.localeId).toBe('');
		expect(row?.fieldData).toEqual(source.fieldData);
		expect(row && itemStatus(row)).toBe(itemStatus(source));
	});

	it('removes items and collections deleted in Webflow on the next sync', async () => {
		const ctx = await connected();
		await fullSync(ctx);
		const posts = ctx.cms.find((c) => c.displayName === 'Blog Posts')!;
		const gone = posts.items.slice(0, 5).map((i) => i.id);
		posts.items = posts.items.slice(5);
		ctx.mock.collections.delete(ctx.cms.find((c) => c.displayName === 'Categories')!.id);

		await new Promise((r) => setTimeout(r, 5));
		await fullSync(ctx);
		const collections = await ctx.db.select().from(schema.wfCollections);
		expect(collections.map((c) => c.displayName).sort()).toEqual(['Authors', 'Blog Posts']);
		expect(collections.find((c) => c.id === posts.id)?.itemCount).toBe(115);
		const left = await ctx.db
			.select({ id: schema.wfItems.id })
			.from(schema.wfItems)
			.where(eq(schema.wfItems.collectionId, posts.id));
		expect(left.map((r) => r.id)).not.toContain(gone[0]);
	});

	it('refreshes single items after a change, and drops ones deleted since', async () => {
		const ctx = await connected();
		await fullSync(ctx);
		const posts = ctx.cms.find((c) => c.displayName === 'Blog Posts')!;
		const [edited, deleted] = posts.items;
		edited.fieldData.name = 'Edited in Webflow';
		posts.items = posts.items.filter((i) => i.id !== deleted.id);

		const result = await refreshItems(ctx.db, ctx.client, SITE, posts.id, [edited.id, deleted.id]);
		expect(result).toEqual({ found: 1, gone: 1 });
		const rows = await ctx.db
			.select()
			.from(schema.wfItems)
			.where(eq(schema.wfItems.collectionId, posts.id));
		expect(rows.find((r) => r.id === edited.id)?.name).toBe('Edited in Webflow');
		expect(rows.some((r) => r.id === deleted.id)).toBe(false);
	});
});

describe('sync state', () => {
	it('lets one sync run at a time, and replaces a stale one', async () => {
		const ctx = await connected();
		const t = new Date('2026-12-01T12:00:00Z');
		expect(await claimSync(ctx.db, SITE, t)).toBe(true);
		expect(await claimSync(ctx.db, SITE, new Date(t.getTime() + 60_000))).toBe(false);
		// Still "running" 20 minutes later: the Workflow died, so a new sync may start.
		expect(await claimSync(ctx.db, SITE, new Date(t.getTime() + 20 * 60_000))).toBe(true);
		await ctx.db
			.update(schema.syncState)
			.set({ status: 'idle' })
			.where(eq(schema.syncState.siteId, SITE));
		expect(await claimSync(ctx.db, SITE, new Date(t.getTime() + 21 * 60_000))).toBe(true);
		const state = await ctx.db.select().from(schema.syncState).get();
		expect(state).toMatchObject({ status: 'running', itemsCopied: 0, collectionsDone: 0 });
	});

	it('repairs items copied under the primary locale id (migration 0003)', () => {
		const { sqlite } = database('0003');
		sqlite.exec(`
			insert into sites (id, webflow_site_id, name, token_ciphertext, token_fingerprint, scopes, created_at, updated_at)
				values ('s1', 'w1', 'Site', 'x', 'h', '[]', 0, 0);
			insert into wf_collections (id, site_id, display_name, singular_name, slug, fields, item_count, synced_at)
				values ('c1', 's1', 'Services', 'Service', 'services', '[]', 0, 0);
			insert into wf_items (collection_id, id, cms_locale_id, site_id, name, slug, field_data, is_draft, is_archived, synced_at)
				values ('c1', 'i1', '69c04a9ade621865df61b236', 's1', 'Stair Lift', 'stair-lift', '{}', 0, 0, 0),
				       ('c1', 'i2', '69c04a9ade621865df61b236', 's1', 'Ramps', 'ramps', '{}', 0, 0, 0);
		`);
		migrate(
			sqlite,
			migrationFiles().filter((f) => f >= '0003')
		);
		const rows = sqlite.prepare('select cms_locale_id as locale from wf_items').all();
		expect(rows.map((r) => r.locale)).toEqual(['', '']);
		expect(sqlite.prepare('select item_count as n from wf_collections').get()).toEqual({ n: 2 });
	});
});

describe('mock CMS writes', () => {
	it('follows Webflow publishing rules', async () => {
		const { mock, cms } = await connected();
		const posts = cms.find((c) => c.displayName === 'Blog Posts')!;
		const call = (method: string, p: string, body?: unknown) =>
			mock.fetch(`https://mock.webflow.test/v2/collections/${posts.id}${p}`, {
				method,
				headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
				body: body ? JSON.stringify(body) : undefined
			});

		const created = await call('POST', '/items/insert', {
			items: [{ fieldData: { name: 'New', slug: 'new' }, isDraft: true }]
		});
		expect(created.status).toBe(202);
		const { items } = (await created.json()) as { items: { id: string }[] };
		const id = items[0].id;
		expect(itemStatus(posts.items.find((i) => i.id === id)!)).toBe('draft');

		await call('POST', '/items/publish', { itemIds: [id] });
		expect(itemStatus(posts.items.find((i) => i.id === id)!)).toBe('published');

		await call('PATCH', '/items', {
			items: [{ id, fieldData: { name: 'Renamed' }, isDraft: true }]
		});
		expect(itemStatus(posts.items.find((i) => i.id === id)!)).toBe('changes');

		const live = await call('GET', `/items/${id}/live`);
		expect(live.status).toBe(200);
		await call('DELETE', '/items/live', { items: [{ id }] });
		expect((await call('GET', `/items/${id}/live`)).status).toBe(404);

		await call('DELETE', '/items', { items: [{ id }] });
		expect((await call('GET', `/items/${id}`)).status).toBe(404);
	});

	it('hides collections on sites the token cannot reach', async () => {
		const cms = buildMockCms([WF_SITE, 'other-site-0000000000000']);
		const mock = createMockWebflow({
			cms,
			tokens: { t: { scopes: ['cms:read'], siteIds: [WF_SITE] } }
		});
		const other = cms.find((c) => c.siteId !== WF_SITE)!;
		const response = await mock.fetch(
			`https://mock.webflow.test/v2/collections/${other.id}/items`,
			{
				headers: { authorization: 'Bearer t' }
			}
		);
		expect(response.status).toBe(404);
	});
});

describe('field helpers', () => {
	it('turns video links into embeds', () => {
		expect(videoEmbed('https://www.youtube.com/watch?v=abc123')).toBe(
			'https://www.youtube-nocookie.com/embed/abc123'
		);
		expect(videoEmbed('https://youtu.be/abc123')).toBe(
			'https://www.youtube-nocookie.com/embed/abc123'
		);
		expect(videoEmbed('https://vimeo.com/76979871')).toBe(
			'https://player.vimeo.com/video/76979871'
		);
		expect(videoEmbed('https://example.com/video.mp4')).toBeNull();
		expect(videoEmbed('not a url')).toBeNull();
	});
});
