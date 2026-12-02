// The Webflow team of an Enterprise site: its activity log in Webflow, who has access to it there
// (granting, changing and removing their Webflow role), and for owners and admins the workspace's
// audit log. Role changes and removals are checked against what the person saw, so someone else's
// change in the meantime (here or in Webflow) is shown instead of being overwritten.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import * as v from 'valibot';
import { requireSite } from '#lib/server/guard.js';
import { isAdmin } from '#lib/server/sites.js';
import { audit } from '#lib/server/audit.js';
import { publish } from '#lib/server/realtime.js';
import { topics } from '#lib/realtime/protocol.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { WebflowApiError } from '#lib/server/webflow/client.js';
import { webflowSaid } from '#lib/server/cms/guard.js';
import { siteEnterprise } from '#lib/server/enterprise/webflow.js';
import {
	grantSiteAccess,
	listActivity,
	listAudit,
	listSiteMembers,
	listWorkspaceMembers,
	removeSiteAccess,
	setSiteRole,
	siteMember,
	siteMemberByEmail
} from '#lib/server/enterprise/team.js';
import {
	AUDIT_TYPES,
	EMAIL,
	GRANTABLE_ROLES,
	memberName,
	sameRole,
	siteRoleLabel
} from '#lib/webflow-team.js';

const db = () => getRequestEvent().locals.db;
const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const WebflowId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}$/));
const Email = v.pipe(v.string(), v.trim(), v.toLowerCase(), v.maxLength(320), v.regex(EMAIL));
const Role = v.object({
	siteRole: v.picklist(GRANTABLE_ROLES),
	siteRoleId: v.optional(v.nullable(WebflowId))
});
const Base = v.object({ site: v.string(), siteRoleId: v.optional(v.nullable(v.string())) });

type Part = 'activity' | 'members' | 'audit';

/** The site, its client and Enterprise features, for someone allowed this part of the team. */
async function requireTeam(siteId: string, part: Part, need: 'view' | 'edit' = 'view') {
	const access = await requireSite(siteId);
	const rights = access.policy.enterprise;
	if (part === 'activity' && !rights.activity) {
		error(403, "Your role on this site doesn't include its Webflow activity.");
	}
	if (part === 'members') {
		if (rights.members === 'none') {
			error(403, "Your role on this site doesn't include who has access in Webflow.");
		}
		if (need === 'edit' && rights.members !== 'edit') {
			error(403, "Your role on this site can't change who has access in Webflow.");
		}
	}
	if (part === 'audit' && !isAdmin(access.user)) {
		error(403, 'Only owners and admins can see the workspace audit log.');
	}
	const client = await clientForSite(access.site);
	const features = await siteEnterprise(db(), access.site, async () => client).catch(
		() => access.site.enterpriseCache
	);
	if (!features?.enterprise) {
		error(404, "This site isn't on a Webflow Enterprise plan, so this isn't available.");
	}
	return { ...access, client, features, wf: access.site.webflowSiteId };
}

/** A Webflow failure as an error for the screen. */
function explain(e: unknown, what: string, scope: string): never {
	if (e instanceof WebflowApiError) {
		if (e.isAuthError) error(400, "Webflow rejected this site's token. Reconnect the site.");
		if (e.status === 403 && /scope/i.test(`${e.code} ${e.message}`)) {
			error(403, `This site's Webflow token can't ${what}. Reconnect it with ${scope}.`);
		}
		if (e.status === 429) error(429, 'Webflow is busy for this site. Try again in a moment.');
		error(e.status >= 500 ? 502 : 400, webflowSaid(e));
	}
	throw e;
}

const changed = (siteId: string, by: string) =>
	publish(`site:${siteId}`, [topics.team(siteId)], by);

// ------------------------------------------------------------------ overview

/** Which parts of the Webflow team this person may see on the site, and which Webflow allows. */
export const teamOverview = query(Id, async (siteId) => {
	const access = await requireSite(siteId);
	const rights = access.policy.enterprise;
	const admin = isAdmin(access.user);
	if (!rights.activity && rights.members === 'none' && !admin) {
		error(403, "Your role on this site doesn't include its Webflow team.");
	}
	const features = await siteEnterprise(db(), access.site, () => clientForSite(access.site)).catch(
		() => access.site.enterpriseCache
	);
	const missing = features?.missingScopes ?? [];
	return {
		enterprise: !!features?.enterprise,
		activity: rights.activity
			? { available: !!features?.activity, missingScope: missing.includes('site_activity:read') }
			: null,
		members:
			rights.members !== 'none'
				? {
						access: rights.members,
						available: !!features?.members,
						missingScope: missing.includes('site_access:read'),
						// Whom to choose from when giving access: the workspace's members.
						workspace: rights.members === 'edit' && !!features?.workspaceMembers
					}
				: null,
		audit: admin ? { available: !!features?.auditLog } : null,
		admin
	};
});

// ------------------------------------------------------------------ activity

export const siteActivity = query(
	v.object({
		siteId: Id,
		offset: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(100_000))
	}),
	async ({ siteId, offset }) => {
		const { client, wf } = await requireTeam(siteId, 'activity');
		try {
			return { ...(await listActivity(client, wf, offset)), offset };
		} catch (e) {
			explain(e, 'read the site’s activity log', 'site_activity:read');
		}
	}
);

// ------------------------------------------------------------------ members

export const webflowMembers = query(Id, async (siteId) => {
	const { client, wf } = await requireTeam(siteId, 'members');
	try {
		const members = await listSiteMembers(client, wf);
		return members.sort((a, b) => memberName(a).localeCompare(memberName(b)));
	} catch (e) {
		explain(e, 'read who has access to the site', 'site_access:read');
	}
});

/** The workspace's members, to choose whom to give access to the site. */
export const workspaceMembers = query(Id, async (siteId) => {
	const { client, site, features } = await requireTeam(siteId, 'members', 'edit');
	if (!features.workspaceMembers || !site.workspaceId) return [];
	try {
		return (await listWorkspaceMembers(client, site.workspaceId)).map((m) => ({
			id: m.id,
			email: m.email,
			name: memberName(m),
			workspaceRole: m.roles.workspace
		}));
	} catch {
		return [];
	}
});

export const grantWebflowAccess = command(
	v.object({
		siteId: Id,
		email: Email,
		...Role.entries
	}),
	async ({ siteId, email, siteRole, siteRoleId }) => {
		const { client, wf, user } = await requireTeam(siteId, 'members', 'edit');
		if (siteRole === 'custom' && !siteRoleId) error(400, 'Choose which custom role to give.');
		try {
			const member = await grantSiteAccess(client, wf, { email, siteRole, siteRoleId });
			await audit(db(), {
				actorUserId: user.id,
				action: 'webflow_member.grant',
				siteId,
				target: member.id,
				data: { email, siteRole, siteRoleId: siteRoleId ?? null }
			});
			await changed(siteId, user.id);
			void webflowMembers(siteId).refresh();
			return { member, exists: null };
		} catch (e) {
			if (e instanceof WebflowApiError && e.status === 409) {
				// Already has access: show their role so they can change it instead.
				const current = await siteMemberByEmail(client, wf, email).catch(() => null);
				if (current) return { member: null, exists: current };
			}
			if (e instanceof WebflowApiError && e.status === 404) {
				error(
					400,
					`${email} isn't in this site's Webflow workspace. Invite them to the workspace in Webflow first.`
				);
			}
			explain(e, 'give people access to the site', 'site_access:write');
		}
	}
);

export const changeWebflowRole = command(
	v.object({
		siteId: Id,
		memberId: WebflowId,
		email: v.nullable(v.string()),
		...Role.entries,
		base: Base,
		force: v.optional(v.boolean())
	}),
	async ({ siteId, memberId, email, siteRole, siteRoleId, base, force }) => {
		const { client, wf, user } = await requireTeam(siteId, 'members', 'edit');
		if (siteRole === 'custom' && !siteRoleId) error(400, 'Choose which custom role to give.');
		try {
			const now = await siteMember(client, wf, { id: memberId, email });
			if (!now) {
				void webflowMembers(siteId).refresh();
				return { gone: true as const };
			}
			if (!force && !sameRole(now.roles, base)) return { conflict: now };
			const saved = await setSiteRole(client, wf, memberId, { siteRole, siteRoleId });
			await audit(db(), {
				actorUserId: user.id,
				action: 'webflow_member.role',
				siteId,
				target: memberId,
				data: {
					email: now.email,
					from: siteRoleLabel(now.roles.site),
					to: siteRoleLabel(siteRole),
					siteRoleId: siteRoleId ?? null
				}
			});
			await changed(siteId, user.id);
			void webflowMembers(siteId).refresh();
			return { saved };
		} catch (e) {
			explain(e, 'change people’s roles on the site', 'site_access:write');
		}
	}
);

export const removeWebflowAccess = command(
	v.object({
		siteId: Id,
		memberId: WebflowId,
		email: v.nullable(v.string()),
		base: Base,
		force: v.optional(v.boolean())
	}),
	async ({ siteId, memberId, email, base, force }) => {
		const { client, wf, user } = await requireTeam(siteId, 'members', 'edit');
		try {
			const now = await siteMember(client, wf, { id: memberId, email });
			if (!now) {
				void webflowMembers(siteId).refresh();
				return { gone: true as const };
			}
			if (!force && !sameRole(now.roles, base)) return { conflict: now };
			await removeSiteAccess(client, wf, memberId);
			await audit(db(), {
				actorUserId: user.id,
				action: 'webflow_member.remove',
				siteId,
				target: memberId,
				data: { email: now.email, role: siteRoleLabel(now.roles.site) }
			});
			await changed(siteId, user.id);
			void webflowMembers(siteId).refresh();
			return { removed: true as const };
		} catch (e) {
			explain(e, 'remove people’s access to the site', 'site_access:write');
		}
	}
);

// ------------------------------------------------------------------ workspace audit log

export const workspaceAudit = query(
	v.object({
		siteId: Id,
		offset: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(100_000)),
		eventType: v.nullable(v.picklist(AUDIT_TYPES.map((t) => t.id))),
		days: v.picklist([7, 30, 90, 365])
	}),
	async ({ siteId, offset, eventType, days }) => {
		const { client, site, features } = await requireTeam(siteId, 'audit');
		if (!features.auditLog || !site.workspaceId) {
			error(
				404,
				"This site's Webflow token can't read the workspace audit log. It needs a workspace token with workspace_activity:read."
			);
		}
		const from = new Date(Date.now() - days * 86_400_000).toISOString();
		try {
			return {
				...(await listAudit(client, site.workspaceId, { offset, eventType, from })),
				offset
			};
		} catch (e) {
			explain(e, 'read the workspace audit log', 'workspace_activity:read');
		}
	}
);
