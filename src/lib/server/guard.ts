import { error } from '@sveltejs/kit';
import { getRequestEvent } from '$app/server';
import { eq } from 'drizzle-orm';
import { isAdminRole } from '#lib/access.js';
import type { SiteRole } from '#lib/types.js';
import { policyCovers, type Policy } from '#lib/permissions/policy.js';
import { resolveSiteAccess, type ResolvedAccess } from './permissions.js';
import type { SessionUser } from './auth/session.js';
import { schema } from './db/index.js';

/** The signed-in person, or a 401 for remote calls made without a session. */
export function requireUser(): SessionUser {
	const { locals } = getRequestEvent();
	if (!locals.user) error(401, 'Sign in first.');
	return locals.user;
}

export function requireAdmin(): SessionUser {
	const user = requireUser();
	if (!isAdminRole(user.role)) error(403, 'Only owners and admins can do this.');
	return user;
}

export interface SiteAccess {
	user: SessionUser;
	site: schema.Site;
	/** `admin` for owners and admins, otherwise the strongest preset among the person's roles. */
	role: SiteRole | 'admin';
	/** The person's effective permissions on this site. */
	policy: Policy;
	resolved: ResolvedAccess;
}

/** Loads a site the signed-in person can open; 404 otherwise (no hint it exists). */
export async function requireSite(siteId: string): Promise<SiteAccess> {
	const user = requireUser();
	const { locals } = getRequestEvent();
	// An API token limited to some sites can't see the others.
	if (locals.apiToken?.siteIds && !locals.apiToken.siteIds.includes(siteId)) {
		error(404, 'Site not found.');
	}
	const site = await locals.db.select().from(schema.sites).where(eq(schema.sites.id, siteId)).get();
	if (!site) error(404, 'Site not found.');
	const resolved = await resolveSiteAccess(locals.db, user, siteId);
	if (!resolved) error(404, 'Site not found.');
	return { user, site, role: resolved.preset, policy: resolved.policy, resolved };
}

export async function requireSiteManager(siteId: string): Promise<SiteAccess> {
	const access = await requireSite(siteId);
	if (!access.policy.people) {
		error(403, 'Only site managers and admins can manage people on this site.');
	}
	return access;
}

/**
 * Refuses giving, creating or changing a role that allows more than the person doing it may do
 * themselves (see `policyCovers`). Admins may give any role.
 */
export function requireWithin(access: SiteAccess, policy: Policy, what = 'That role') {
	if (access.resolved.admin) return;
	if (!policyCovers(access.policy, policy)) {
		error(403, `${what} allows more than your own role does. Ask an admin.`);
	}
}

export function clientAddress(): string | null {
	try {
		return getRequestEvent().getClientAddress();
	} catch {
		return null;
	}
}

/**
 * Marks a remote function as deliberately open to signed-out visitors (signing in, accepting an
 * invite). Every such function must still validate its input and throttle where it matters.
 */
export function allowAnonymous(): void {}
