// The Webflow team of an Enterprise site, read from and written to Webflow: the site's activity
// log, its members (granting, changing and removing their Webflow role) and the workspace's
// members and audit log. Worker-safe.
import type { WebflowClient } from '../webflow/client';
import {
	ACTIVITY_PAGE,
	AUDIT_PAGE,
	type ActivityEvent,
	type AuditEvent,
	type AuditType,
	type GrantableRole,
	type SiteMember,
	type WorkspaceMember
} from '../../webflow-team';

const site = (id: string) => `/sites/${encodeURIComponent(id)}`;
const workspace = (id: string) => `/workspaces/${encodeURIComponent(id)}`;
const str = (x: unknown): string | null => (typeof x === 'string' && x ? x : null);

// --- Activity ----------------------------------------------------------------------------------

function toEvent(raw: Record<string, unknown>): ActivityEvent | null {
	const id = str(raw.id);
	const createdOn = str(raw.createdOn) ?? str(raw.lastUpdated);
	const event = str(raw.event);
	if (!id || !createdOn || !event) return null;
	const user =
		raw.user && typeof raw.user === 'object' ? (raw.user as ActivityEvent['user']) : null;
	return {
		id,
		createdOn,
		event,
		resourceOperation: str(raw.resourceOperation),
		user,
		resourceId: str(raw.resourceId),
		resourceName: str(raw.resourceName),
		newValue: str(raw.newValue),
		previousValue: str(raw.previousValue),
		source: str(raw.source) as ActivityEvent['source'],
		actorType: str(raw.actorType) as ActivityEvent['actorType']
	};
}

/** One page of the site's activity log, newest first. */
export async function listActivity(
	client: WebflowClient,
	webflowSiteId: string,
	offset = 0
): Promise<{ events: ActivityEvent[]; total: number | null }> {
	const res = await client.request<{
		items?: Record<string, unknown>[];
		pagination?: { total?: number };
	}>('GET', `${site(webflowSiteId)}/activity_logs`, {
		query: { limit: ACTIVITY_PAGE, offset }
	});
	const events = (res.items ?? []).flatMap((r) => toEvent(r) ?? []);
	events.sort((a, b) => b.createdOn.localeCompare(a.createdOn));
	return { events, total: res.pagination?.total ?? null };
}

// --- Site members ------------------------------------------------------------------------------

function toMember(raw: Record<string, unknown>): SiteMember | null {
	const id = str(raw.id);
	const roles = raw.roles as { workspace?: unknown; site?: unknown; siteRoleId?: unknown } | null;
	if (!id || !roles) return null;
	return {
		id,
		email: str(raw.email),
		firstName: str(raw.firstName),
		lastName: str(raw.lastName),
		roles: {
			workspace: str(roles.workspace) ?? 'member',
			site: str(roles.site) ?? 'viewer',
			...(str(roles.siteRoleId) ? { siteRoleId: str(roles.siteRoleId)! } : {})
		}
	};
}

type MemberPage = {
	members?: Record<string, unknown>[];
	pagination?: { nextCursor?: string | null };
};

/** Everyone with access to the site in Webflow. */
export async function listSiteMembers(client: WebflowClient, webflowSiteId: string) {
	const out: SiteMember[] = [];
	let cursor: string | null = null;
	for (let page = 0; page < 20; page++) {
		const res: MemberPage = await client.request<MemberPage>(
			'GET',
			`${site(webflowSiteId)}/members`,
			{ query: { limit: 100, ...(cursor ? { cursor } : {}) } }
		);
		for (const raw of res.members ?? []) {
			const m = toMember(raw);
			if (m && !out.some((o) => o.id === m.id)) out.push(m);
		}
		cursor = res.pagination?.nextCursor ?? null;
		if (!cursor) break;
	}
	return out;
}

/** Site members with this email address (one, or none when they have no access). */
async function membersByEmail(client: WebflowClient, webflowSiteId: string, email: string) {
	const res = await client.request<MemberPage>('GET', `${site(webflowSiteId)}/members`, {
		query: { email, limit: 10 }
	});
	return (res.members ?? []).flatMap((r) => toMember(r) ?? []);
}

/** The site member with this email address, or null when they have no access. */
export async function siteMemberByEmail(
	client: WebflowClient,
	webflowSiteId: string,
	email: string
): Promise<SiteMember | null> {
	const lower = email.toLowerCase();
	return (
		(await membersByEmail(client, webflowSiteId, email)).find(
			(m) => m.email?.toLowerCase() === lower
		) ?? null
	);
}

/** The site member with this id as Webflow has it now, or null when they have no access. */
export async function siteMember(
	client: WebflowClient,
	webflowSiteId: string,
	member: { id: string; email: string | null }
): Promise<SiteMember | null> {
	const found = member.email
		? await membersByEmail(client, webflowSiteId, member.email)
		: await listSiteMembers(client, webflowSiteId);
	return found.find((m) => m.id === member.id) ?? null;
}

type RoleChoice = { siteRole: GrantableRole; siteRoleId?: string | null };
const roleBody = (r: RoleChoice) => ({
	siteRole: r.siteRole,
	...(r.siteRole === 'custom' && r.siteRoleId ? { siteRoleId: r.siteRoleId } : {})
});

/** Gives a workspace member access to the site. */
export async function grantSiteAccess(
	client: WebflowClient,
	webflowSiteId: string,
	who: { email?: string; memberId?: string } & RoleChoice
): Promise<SiteMember> {
	const raw = await client.request<Record<string, unknown>>(
		'POST',
		`${site(webflowSiteId)}/members`,
		{
			body: {
				...(who.memberId ? { memberId: who.memberId } : { email: who.email }),
				...roleBody(who)
			}
		}
	);
	const m = toMember(raw);
	if (!m) throw new Error('Webflow answered without the member.');
	return m;
}

export async function setSiteRole(
	client: WebflowClient,
	webflowSiteId: string,
	memberId: string,
	role: RoleChoice
): Promise<SiteMember> {
	const raw = await client.request<Record<string, unknown>>(
		'PATCH',
		`${site(webflowSiteId)}/members/${encodeURIComponent(memberId)}`,
		{ body: roleBody(role) }
	);
	const m = toMember(raw);
	if (!m) throw new Error('Webflow answered without the member.');
	return m;
}

export async function removeSiteAccess(
	client: WebflowClient,
	webflowSiteId: string,
	memberId: string
): Promise<void> {
	await client.request('DELETE', `${site(webflowSiteId)}/members/${encodeURIComponent(memberId)}`);
}

// --- Workspace ---------------------------------------------------------------------------------

/** The workspace's members, to choose whom to give access to a site. */
export async function listWorkspaceMembers(client: WebflowClient, workspaceId: string) {
	const out: WorkspaceMember[] = [];
	let cursor: string | null = null;
	for (let page = 0; page < 10; page++) {
		const res: MemberPage = await client.request<MemberPage>(
			'GET',
			`${workspace(workspaceId)}/members`,
			{ query: { limit: 100, ...(cursor ? { cursor } : {}) } }
		);
		for (const raw of res.members ?? []) {
			const id = str(raw.id);
			const roles = raw.roles as { workspace?: unknown; site?: unknown } | null;
			if (!id || out.some((o) => o.id === id)) continue;
			out.push({
				id,
				email: str(raw.email),
				firstName: str(raw.firstName),
				lastName: str(raw.lastName),
				roles: {
					workspace: str(roles?.workspace) ?? 'member',
					...(str(roles?.site) ? { site: str(roles?.site)! } : {})
				},
				addedOn: str(raw.addedOn)
			});
		}
		cursor = res.pagination?.nextCursor ?? null;
		if (!cursor) break;
	}
	return out;
}

/** One page of the workspace's audit log. */
export async function listAudit(
	client: WebflowClient,
	workspaceId: string,
	options: {
		offset?: number;
		eventType?: AuditType | null;
		from?: string | null;
		to?: string | null;
	}
): Promise<{ events: AuditEvent[]; total: number | null }> {
	const res = await client.request<{
		items?: Record<string, unknown>[];
		pagination?: { total?: number };
	}>('GET', `${workspace(workspaceId)}/audit_logs`, {
		query: {
			limit: AUDIT_PAGE,
			offset: options.offset ?? 0,
			sortOrder: 'desc',
			...(options.eventType ? { eventType: options.eventType } : {}),
			...(options.from ? { from: options.from } : {}),
			...(options.to ? { to: options.to } : {})
		}
	});
	const events = (res.items ?? []).flatMap((raw): AuditEvent[] => {
		const eventType = str(raw.eventType);
		const eventSubType = str(raw.eventSubType);
		if (!eventType || !eventSubType) return [];
		const actor =
			raw.actor && typeof raw.actor === 'object' ? (raw.actor as AuditEvent['actor']) : null;
		return [
			{
				timestamp: str(raw.timestamp) ?? str(raw.createdOn),
				actor,
				eventType,
				eventSubType,
				payload:
					raw.payload && typeof raw.payload === 'object'
						? (raw.payload as Record<string, unknown>)
						: null
			}
		];
	});
	return { events, total: res.pagination?.total ?? null };
}
