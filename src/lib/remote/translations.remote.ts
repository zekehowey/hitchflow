// Translations (Webflow Localization): how much of each collection is translated into each
// language, the items to work on, and one item's translation to edit. Saving a translation goes
// through `saveItem` in cms.remote with a `locale`, so it gets the same checks, conflicts,
// approvals and history as any other edit.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, asc, eq, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import * as v from 'valibot';
import { schema } from '#lib/server/db/index.js';
import { requireSite, type SiteAccess } from '#lib/server/guard.js';
import { findLocale } from '#lib/server/locale-guard.js';
import { secondaryLocales, siteLocales } from '#lib/server/locales.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { itemScopeSql } from '#lib/server/permissions.js';
import { refreshItems } from '#lib/server/cms/sync.js';
import { explain, stripHidden, visibleCollection } from '#lib/server/cms/guard.js';
import {
	anyLocales,
	canCms,
	canWriteLocale,
	cmsPolicy,
	collectionRule,
	editScope,
	grantsFor,
	itemFieldModes,
	itemInScope,
	type Policy
} from '#lib/permissions/policy.js';
import {
	isTranslatable,
	translationState,
	TRANSLATION_STATES,
	type SiteLocale,
	type TranslationState
} from '#lib/locales.js';
import { itemStatus, referencedCollection } from '#lib/cms/types.js';

const db = () => getRequestEvent().locals.db;
const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const Tag = v.pipe(v.string(), v.regex(/^[A-Za-z0-9-]{1,35}$/));

/** Primary rows. Item scopes (`itemScopeSql`) are written against this table, so they apply here. */
const p = schema.wfItems;
/** A secondary locale's rows. */
const l = alias(schema.wfItems, 'l');
const joinPrimary = and(eq(p.collectionId, l.collectionId), eq(p.id, l.id), eq(p.localeId, ''));

// Mirrors translationState() in #lib/locales, so counts and lists agree.
const outdated = sql`coalesce(julianday(${p.lastUpdated}) > julianday(${l.lastUpdated}) + 1.0 / 86400, 0)`;
const translated = sql`coalesce(${l.translatedFields}, 0)`;
const translatable = sql`coalesce(${l.translatableFields}, 0)`;
const stateWhere: Record<TranslationState, SQL> = {
	untranslated: sql`(${translated} = 0 and ${translatable} > 0)`,
	outdated: sql`(${translated} > 0 and ${outdated})`,
	partial: sql`(${translated} > 0 and not ${outdated} and ${translated} < ${translatable})`,
	translated: sql`(${translatable} = 0 or (${translated} > 0 and not ${outdated} and ${translated} >= ${translatable}))`
};
const STATES = Object.keys(TRANSLATION_STATES) as TranslationState[];

/** The site's languages; if Webflow can't be reached, the copy we have. */
const languagesOf = (site: SiteAccess['site']) =>
	siteLocales(db(), site, () => clientForSite(site)).catch(() => site.localesCache ?? []);

const describe = (policy: Policy, locale: SiteLocale) => ({
	tag: locale.tag,
	displayName: locale.displayName,
	primary: locale.primary,
	enabled: locale.enabled,
	canEdit: canWriteLocale(policy, locale.tag)
});

/** A secondary language by tag, or a 404. */
async function secondary(site: Parameters<typeof findLocale>[0], tag: string) {
	const { locale, locales } = await findLocale(site, { tag });
	if (!locale || locale.primary) error(404, 'That language is not on this site.');
	return { locale, locales };
}

/** The site's languages, primary first, and which of them this person may change. */
export const siteLanguages = query(Id, async (siteId) => {
	const { policy, site } = await requireSite(siteId);
	const locales = await languagesOf(site);
	return { locales: locales.map((locale) => describe(anyLocales(policy), locale)) };
});

/** Per collection and language: how many items are translated, partly, not at all, or behind. */
export const translationOverview = query(Id, async (siteId) => {
	const { user, policy, site } = await requireSite(siteId);
	if (!policy.modules.cms && !policy.modules.pages) {
		error(403, 'Your role does not include the CMS or Pages & SEO.');
	}
	const all = await languagesOf(site);
	const languages = secondaryLocales(all);
	// Roles with Pages & SEO but not the CMS translate pages and components only.
	const collections = policy.modules.cms
		? (
				await db()
					.select({
						id: schema.wfCollections.id,
						displayName: schema.wfCollections.displayName,
						itemCount: schema.wfCollections.itemCount
					})
					.from(schema.wfCollections)
					.where(eq(schema.wfCollections.siteId, siteId))
					.orderBy(asc(schema.wfCollections.displayName))
			).filter((c) => canCms(policy, 'view', c.id).ok)
		: [];

	type Counts = Record<TranslationState, number> & { total: number };
	const counts = new Map<string, Counts>();
	const select = {
		collectionId: l.collectionId,
		localeId: l.localeId,
		total: sql<number>`count(*)`,
		untranslated: sql<number>`coalesce(sum(case when ${stateWhere.untranslated} then 1 else 0 end), 0)`,
		partial: sql<number>`coalesce(sum(case when ${stateWhere.partial} then 1 else 0 end), 0)`,
		translated: sql<number>`coalesce(sum(case when ${stateWhere.translated} then 1 else 0 end), 0)`,
		outdated: sql<number>`coalesce(sum(case when ${stateWhere.outdated} then 1 else 0 end), 0)`
	};
	const run = async (where: SQL) => {
		const rows = await db()
			.select(select)
			.from(l)
			.innerJoin(p, joinPrimary)
			.where(where)
			.groupBy(l.collectionId, l.localeId);
		for (const row of rows) counts.set(`${row.collectionId}:${row.localeId}`, row);
	};
	if (languages.length && collections.length) {
		const unscoped: string[] = [];
		for (const c of collections) {
			const scope = itemScopeSql(collectionRule(policy, c.id), user.id);
			if (scope) await run(and(eq(l.collectionId, c.id), ne(l.localeId, ''), scope)!);
			else unscoped.push(c.id);
		}
		for (let i = 0; i < unscoped.length; i += 50) {
			await run(
				and(
					eq(l.siteId, siteId),
					ne(l.localeId, ''),
					inArray(l.collectionId, unscoped.slice(i, i + 50))
				)!
			);
		}
	}
	const empty = (): Counts => ({
		total: 0,
		untranslated: 0,
		partial: 0,
		translated: 0,
		outdated: 0
	});
	return {
		languages: languages.map((locale) => describe(anyLocales(policy), locale)),
		primary: all.find((x) => x.primary)?.displayName ?? null,
		modules: { cms: policy.modules.cms, pages: policy.modules.pages },
		collections: collections.map((c) => ({
			id: c.id,
			displayName: c.displayName,
			itemCount: c.itemCount,
			byLanguage: Object.fromEntries(
				languages.map((locale) => [
					locale.tag,
					counts.get(`${c.id}:${locale.cmsLocaleId}`) ?? empty()
				])
			)
		}))
	};
});

const PER_PAGE = 50;

/** A collection's items in one language, with how translated each is. */
export const translationItems = query(
	v.object({
		siteId: Id,
		collectionId: Id,
		locale: Tag,
		state: v.optional(v.picklist(['all', ...STATES]), 'all'),
		search: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(200)), ''),
		page: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(10_000)), 1)
	}),
	async ({ siteId, collectionId, locale: tag, state, search, page }) => {
		const { user, policy, site } = await requireSite(siteId);
		const { collection, rule } = await visibleCollection(policy, siteId, collectionId);
		const { locale } = await secondary(site, tag);
		const base: SQL[] = [eq(l.collectionId, collectionId), eq(l.localeId, locale.cmsLocaleId)];
		const scope = itemScopeSql(rule, user.id);
		if (scope) base.push(scope);
		if (search) {
			const pattern = `%${search.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
			base.push(
				or(sql`${p.name} like ${pattern} escape '\\'`, sql`${l.name} like ${pattern} escape '\\'`)!
			);
		}
		const where = state === 'all' ? and(...base) : and(...base, stateWhere[state]);
		const [rows, totals] = await Promise.all([
			db()
				.select({
					id: l.id,
					name: p.name,
					localName: l.name,
					isDraft: l.isDraft,
					isArchived: l.isArchived,
					lastPublished: l.lastPublished,
					lastUpdated: l.lastUpdated,
					primaryUpdated: p.lastUpdated,
					translated: l.translatedFields,
					translatable: l.translatableFields
				})
				.from(l)
				.innerJoin(p, joinPrimary)
				.where(where)
				.orderBy(sql`${p.name} collate nocase`, asc(l.id))
				.limit(PER_PAGE)
				.offset((page - 1) * PER_PAGE),
			db()
				.select({
					all: sql<number>`count(*)`,
					...Object.fromEntries(
						STATES.map((s) => [
							s,
							sql<number>`coalesce(sum(case when ${stateWhere[s]} then 1 else 0 end), 0)`
						])
					)
				} as Record<'all' | TranslationState, SQL<number>>)
				.from(l)
				.innerJoin(p, joinPrimary)
				.where(and(...base))
				.get()
		]);
		return {
			collection: { id: collection.id, displayName: collection.displayName },
			language: describe(cmsPolicy(policy, collectionId), locale),
			items: rows.map((r) => ({
				id: r.id,
				name: r.name,
				localName: r.localName,
				state: translationState({
					translated: r.translated,
					translatable: r.translatable,
					primaryUpdated: r.primaryUpdated,
					localeUpdated: r.lastUpdated
				}),
				translated: r.translated ?? 0,
				translatable: r.translatable ?? 0,
				status: itemStatus(r),
				lastUpdated: r.lastUpdated
			})),
			counts: (totals ?? { all: 0 }) as Record<'all' | TranslationState, number>,
			perPage: PER_PAGE
		};
	}
);

/** One item in the primary language and in a secondary one, to translate it. */
export const getTranslation = query(
	v.object({ siteId: Id, collectionId: Id, itemId: Id, locale: Tag }),
	async ({ siteId, collectionId, itemId, locale: tag }) => {
		const { user, policy, site } = await requireSite(siteId);
		const { collection, rule } = await visibleCollection(policy, siteId, collectionId);
		const { locale, locales } = await secondary(site, tag);
		const scope = itemScopeSql(rule, user.id);
		const primary = await db()
			.select()
			.from(p)
			.where(and(eq(p.collectionId, collectionId), eq(p.id, itemId), eq(p.localeId, ''), scope))
			.get();
		if (!primary) error(404, 'Item not found. It may have been deleted in Webflow.');
		const modes = itemFieldModes(
			policy,
			collectionId,
			collection.fields.map((f) => f.slug),
			primary,
			user.id
		);
		const fields = collection.fields.filter((f) => modes[f.slug] !== 'hidden');
		// The roles that may change this item in this language (saving checks the same).
		const ways = grantsFor(policy, collectionId).filter(
			(w) =>
				itemInScope(editScope(collectionRule(w, collectionId)), primary, user.id) &&
				canWriteLocale(w, locale.tag)
		);
		const editing = ways.find((w) => canCms(w, 'edit', collectionId).ok);
		const publishing = ways.find((w) => canCms(w, 'publish', collectionId).ok);
		const languages = cmsPolicy(policy, collectionId);
		const local = await db()
			.select()
			.from(p)
			.where(
				and(eq(p.collectionId, collectionId), eq(p.id, itemId), eq(p.localeId, locale.cmsLocaleId))
			)
			.get();

		// Names of referenced items, to show fields that are the same in every language.
		const refIds = new Set<string>();
		for (const field of fields) {
			if (!referencedCollection(field)) continue;
			const value = primary.fieldData[field.slug];
			for (const id of Array.isArray(value) ? value : [value]) {
				if (typeof id === 'string' && id) refIds.add(id);
			}
		}
		const refs = (
			refIds.size
				? await db()
						.select({ id: p.id, name: p.name, collectionId: p.collectionId })
						.from(p)
						.where(and(eq(p.siteId, siteId), eq(p.localeId, ''), inArray(p.id, [...refIds])))
				: []
		).filter((r) => canCms(policy, 'view', r.collectionId).ok);

		const mayChange = canWriteLocale(languages, locale.tag);
		const writing = editing ? collectionRule(editing, collectionId) : rule;
		return {
			collection: {
				id: collection.id,
				displayName: collection.displayName,
				singularName: collection.singularName,
				fields: fields.map((f) => ({ ...f, translatable: isTranslatable(f) }))
			},
			modes,
			richText: writing.richText,
			language: describe(languages, locale),
			languages: secondaryLocales(locales).map((x) => describe(languages, x)),
			primaryLanguage: locales.find((x) => x.primary)?.displayName ?? 'Primary',
			primary: {
				name: primary.name,
				fieldData: stripHidden(primary.fieldData, modes),
				lastUpdated: primary.lastUpdated,
				status: itemStatus(primary)
			},
			translation: local
				? {
						fieldData: stripHidden(local.fieldData, modes),
						lastUpdated: local.lastUpdated,
						lastPublished: local.lastPublished,
						status: itemStatus(local),
						state: translationState({
							translated: local.translatedFields,
							translatable: local.translatableFields,
							primaryUpdated: primary.lastUpdated,
							localeUpdated: local.lastUpdated
						}),
						syncedAt: local.syncedAt.toISOString()
					}
				: null,
			refs: Object.fromEntries(
				refs.map((r) => [r.id, { name: r.name, collectionId: r.collectionId }])
			),
			rights: {
				edit: !!editing,
				publish: !!publishing,
				writeMode: writing.writeMode,
				why: editing
					? null
					: !canCms(policy, 'edit', collectionId).ok
						? canCms(policy, 'edit', collectionId, collection.displayName).reason
						: !mayChange
							? `Your role can't change content in ${locale.displayName}.`
							: 'Your role can only change some items here, and not this one.'
			}
		};
	}
);

/** Re-reads an item and its translation from Webflow, so editing starts from what is there now. */
export const freshenTranslation = command(
	v.object({ siteId: Id, collectionId: Id, itemId: Id, locale: Tag }),
	async ({ siteId, collectionId, itemId, locale: tag }) => {
		const { user, policy, site } = await requireSite(siteId);
		const { rule } = await visibleCollection(policy, siteId, collectionId);
		const { locale } = await secondary(site, tag);
		const scope = itemScopeSql(rule, user.id);
		const visible = await db()
			.select({ id: p.id })
			.from(p)
			.where(and(eq(p.collectionId, collectionId), eq(p.id, itemId), eq(p.localeId, ''), scope))
			.get();
		if (!visible) error(404, 'Item not found.');
		try {
			const client = await clientForSite(site);
			// The primary first: the translation's counts compare against it.
			await refreshItems(db(), client, site.id, collectionId, [itemId]);
			await refreshItems(db(), client, site.id, collectionId, [itemId], locale.cmsLocaleId);
		} catch (e) {
			explain(e);
		}
		void getTranslation({ siteId, collectionId, itemId, locale: tag }).refresh();
	}
);
