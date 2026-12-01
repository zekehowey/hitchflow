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

function database() {
	const sqlite = new DatabaseSync(':memory:');
	sqlite.exec('PRAGMA foreign_keys = ON');
	const dir = path.resolve(import.meta.dirname, '../../migrations');
	for (const file of fs
		.readdirSync(dir)
		.filter((f) => f.endsWith('.sql'))
		.sort()) {
		for (const statement of fs
			.readFileSync(path.join(dir, file), 'utf8')
			.split('--> statement-breakpoint')) {
			if (statement.trim()) sqlite.exec(statement);
		}
	}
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
