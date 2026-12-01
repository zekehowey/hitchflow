// Who may manage people. Pure functions shared by server checks and UI (which only hides
// what the server would refuse anyway).
import type { SiteRole } from '#lib/types.js';

export type DeploymentRole = 'owner' | 'admin' | 'member';

export const SITE_ROLES: { value: SiteRole; label: string; description: string }[] = [
	{
		value: 'manager',
		label: 'Site manager',
		description: 'Manages who can use this site, and can do everything an editor can.'
	},
	{ value: 'editor', label: 'Editor', description: 'Edits and publishes content on this site.' },
	{ value: 'reviewer', label: 'Reviewer', description: 'Leaves comments; cannot edit content.' },
	{ value: 'viewer', label: 'Viewer', description: 'Read-only access to this site.' }
];

export const DEPLOYMENT_ROLES: { value: DeploymentRole; label: string; description: string }[] = [
	{ value: 'owner', label: 'Owner', description: 'Full control, including other owners.' },
	{
		value: 'admin',
		label: 'Admin',
		description: 'Manages all sites, people, branding and settings.'
	},
	{ value: 'member', label: 'Member', description: 'Sees only the sites they are added to.' }
];

export function isAdminRole(role: DeploymentRole | undefined | null): boolean {
	return role === 'owner' || role === 'admin';
}

/** Admins manage people everywhere; site managers manage people on their own site. */
export function canManageSitePeople(
	actorRole: DeploymentRole,
	actorSiteRole: SiteRole | 'admin' | null | undefined
): boolean {
	return isAdminRole(actorRole) || actorSiteRole === 'manager';
}

/** Which deployment roles an actor may give someone (on invite or role change). */
export function assignableDeploymentRoles(actorRole: DeploymentRole): DeploymentRole[] {
	if (actorRole === 'owner') return ['owner', 'admin', 'member'];
	if (actorRole === 'admin') return ['admin', 'member'];
	return ['member'];
}

/**
 * Whether an actor may change another person's deployment role, disable them or remove them.
 * Nobody acts on themselves this way (no locking yourself out), and admins cannot touch owners.
 */
export function canManageUser(
	actor: { id: string; role: DeploymentRole },
	target: { id: string; role: DeploymentRole }
): boolean {
	if (actor.id === target.id) return false;
	if (actor.role === 'owner') return true;
	if (actor.role === 'admin') return target.role !== 'owner';
	return false;
}

export function canChangeDeploymentRole(
	actor: { id: string; role: DeploymentRole },
	target: { id: string; role: DeploymentRole },
	next: DeploymentRole,
	ownerCount: number
): boolean {
	if (!canManageUser(actor, target)) return false;
	if (!assignableDeploymentRoles(actor.role).includes(next)) return false;
	// Keep at least one owner.
	if (target.role === 'owner' && next !== 'owner' && ownerCount <= 1) return false;
	return true;
}

export interface CmsAccess {
	/** Change fields, create items, archive and restore. */
	edit: boolean;
	/** Publish and unpublish items on the live site. */
	publish: boolean;
	/** Delete items for good. */
	delete: boolean;
}

/**
 * CMS rights by role, until per-collection and per-field rules arrive with the permission
 * engine: editors edit and publish, site managers and admins can also delete, reviewers and
 * viewers only read.
 */
export function cmsAccess(
	deploymentRole: DeploymentRole,
	siteRole: SiteRole | 'admin' | null | undefined
): CmsAccess {
	const manager = isAdminRole(deploymentRole) || siteRole === 'admin' || siteRole === 'manager';
	const editor = manager || siteRole === 'editor';
	return { edit: editor, publish: editor, delete: manager };
}
