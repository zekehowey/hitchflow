// Refuses changes in a language the person's role doesn't cover (Webflow Localization).
import { getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { canWriteLocale, type Policy } from '#lib/permissions/policy.js';
import type { SiteLocale } from '#lib/locales.js';
import type { SiteAccess } from '#lib/server/guard.js';
import { siteLocales } from '#lib/server/locales.js';
import { clientForSite } from '#lib/server/webflow/access.js';

/** Why a policy may not change content in a language: the languages it may change, in words. */
export function localeRefusal(policy: Pick<Policy, 'locales'>, locales: SiteLocale[]) {
	return limitedTo(policy.locales === 'all' ? [] : policy.locales, locales);
}

/** The languages a policy limited to some may change, in words. */
function limitedTo(tags: string[], locales: SiteLocale[]) {
	const names = tags.map((tag) => {
		const l = locales.find((x) => x.tag.toLowerCase() === tag.toLowerCase());
		return l ? l.displayName : tag;
	});
	if (!names.length) return "Your role can't change content in any language.";
	return `Your role can only change content in ${names.join(', ')}.`;
}

/** Which locale: its tag, its CMS locale id, or its page locale id. None: the primary. */
export interface LocaleRef {
	tag?: string;
	cmsLocaleId?: string;
	localeId?: string;
}

/** Finds a secondary locale on the site, or the primary when the reference is empty. */
export async function findLocale(
	site: SiteAccess['site'],
	ref: LocaleRef
): Promise<{ locales: SiteLocale[]; locale: SiteLocale | null }> {
	const locales = await siteLocales(getRequestEvent().locals.db, site, () => clientForSite(site));
	const wanted = ref.tag || ref.cmsLocaleId || ref.localeId;
	if (!wanted) return { locales, locale: locales.find((l) => l.primary) ?? null };
	const locale = locales.find(
		(l) =>
			!l.primary &&
			(ref.tag
				? l.tag.toLowerCase() === ref.tag.toLowerCase()
				: ref.cmsLocaleId
					? l.cmsLocaleId === ref.cmsLocaleId
					: l.id === ref.localeId)
	);
	if (!locale) error(404, 'That language is not on this site.');
	return { locales, locale };
}

/**
 * Checks the person may change content in a locale: the primary when `ref` is empty, or a
 * secondary locale. Returns the locale, or null on a site without languages when no limit
 * applies.
 */
export async function requireLocale(
	access: Pick<SiteAccess, 'policy' | 'site'>,
	ref: LocaleRef = {}
): Promise<SiteLocale | null> {
	const { policy, site } = access;
	// Roles with every language need no lookup for the primary.
	if (policy.locales === 'all' && !ref.tag && !ref.cmsLocaleId && !ref.localeId) return null;
	const { locales, locale } = await findLocale(site, ref);
	if (!canWriteLocale(policy, locale?.tag ?? null)) {
		error(403, localeRefusal(policy, locales));
	}
	return locale;
}

/** Whether the person may change content in a locale (see requireLocale), without refusing. */
export async function mayChangeLocale(
	access: Pick<SiteAccess, 'policy' | 'site'>,
	ref: LocaleRef = {}
): Promise<boolean> {
	if (access.policy.locales === 'all') return true;
	try {
		await requireLocale(access, ref);
		return true;
	} catch {
		return false;
	}
}
