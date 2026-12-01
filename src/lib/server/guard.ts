import { error } from '@sveltejs/kit';
import { getRequestEvent } from '$app/server';
import { and, eq } from 'drizzle-orm';
import { canManageSitePeople, isAdminRole } from '#lib/access.js';
import type { SiteRole } from '#lib/types.js';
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
	/** `admin` for owners and admins, otherwise the person's role on this site. */
	role: SiteRole | 'admin';
}

/** Loads a site the signed-in person can open; 404 otherwise (no hint it exists). */
export async function requireSite(siteId: string): Promise<SiteAccess> {
	const user = requireUser();
	const { locals } = getRequestEvent();
	const site = await locals.db.select().from(schema.sites).where(eq(schema.sites.id, siteId)).get();
	if (!site) error(404, 'Site not found.');
	if (isAdminRole(user.role)) return { user, site, role: 'admin' };
	const membership = await locals.db
		.select({ role: schema.siteMembers.role })
		.from(schema.siteMembers)
		.where(and(eq(schema.siteMembers.siteId, siteId), eq(schema.siteMembers.userId, user.id)))
		.get();
	if (!membership) error(404, 'Site not found.');
	return { user, site, role: membership.role };
}

export async function requireSiteManager(siteId: string): Promise<SiteAccess> {
	const access = await requireSite(siteId);
	if (!canManageSitePeople(access.user.role, access.role)) {
		error(403, 'Only site managers and admins can manage people on this site.');
	}
	return access;
}

export function clientAddress(): string | null {
	try {
		return getRequestEvent().getClientAddress();
	} catch {
		return null;
	}
}
