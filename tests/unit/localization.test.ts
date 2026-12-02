// Localization (7a): translation counts and states, the language permission, and copying and
// writing secondary locales against the mock Webflow API.
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import * as schema from '../../src/lib/server/db/schema';
import {
	isTranslatable,
	localeByTag,
	needsTranslation,
	translationCounts,
	translationState,
	type SiteLocale
} from '../../src/lib/locales';
import {
	canWriteLocale,
	cmsPolicy,
	emptyPolicy,
	mergePolicies,
	normalizePolicy,
	presetPolicy,
	PRESETS
} from '../../src/lib/permissions/policy';
import { finishCollection, refreshItems, syncItemsPage } from '../../src/lib/server/cms/sync';
import { publishLocale, saveItem } from '../../src/lib/server/cms/write';
import { secondaryLocales, storeLocales, toSiteLocales } from '../../src/lib/server/locales';
import { parseDelivery } from '../../src/lib/server/webflow/webhooks';
import { localizeMockCms } from '../mock-webflow/cms';
import { SITE, WF_SITE, connected, fullSync } from './cms-fixture';

const text = (slug: string, type = 'PlainText') => ({ slug, type, isEditable: true });

describe('translation counts', () => {
	const fields = [
		text('name'),
		text('summary'),
		text('body', 'RichText'),
		text('cover', 'Image'),
		text('author', 'Reference')
	];

	it('counts only text fields the primary language has filled in', () => {
		expect(isTranslatable(text('x', 'Link'))).toBe(true);
		expect(isTranslatable(text('x', 'Option'))).toBe(false);
		expect(isTranslatable({ type: 'PlainText', isEditable: false })).toBe(false);
		// Links, emails, phones and the slug may differ by language, but needn't.
		expect(needsTranslation(text('x', 'Link'))).toBe(false);
		expect(needsTranslation(text('slug'))).toBe(false);
		const primary = { name: 'Hello', summary: '', body: '<p>Hi</p>', cover: { url: 'a' } };
		expect(translationCounts(fields, primary, primary)).toEqual({
			translatable: 2,
			translated: 0
		});
		expect(translationCounts(fields, primary, { ...primary, name: 'Bonjour' })).toEqual({
			translatable: 2,
			translated: 1
		});
		// Emptying a field in the translation isn't translating it.
		expect(translationCounts(fields, primary, { ...primary, body: '' }).translated).toBe(0);
	});

	it('names the state, including translations the original has moved past', () => {
		const at = (m: number) => new Date(Date.UTC(2026, 0, 1, 0, m)).toISOString();
		const row = { primaryUpdated: at(0), localeUpdated: at(0) };
		expect(translationState({ ...row, translated: 0, translatable: 3 })).toBe('untranslated');
		expect(translationState({ ...row, translated: 1, translatable: 3 })).toBe('partial');
		expect(translationState({ ...row, translated: 3, translatable: 3 })).toBe('translated');
		// Nothing to translate counts as done.
		expect(translationState({ ...row, translated: 0, translatable: 0 })).toBe('translated');
		expect(translationState({ ...row, translated: null, translatable: null })).toBe('translated');
		expect(
			translationState({
				translated: 3,
				translatable: 3,
				primaryUpdated: at(5),
				localeUpdated: at(1)
			})
		).toBe('outdated');
		// Saved together (within a second) is not "changed since".
		expect(
			translationState({
				translated: 3,
				translatable: 3,
				primaryUpdated: new Date(Date.parse(at(1)) + 500).toISOString(),
				localeUpdated: at(1)
			})
		).toBe('translated');
	});

	it('finds locales by tag in any case', () => {
		const locales = [{ tag: 'fr-CA' }, { tag: 'de' }] as SiteLocale[];
		expect(localeByTag(locales, 'FR-ca')?.tag).toBe('fr-CA');
		expect(localeByTag(locales, 'es')).toBeUndefined();
		expect(localeByTag(locales, null)).toBeUndefined();
	});
});

describe('the language permission', () => {
	it('lets presets write every language and an empty policy none', () => {
		for (const preset of PRESETS) {
			expect(presetPolicy(preset).locales).toBe('all');
		}
		expect(emptyPolicy().locales).toEqual([]);
		expect(canWriteLocale({ locales: 'all' }, null)).toBe(true);
		expect(canWriteLocale({ locales: ['fr'] }, 'FR')).toBe(true);
		expect(canWriteLocale({ locales: ['fr'] }, 'de')).toBe(false);
		// The primary language has a tag too; a list without it can't write the primary.
		expect(canWriteLocale({ locales: ['fr'] }, null)).toBe(false);
	});

	it('merges roles to the union of their languages', () => {
		const fr = { ...presetPolicy('editor'), locales: ['fr'] };
		const de = { ...presetPolicy('editor'), locales: ['de'] };
		expect(mergePolicies([fr, de]).locales).toEqual(expect.arrayContaining(['fr', 'de']));
		// Viewers change nothing, so they add no language: the translator still writes French only.
		const both = mergePolicies([fr, presetPolicy('viewer')]);
		expect(both.locales).toEqual(['fr']);
		expect(cmsPolicy(both, 'c1').locales).toEqual(['fr']);
	});

	it('keeps stored languages, and treats roles saved before languages existed as all', () => {
		const editor = presetPolicy('editor');
		expect(normalizePolicy({ ...editor, locales: ['fr', '', 3, 'fr'] }, 'editor').locales).toEqual([
			'fr'
		]);
		const old: Partial<typeof editor> = { ...editor };
		delete old.locales;
		expect(normalizePolicy(old, 'editor').locales).toBe('all');
		expect(normalizePolicy({ ...editor, locales: 'fr' }, 'editor').locales).toBe('all');
	});
});

async function localized() {
	const ctx = await connected();
	const locales = localizeMockCms(ctx.cms, WF_SITE)!;
	const site = ctx.mock.sites.get(WF_SITE)!;
	site.locales = locales;
	const fr = locales.secondary[0].cmsLocaleId;
	const de = locales.secondary[1].cmsLocaleId;
	const posts = ctx.cms.find((c) => c.slug === 'blog-posts')!;
	return { ...ctx, locales, fr, de, posts };
}

async function syncLocale(
	ctx: Awaited<ReturnType<typeof localized>>,
	collectionId: string,
	cmsLocaleId: string,
	startedAt: Date
) {
	let at: number | null = 0;
	while (at !== null) {
		at = (await syncItemsPage(ctx.db, ctx.client, SITE, collectionId, at, startedAt, cmsLocaleId))
			.next;
	}
}

const row = (ctx: Awaited<ReturnType<typeof localized>>, itemId: string, localeId: string) =>
	ctx.db
		.select()
		.from(schema.wfItems)
		.where(
			and(
				eq(schema.wfItems.collectionId, ctx.posts.id),
				eq(schema.wfItems.id, itemId),
				eq(schema.wfItems.localeId, localeId)
			)
		)
		.get();

describe('secondary locales', () => {
	it("reads the site's languages, primary first", async () => {
		const ctx = await localized();
		const site = await ctx.client.request<{ locales: unknown }>('GET', `/sites/${WF_SITE}`);
		const locales = toSiteLocales(site.locales as Parameters<typeof toSiteLocales>[0]);
		expect(locales.map((l) => [l.tag, l.primary])).toEqual([
			['en', true],
			['fr', false],
			['de', false]
		]);
		expect(secondaryLocales(locales).map((l) => l.cmsLocaleId)).toEqual([ctx.fr, ctx.de]);
		await storeLocales(ctx.db, SITE, locales);
		const stored = await ctx.db
			.select({ localesCache: schema.sites.localesCache })
			.from(schema.sites)
			.where(eq(schema.sites.id, SITE))
			.get();
		expect(stored?.localesCache?.map((l) => l.tag)).toEqual(['en', 'fr', 'de']);
		// A site without Localization has no locales.
		expect(toSiteLocales(null)).toEqual([]);
	});

	it('copies each language as its own rows, with how much is translated', async () => {
		const ctx = await localized();
		const startedAt = new Date();
		await fullSync(ctx);
		await syncLocale(ctx, ctx.posts.id, ctx.fr, startedAt);

		const [full, titleOnly, none] = [ctx.posts.items[0], ctx.posts.items[6], ctx.posts.items[20]];
		const primary = await row(ctx, full.id, '');
		const french = await row(ctx, full.id, ctx.fr);
		expect(primary?.name).toBe(full.fieldData.name);
		expect(french?.name).toBe(`Article : ${full.fieldData.name}`);
		expect(french?.translatedFields).toBe(french?.translatableFields);
		expect(french?.translatableFields).toBeGreaterThan(1);
		const partial = await row(ctx, titleOnly.id, ctx.fr);
		expect(partial?.translatedFields).toBe(1);
		const untouched = await row(ctx, none.id, ctx.fr);
		expect(untouched?.translatedFields).toBe(0);
		expect(untouched?.fieldData).toEqual(none.fieldData);

		// The item count is the primary language's.
		await finishCollection(ctx.db, ctx.posts.id, startedAt);
		const collection = await ctx.db
			.select({ itemCount: schema.wfCollections.itemCount })
			.from(schema.wfCollections)
			.where(eq(schema.wfCollections.id, ctx.posts.id))
			.get();
		expect(collection?.itemCount).toBe(ctx.posts.items.length);
	});

	it("keeps translations when a sync couldn't read the languages", async () => {
		const ctx = await localized();
		const first = new Date();
		await fullSync(ctx);
		await syncLocale(ctx, ctx.posts.id, ctx.fr, first);
		await new Promise((r) => setTimeout(r, 5));
		const second = new Date();
		await fullSync(ctx);
		const item = ctx.posts.items[0].id;
		// fullSync's finish drops what this run didn't see: translations, here.
		expect(await row(ctx, item, ctx.fr)).toBeUndefined();

		await syncLocale(ctx, ctx.posts.id, ctx.fr, second);
		await new Promise((r) => setTimeout(r, 5));
		const third = new Date();
		let offset: number | null = 0;
		while (offset !== null) {
			offset = (await syncItemsPage(ctx.db, ctx.client, SITE, ctx.posts.id, offset, third)).next;
		}
		await finishCollection(ctx.db, ctx.posts.id, third, { keepTranslations: true });
		expect((await row(ctx, item, ctx.fr))?.name).toMatch(/^Article : /);
	});

	it('saves a translation without touching the primary, and spots conflicts in it', async () => {
		const ctx = await localized();
		const startedAt = new Date();
		await fullSync(ctx);
		await syncLocale(ctx, ctx.posts.id, ctx.fr, startedAt);
		const item = ctx.posts.items[6];
		const before = (await row(ctx, item.id, ctx.fr))!;

		const result = await saveItem(ctx.db, ctx.client, {
			siteId: SITE,
			collectionId: ctx.posts.id,
			itemId: item.id,
			fieldData: { summary: 'Un résumé.' },
			base: { summary: before.fieldData.summary },
			cmsLocaleId: ctx.fr
		});
		expect(result.ok).toBe(true);
		const patch = ctx.mock.log.findLast((l) => l.method === 'PATCH');
		expect(patch?.path).toBe(`/v2/collections/${ctx.posts.id}/items`);
		expect(ctx.posts.variants?.[item.id]?.[ctx.fr]?.fieldData.summary).toBe('Un résumé.');
		expect(item.fieldData.summary).not.toBe('Un résumé.');
		const after = await row(ctx, item.id, ctx.fr);
		expect(after?.fieldData.summary).toBe('Un résumé.');
		expect(after?.translatedFields).toBe(2);
		expect((await row(ctx, item.id, ''))?.fieldData.summary).toBe(item.fieldData.summary);

		// Someone else changed the French title meanwhile: saving over it is a conflict.
		ctx.posts.variants![item.id][ctx.fr].fieldData.name = 'Changé dans Webflow';
		const clash = await saveItem(ctx.db, ctx.client, {
			siteId: SITE,
			collectionId: ctx.posts.id,
			itemId: item.id,
			fieldData: { name: 'Mon titre' },
			base: { name: before.fieldData.name },
			cmsLocaleId: ctx.fr
		});
		expect(clash).toMatchObject({ ok: false, reason: 'conflict' });
	});

	it('publishes one language of an item', async () => {
		const ctx = await localized();
		const startedAt = new Date();
		await fullSync(ctx);
		await syncLocale(ctx, ctx.posts.id, ctx.de, startedAt);
		const item = ctx.posts.items[0];
		const primaryPublished = item.lastPublished;
		await new Promise((r) => setTimeout(r, 5));
		const { errors } = await publishLocale(ctx.db, ctx.client, {
			siteId: SITE,
			collectionId: ctx.posts.id,
			itemIds: [item.id],
			cmsLocaleId: ctx.de
		});
		expect(errors).toEqual([]);
		expect(ctx.mock.log.findLast((l) => l.method === 'POST')?.path).toBe(
			`/v2/collections/${ctx.posts.id}/items/publish`
		);
		expect(item.lastPublished).toBe(primaryPublished);
		const german = await row(ctx, item.id, ctx.de);
		expect(german?.lastPublished).toBe(ctx.posts.variants![item.id][ctx.de].lastPublished);
	});

	it('refreshes one language after a webhook, and an item gone from it leaves only that language', async () => {
		const ctx = await localized();
		const startedAt = new Date();
		await fullSync(ctx);
		await syncLocale(ctx, ctx.posts.id, ctx.fr, startedAt);
		const item = ctx.posts.items[1];
		ctx.posts.variants![item.id][ctx.fr].fieldData.name = 'Nouveau titre';
		await refreshItems(ctx.db, ctx.client, SITE, ctx.posts.id, [item.id], ctx.fr);
		expect((await row(ctx, item.id, ctx.fr))?.name).toBe('Nouveau titre');
		expect((await row(ctx, item.id, ''))?.name).toBe(item.fieldData.name);

		ctx.posts.items = ctx.posts.items.filter((i) => i.id !== item.id);
		await refreshItems(ctx.db, ctx.client, SITE, ctx.posts.id, [item.id], ctx.fr);
		expect(await row(ctx, item.id, ctx.fr)).toBeUndefined();
		// The primary row goes with the primary's own refresh, not a translation's.
		expect(await row(ctx, item.id, '')).toBeDefined();
	});

	it("reads a webhook's locale", () => {
		const parsed = parseDelivery(
			JSON.stringify({
				triggerType: 'collection_item_changed',
				payload: { id: 'i1', collectionId: 'c1', cmsLocaleId: 'loc-fr' }
			})
		);
		expect(JSON.stringify(parsed)).toContain('loc-fr');
	});
});
