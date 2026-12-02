import { secondaryLocales } from './locales';
import { error } from '@sveltejs/kit';
import { asc, eq, inArray, or } from 'drizzle-orm';
import { encryptString, newId, sha256 } from './crypto';
import type { Db } from './db';
import { schema } from './db';
import type { SessionUser } from './auth/session';
import { webflowTokenKey } from './secrets';
import { clientForToken } from './webflow/access';
import { resolveSiteAccess } from './permissions';
import type { WebflowRegion, WebflowSite } from './webflow/types';
import type { SiteSummary } from '#lib/types.js';
import type { SiteShop } from '#lib/ecommerce.js';
import type { SiteAnalytics } from '#lib/analytics.js';
import type { SiteEnterprise } from '#lib/enterprise.js';
import { seesEnterprise, seesShop, type Policy } from '#lib/permissions/policy.js';

/** Scopes a token needs for each part of the app; shown when connecting a site. */
export const SCOPE_GROUPS = [
	{
		scope: 'sites:read',
		unlocks: 'Site details, domains, publishing status; analytics dashboards',
		required: true
	},
	{ scope: 'sites:write', unlocks: 'Publishing the site, webhooks for live sync' },
	{ scope: 'cms:read', unlocks: 'Reading CMS collections and items' },
	{ scope: 'cms:write', unlocks: 'Editing, creating and publishing CMS items' },
	{ scope: 'pages:read', unlocks: 'Page list, SEO and Open Graph settings' },
	{ scope: 'pages:write', unlocks: 'Editing page SEO, Open Graph and slugs; translating pages' },
	{ scope: 'assets:read', unlocks: 'Browsing the asset library' },
	{ scope: 'assets:write', unlocks: 'Uploading images and files' },
	{ scope: 'forms:read', unlocks: 'Form submissions inbox' },
	{ scope: 'forms:write', unlocks: 'Deleting submissions, editing hidden fields' },
	{ scope: 'comments:read', unlocks: 'Webflow comment threads in the review inbox' },
	{ scope: 'comments:write', unlocks: 'Replying to and resolving Webflow comments' },
	{ scope: 'components:read', unlocks: 'Components inside rich text; components to translate' },
	{ scope: 'components:write', unlocks: 'Translating components' },
	{ scope: 'ecommerce:read', unlocks: 'The shop’s products, stock and orders' },
	{
		scope: 'ecommerce:write',
		unlocks: 'Editing products and stock; fulfilling and refunding orders'
	},
	{ scope: 'recommendations:read', unlocks: 'AEO recommendations (beta) in AI search' },
	{
		scope: 'site_config:read',
		unlocks: 'Enterprise: redirects, robots.txt, llms.txt and the sitemap'
	},
	{
		scope: 'site_config:write',
		unlocks:
			'Enterprise: changing redirects, robots.txt, llms.txt, the sitemap and well-known files'
	},
	{
		scope: 'site_activity:read',
		unlocks: 'Enterprise: the site’s activity log in Webflow'
	},
	{
		scope: 'site_access:read',
		unlocks: 'Enterprise: who has access to the site in Webflow'
	},
	{
		scope: 'site_access:write',
		unlocks: 'Enterprise: giving, changing and removing access in Webflow'
	},
	{
		scope: 'workspace_members:read',
		unlocks: 'Enterprise: choosing workspace members to give access'
	},
	{ scope: 'branches:read', unlocks: 'Enterprise: page branches, their status and conflicts' },
	{ scope: 'branches:create', unlocks: 'Enterprise: making branches of pages' },
	{ scope: 'branches:update', unlocks: 'Enterprise: updating branches with main' },
	{ scope: 'branches:merge', unlocks: 'Enterprise: merging branches into main' },
	{ scope: 'branches:publish', unlocks: 'Enterprise: publishing branch previews to staging' },
	{ scope: 'branches:delete', unlocks: 'Enterprise: deleting branches' }
] as const;

export type { SiteSummary };

export function isAdmin(user: SessionUser | null): boolean {
	return user?.role === 'owner' || user?.role === 'admin';
}

export function requireAdmin(user: SessionUser | null): asserts user is SessionUser {
	if (!isAdmin(user)) error(403, 'Only owners and admins can do this.');
}

/** Sites the user can open: every site for admins, assigned sites for everyone else. */
export async function sitesForUser(db: Db, user: SessionUser): Promise<SiteSummary[]> {
	const columns = {
		id: schema.sites.id,
		webflowSiteId: schema.sites.webflowSiteId,
		name: schema.sites.name,
		shortName: schema.sites.shortName,
		previewUrl: schema.sites.previewUrl,
		region: schema.sites.region,
		localesCache: schema.sites.localesCache,
		shopCache: schema.sites.shopCache,
		analyticsCache: schema.sites.analyticsCache,
		enterpriseCache: schema.sites.enterpriseCache,
		appGrantId: schema.sites.appGrantId
	};
	let rows;
	if (isAdmin(user)) {
		rows = await db.select(columns).from(schema.sites).orderBy(asc(schema.sites.name));
	} else {
		// Sites the person was added to directly, or through one of their groups.
		const direct = db
			.select({ siteId: schema.siteMembers.siteId })
			.from(schema.siteMembers)
			.where(eq(schema.siteMembers.userId, user.id));
		const viaGroups = db
			.select({ siteId: schema.siteGroups.siteId })
			.from(schema.siteGroups)
			.innerJoin(schema.groupMembers, eq(schema.groupMembers.groupId, schema.siteGroups.groupId))
			.where(eq(schema.groupMembers.userId, user.id));
		rows = await db
			.select(columns)
			.from(schema.sites)
			.where(or(inArray(schema.sites.id, direct), inArray(schema.sites.id, viaGroups)))
			.orderBy(asc(schema.sites.name));
	}
	const out: SiteSummary[] = [];
	for (const {
		localesCache,
		shopCache,
		analyticsCache,
		enterpriseCache,
		appGrantId,
		...row
	} of rows) {
		const access = await resolveSiteAccess(db, user, row.id);
		if (!access) continue;
		out.push({
			...row,
			languages: secondaryLocales(localesCache ?? []).length,
			shop: shopSummary(shopCache, access.policy),
			analytics: analyticsSummary(analyticsCache, access.policy),
			enterprise: enterpriseSummary(enterpriseCache, access.policy, isAdmin(user)),
			customCode: appGrantId ? access.policy.customCode : 'none',
			role: access.preset,
			roleLabel: access.label,
			can: {
				people: access.policy.people,
				roles: access.policy.roles,
				sync: access.policy.sync,
				publishSite: access.policy.publishSite,
				settings: access.policy.settings,
				modules: access.policy.modules
			}
		});
	}
	return out;
}

/** What the sidebar shows of the shop: nothing without one, or without rights to any of it. */
export function shopSummary(shop: SiteShop | null, policy: Policy): SiteSummary['shop'] {
	if (!shop?.enabled || !seesShop(policy)) return null;
	return { products: policy.ecommerce.products, orders: policy.ecommerce.orders };
}

/** The analytics products to show, when the role includes them and the site has any. */
export function analyticsSummary(
	a: SiteAnalytics | null,
	policy: Policy
): SiteSummary['analytics'] {
	if (!a || !policy.modules.analytics) return null;
	const summary = {
		analyze: a.analyze,
		aeo: a.aeo,
		optimize: !!a.optimizeId,
		recommendations: a.aeo && a.recommendations
	};
	return summary.analyze || summary.aeo || summary.optimize ? summary : null;
}

/** The Enterprise configuration to show: none off Enterprise, or without rights to any of it. */
export function enterpriseSummary(
	e: SiteEnterprise | null,
	policy: Policy,
	admin = false
): SiteSummary['enterprise'] {
	if (!e?.enterprise) return null;
	const auditLog = admin && !!e.auditLog;
	if (!seesEnterprise(policy) && !auditLog) return null;
	return {
		redirects: policy.enterprise.redirects,
		indexing: policy.enterprise.indexing,
		activity: policy.enterprise.activity,
		members: policy.enterprise.members,
		auditLog,
		// Page branching is a beta only some Enterprise workspaces have. A token without the scope
		// can't tell, so the page says how to reconnect.
		branches:
			e.branches || e.missingScopes?.includes('branches:read') ? policy.enterprise.branches : 'none'
	};
}

export { clientForSite, clientForToken, gateFor } from './webflow/access';

export interface TokenInspection {
	scopes: string[];
	rateLimit: number | null;
	sites: Pick<WebflowSite, 'id' | 'displayName' | 'shortName' | 'previewUrl' | 'workspaceId'>[];
}

export async function inspectToken(token: string, region: WebflowRegion): Promise<TokenInspection> {
	const client = await clientForToken(token, region);
	const info = await client.introspect();
	const sites = await client.listSites();
	return {
		scopes: info.authorization.scope.split(/[,\s]+/).filter(Boolean),
		rateLimit: info.authorization.rateLimit ?? null,
		sites: sites.map(({ id, displayName, shortName, previewUrl, workspaceId }) => ({
			id,
			displayName,
			shortName,
			previewUrl,
			workspaceId
		}))
	};
}

export async function connectSites(
	db: Db,
	user: SessionUser,
	input: { token: string; region: WebflowRegion; inspection: TokenInspection; siteIds: string[] }
) {
	const key = await webflowTokenKey();
	const fingerprint = await sha256(input.token);
	const chosen = input.inspection.sites.filter((s) => input.siteIds.includes(s.id));
	const rows = await Promise.all(
		chosen.map(async (s) => ({
			id: newId(),
			webflowSiteId: s.id,
			workspaceId: s.workspaceId ?? null,
			name: s.displayName,
			shortName: s.shortName ?? null,
			previewUrl: s.previewUrl ?? null,
			region: input.region,
			tokenCiphertext: await encryptString(key, input.token),
			tokenFingerprint: fingerprint,
			scopes: input.inspection.scopes,
			rateLimit: input.inspection.rateLimit,
			createdBy: user.id
		}))
	);
	for (const row of rows) {
		await db
			.insert(schema.sites)
			.values(row)
			.onConflictDoUpdate({
				target: schema.sites.webflowSiteId,
				set: {
					name: row.name,
					shortName: row.shortName,
					previewUrl: row.previewUrl,
					region: row.region,
					tokenCiphertext: row.tokenCiphertext,
					tokenFingerprint: row.tokenFingerprint,
					scopes: row.scopes,
					rateLimit: row.rateLimit,
					updatedAt: new Date()
				}
			});
		await db.insert(schema.auditLog).values({
			id: newId(),
			actorUserId: user.id,
			action: 'site.connect',
			target: row.webflowSiteId,
			data: { name: row.name, scopes: row.scopes }
		});
	}
	return rows.map((r) => r.webflowSiteId);
}
