import { secondaryLocales, siteLocales } from '#lib/server/locales.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { query, getRequestEvent } from '$app/server';
import * as v from 'valibot';
import { requireSite, requireUser } from '#lib/server/guard.js';
import { sitesForUser } from '#lib/server/sites.js';
import type { SiteSummary } from '#lib/types.js';

/** Sites in the switcher: every site for admins, assigned sites for everyone else. */
export const getMySites = query(async (): Promise<SiteSummary[]> => {
	const user = requireUser();
	return sitesForUser(getRequestEvent().locals.db, user);
});

export const getSite = query(v.string(), async (siteId): Promise<SiteSummary> => {
	const { site, role, resolved, policy } = await requireSite(siteId);
	// Sites connected before languages were read: read them once, so Translations shows up.
	const locales = site.localesAt
		? (site.localesCache ?? [])
		: await siteLocales(getRequestEvent().locals.db, site, () => clientForSite(site)).catch(
				() => []
			);
	return {
		id: site.id,
		webflowSiteId: site.webflowSiteId,
		name: site.name,
		shortName: site.shortName,
		previewUrl: site.previewUrl,
		region: site.region,
		role,
		roleLabel: resolved.label,
		languages: secondaryLocales(locales).length,
		can: {
			people: policy.people,
			roles: policy.roles,
			sync: policy.sync,
			publishSite: policy.publishSite,
			settings: policy.settings,
			modules: policy.modules
		}
	};
});
