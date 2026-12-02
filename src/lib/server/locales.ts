// The site's languages, read from Webflow and cached on the site row. Worker-safe, so the sync
// Workflow and SvelteKit share it.
import { eq } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from './db/schema';
import type { WebflowClient } from './webflow/client';
import type { Locale, WebflowSite } from './webflow/types';
import type { SiteLocale } from '../locales';

type Db = DrizzleD1Database<typeof schema>;

/** Locales rarely change; re-read them at most this often. */
export const LOCALES_MAX_AGE_MS = 60 * 60 * 1000;

const toLocale = (l: Locale, primary: boolean): SiteLocale => ({
	id: l.id,
	cmsLocaleId: l.cmsLocaleId,
	tag: l.tag,
	displayName: l.displayName || l.tag,
	enabled: l.enabled !== false,
	primary,
	subdirectory: l.subdirectory ?? ''
});

/** Webflow's `locales` (absent on sites without Localization) as a list, primary first. */
export function toSiteLocales(locales: WebflowSite['locales']): SiteLocale[] {
	if (!locales?.primary) return [];
	return [
		toLocale(locales.primary, true),
		...(locales.secondary ?? []).map((l) => toLocale(l, false))
	];
}

export async function storeLocales(db: Db, siteId: string, locales: SiteLocale[]) {
	await db
		.update(schema.sites)
		.set({ localesCache: locales, localesAt: new Date() })
		.where(eq(schema.sites.id, siteId));
}

/**
 * The site's locales, primary first; [] for a site without Localization. Re-read from Webflow
 * when the copy is older than an hour (or `fresh`), falling back to the copy if Webflow fails.
 */
export async function siteLocales(
	db: Db,
	site: Pick<schema.Site, 'id' | 'webflowSiteId' | 'localesCache' | 'localesAt'>,
	client: () => Promise<WebflowClient>,
	options: { fresh?: boolean } = {}
): Promise<SiteLocale[]> {
	const age = site.localesAt ? Date.now() - site.localesAt.getTime() : Infinity;
	if (site.localesCache && !options.fresh && age < LOCALES_MAX_AGE_MS) return site.localesCache;
	try {
		const wf = await (
			await client()
		).request<WebflowSite>('GET', `/sites/${encodeURIComponent(site.webflowSiteId)}`, {
			priority: 'background'
		});
		const locales = toSiteLocales(wf.locales);
		await storeLocales(db, site.id, locales);
		return locales;
	} catch (e) {
		if (site.localesCache) return site.localesCache;
		throw e;
	}
}

/** Secondary locales that are switched on: the ones the sync copies and translators work in. */
export const secondaryLocales = (locales: SiteLocale[]) =>
	locales.filter((l) => !l.primary && l.enabled && l.cmsLocaleId);
