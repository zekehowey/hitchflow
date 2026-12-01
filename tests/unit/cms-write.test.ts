// Editing CMS items: field-level saves with conflict detection, creating, status actions and
// uploads, against the mock Webflow API and a real SQLite copy.
import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import * as schema from '../../src/lib/server/db/schema';
import { applyItemAction, createItem, sameValue, saveItem } from '../../src/lib/server/cms/write';
import { uploadAsset } from '../../src/lib/server/webflow/assets';
import { itemStatus } from '../../src/lib/cms/types';
import { SITE, WF_SITE, connected, fullSync } from './cms-fixture';

async function ready() {
	const ctx = await connected();
	await fullSync(ctx);
	const posts = ctx.cms.find((c) => c.displayName === 'Blog Posts')!;
	const row = async (id: string) =>
		ctx.db
			.select()
			.from(schema.wfItems)
			.where(and(eq(schema.wfItems.collectionId, posts.id), eq(schema.wfItems.id, id)))
			.get();
	const count = async () =>
		(await ctx.db
			.select()
			.from(schema.wfCollections)
			.where(eq(schema.wfCollections.id, posts.id))
			.get())!.itemCount;
	return { ...ctx, posts, row, count };
}

describe('saving items', () => {
	it('merges two people editing different fields of the same item', async () => {
		const { db, client, posts, row } = await ready();
		const item = posts.items[3];
		const base = { ...item.fieldData };

		const a = await saveItem(db, client, {
			siteId: SITE,
			collectionId: posts.id,
			itemId: item.id,
			fieldData: { summary: 'Summary from Ana' },
			base: { summary: base.summary }
		});
		// Ben opened the item before Ana saved, and changed the name.
		const b = await saveItem(db, client, {
			siteId: SITE,
			collectionId: posts.id,
			itemId: item.id,
			fieldData: { name: 'Name from Ben' },
			base: { name: base.name }
		});
		expect(a.ok && b.ok).toBe(true);
		expect(item.fieldData).toMatchObject({ summary: 'Summary from Ana', name: 'Name from Ben' });
		expect(await row(item.id)).toMatchObject({ name: 'Name from Ben' });
		expect((await row(item.id))?.fieldData.summary).toBe('Summary from Ana');
	});

	it('refuses to overwrite a field someone else changed, until told to', async () => {
		const { db, client, posts } = await ready();
		const item = posts.items[4];
		const base = { summary: item.fieldData.summary };
		await saveItem(db, client, {
			siteId: SITE,
			collectionId: posts.id,
			itemId: item.id,
			fieldData: { summary: 'Theirs' },
			base
		});
		const mine = await saveItem(db, client, {
			siteId: SITE,
			collectionId: posts.id,
			itemId: item.id,
			fieldData: { summary: 'Mine' },
			base
		});
		expect(mine).toMatchObject({
			ok: false,
			reason: 'conflict',
			conflicts: [{ slug: 'summary', theirs: 'Theirs' }]
		});
		expect(item.fieldData.summary).toBe('Theirs');

		const forced = await saveItem(db, client, {
			siteId: SITE,
			collectionId: posts.id,
			itemId: item.id,
			fieldData: { summary: 'Mine' },
			base,
			force: ['summary']
		});
		expect(forced.ok).toBe(true);
		expect(item.fieldData.summary).toBe('Mine');
	});

	it('is not a conflict when the other person made the same change', async () => {
		const { db, client, posts } = await ready();
		const item = posts.items[5];
		const base = { featured: item.fieldData.featured };
		const input = {
			siteId: SITE,
			collectionId: posts.id,
			itemId: item.id,
			fieldData: { featured: !base.featured },
			base
		};
		expect((await saveItem(db, client, input)).ok).toBe(true);
		expect((await saveItem(db, client, input)).ok).toBe(true);
	});

	it('reports an item deleted in Webflow and drops it from the copy', async () => {
		const { db, client, posts, row, count } = await ready();
		const item = posts.items[6];
		posts.items = posts.items.filter((i) => i.id !== item.id);
		const result = await saveItem(db, client, {
			siteId: SITE,
			collectionId: posts.id,
			itemId: item.id,
			fieldData: { name: 'x' },
			base: { name: item.fieldData.name }
		});
		expect(result).toEqual({ ok: false, reason: 'deleted' });
		expect(await row(item.id)).toBeUndefined();
		expect(await count()).toBe(119);
	});

	it('compares values the way Webflow returns them', () => {
		expect(sameValue(null, '')).toBe(true);
		expect(sameValue({ url: 'a', alt: null }, { alt: undefined, url: 'a' })).toBe(true);
		expect(sameValue(['a', 'b'], ['b', 'a'])).toBe(false);
		expect(sameValue(3, '3')).toBe(false);
	});
});

describe('creating items and changing status', () => {
	it('creates a draft, publishes, queues changes, archives, unpublishes and deletes', async () => {
		const { db, client, posts, row, count } = await ready();
		const created = await createItem(db, client, {
			siteId: SITE,
			collectionId: posts.id,
			fieldData: { name: 'Fresh post', slug: 'fresh-post' },
			isDraft: true
		});
		const status = async () => itemStatus((await row(created.id))!);
		expect(await status()).toBe('draft');
		expect(await count()).toBe(121);

		await applyItemAction(db, client, {
			siteId: SITE,
			collectionId: posts.id,
			itemIds: [created.id],
			action: 'publish'
		});
		expect(await status()).toBe('published');

		await new Promise((r) => setTimeout(r, 1600));
		await saveItem(db, client, {
			siteId: SITE,
			collectionId: posts.id,
			itemId: created.id,
			fieldData: { name: 'Fresh post, edited' },
			base: { name: 'Fresh post' }
		});
		expect(await status()).toBe('queued');

		await applyItemAction(db, client, {
			siteId: SITE,
			collectionId: posts.id,
			itemIds: [created.id],
			action: 'draft'
		});
		expect(await status()).toBe('changes');

		await applyItemAction(db, client, {
			siteId: SITE,
			collectionId: posts.id,
			itemIds: [created.id],
			action: 'archive'
		});
		expect(await status()).toBe('archived');
		await applyItemAction(db, client, {
			siteId: SITE,
			collectionId: posts.id,
			itemIds: [created.id],
			action: 'unarchive'
		});

		await applyItemAction(db, client, {
			siteId: SITE,
			collectionId: posts.id,
			itemIds: [created.id],
			action: 'unpublish'
		});
		expect((await row(created.id))?.lastPublished).toBeNull();

		await applyItemAction(db, client, {
			siteId: SITE,
			collectionId: posts.id,
			itemIds: [created.id],
			action: 'delete'
		});
		expect(await row(created.id)).toBeUndefined();
		expect(posts.items.some((i) => i.id === created.id)).toBe(false);
		expect(await count()).toBe(120);
	});

	it('deletes a published item by unpublishing it first', async () => {
		const { db, client, posts, mock, row } = await ready();
		const live = posts.items.find((i) => i.lastPublished && !i.isArchived)!;
		await applyItemAction(db, client, {
			siteId: SITE,
			collectionId: posts.id,
			itemIds: [live.id],
			action: 'delete'
		});
		const calls = mock.log
			.slice(-2)
			.map((l) => `${l.method} ${l.path.replace(/.*\/items/, '/items')}`);
		expect(calls).toEqual(['DELETE /items/live', 'DELETE /items']);
		expect(await row(live.id)).toBeUndefined();
	});
});

describe('uploads', () => {
	it('registers the file with Webflow, uploads it to storage, and returns its URL', async () => {
		const { client, mock } = await ready();
		const bytes = new TextEncoder().encode('fake png bytes');
		const md5 = async (b: Uint8Array) => createHash('md5').update(b).digest('hex');
		const uploaded = await uploadAsset(
			client,
			WF_SITE,
			{ name: 'cover photo.png', type: 'image/png', bytes },
			{ md5, fetch: mock.fetch as typeof fetch }
		);
		expect(uploaded.fileName).toBe('cover photo.png');
		const asset = mock.assets.get(uploaded.fileId)!;
		expect(asset.fileHash).toBe(await md5(bytes));
		const served = await mock.fetch(uploaded.url);
		expect(served.headers.get('content-type')).toBe('image/png');
		expect(await served.text()).toBe('fake png bytes');
	});
});
