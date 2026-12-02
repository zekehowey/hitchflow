import { secondaryLocales, siteLocales } from '#lib/server/locales.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { query, getRequestEvent } from '$app/server';
import * as v from 'valibot';
import { requireSite, requireUser } from '#lib/server/guard.js';
import {
	analyticsSummary,
	enterpriseSummary,
	isAdmin,
	shopSummary,
	sitesForUser
} from '#lib/server/sites.js';
import { siteShop } from '#lib/server/ecommerce/webflow.js';
import { siteAnalytics } from '#lib/server/analytics/webflow.js';
import { siteEnterprise } from '#lib/server/enterprise/webflow.js';
import { seesEnterprise } from '#lib/permissions/policy.js';
import type { SiteSummary } from '#lib/types.js';

/** Sites in the switcher: every site for admins, assigned sites for everyone else. */
export const getMySites = query(async (): Promise<SiteSummary[]> => {
	const user = requireUser();
	return sitesForUser(getRequestEvent().locals.db, user);
});

export const getSite = query(v.string(), async (siteId): Promise<SiteSummary> => {
	const { site, role, resolved, policy } = await requireSite(siteId);
	const user = requireUser();
	// Sites connected before languages were read: read them once, so Translations shows up.
	const locales = site.localesAt
		? (site.localesCache ?? [])
		: await siteLocales(getRequestEvent().locals.db, site, () => clientForSite(site)).catch(
				() => []
			);
	// Whether the site has a shop: read once for sites connected before, then every few hours,
	// so switching Ecommerce on in Webflow shows up without a sync.
	const shop = await siteShop(getRequestEvent().locals.db, site, () => clientForSite(site)).catch(
		() => site.shopCache
	);
	// Which analytics products it has (Analyze, AEO, Optimize), read the same way; only looked
	// up for roles that include them.
	const analytics = policy.modules.analytics
		? await siteAnalytics(getRequestEvent().locals.db, site, () => clientForSite(site)).catch(
				() => site.analyticsCache
			)
		: site.analyticsCache;
	// Whether it's on Enterprise (redirects, robots.txt, the Webflow team…), for roles that may see
	// any of that and for admins (the workspace audit log).
	const enterprise =
		seesEnterprise(policy) || isAdmin(user)
			? await siteEnterprise(getRequestEvent().locals.db, site, () => clientForSite(site)).catch(
					() => site.enterpriseCache
				)
			: site.enterpriseCache;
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
		shop: shopSummary(shop, policy),
		analytics: analyticsSummary(analytics, policy),
		enterprise: enterpriseSummary(enterprise, policy, isAdmin(user)),
		customCode: site.appGrantId ? policy.customCode : 'none',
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
