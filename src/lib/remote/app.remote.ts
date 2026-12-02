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
	return {
		id: site.id,
		webflowSiteId: site.webflowSiteId,
		name: site.name,
		shortName: site.shortName,
		previewUrl: site.previewUrl,
		region: site.region,
		role,
		roleLabel: resolved.label,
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
