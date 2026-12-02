// The Webflow team of Enterprise sites in the mock: each site's activity log, its members and
// their site roles (granted, changed and removed through the API), and the workspace's members and
// audit log. Sites without `enterprise` answer 403, as Webflow does outside Enterprise workspaces.

type Json = (status: number, body: unknown, headers?: Record<string, string>) => Response;
type Fail = (
	status: number,
	code: string,
	message: string,
	headers?: Record<string, string>
) => Response;

interface Person {
	id: string;
	email: string;
	firstName: string;
	lastName: string;
	workspace: 'owner' | 'admin' | 'member' | 'guest' | 'reviewer' | 'client';
	addedOn: string;
}

interface Access {
	site: string;
	siteRoleId?: string;
}

interface Activity {
	id: string;
	createdOn: string;
	lastUpdated: string;
	event: string;
	resourceOperation: string | null;
	user: { id: string; displayName: string } | null;
	resourceId: string | null;
	resourceName: string | null;
	newValue: string | null;
	previousValue: string | null;
	payload: null;
	source: string | null;
	actorType: string | null;
}

const GRANTABLE = ['site_manager', 'designer', 'marketer', 'content_editor', 'reviewer', 'custom'];
/** Custom site roles made in the workspace's settings. */
export const CUSTOM_ROLES = ['64a0c0ffee0000000000c001', '64a0c0ffee0000000000c002'];

const PEOPLE: Omit<Person, 'id' | 'addedOn'>[] = [
	{ email: 'ada@acme.example', firstName: 'Ada', lastName: 'Park', workspace: 'owner' },
	{ email: 'ben@acme.example', firstName: 'Ben', lastName: 'Ortiz', workspace: 'admin' },
	{ email: 'chloe@acme.example', firstName: 'Chloe', lastName: 'Diaz', workspace: 'member' },
	{ email: 'dev@acme.example', firstName: 'Dev', lastName: 'Shah', workspace: 'member' },
	{ email: 'eli@acme.example', firstName: 'Eli', lastName: 'Brooks', workspace: 'member' },
	{ email: 'fran@acme.example', firstName: 'Fran', lastName: 'Lee', workspace: 'member' },
	{ email: 'gus@client.example', firstName: 'Gus', lastName: 'Kim', workspace: 'client' },
	{ email: 'hana@acme.example', firstName: 'Hana', lastName: 'Mori', workspace: 'reviewer' },
	{ email: 'ivy@acme.example', firstName: 'Ivy', lastName: 'Novak', workspace: 'guest' }
];

/** Who has which role on an Enterprise site at the start (by email); Fran and Ivy have none. */
const START: Record<string, Access> = {
	'ada@acme.example': { site: 'site_manager' },
	'ben@acme.example': { site: 'site_manager' },
	'chloe@acme.example': { site: 'designer' },
	'dev@acme.example': { site: 'marketer' },
	'eli@acme.example': { site: 'content_editor' },
	'gus@client.example': { site: 'custom', siteRoleId: CUSTOM_ROLES[0] },
	'hana@acme.example': { site: 'reviewer' }
};

const EVENTS: [string, string | null, string | null][] = [
	['page_dom_modified', 'MODIFIED', 'Home'],
	['styles_modified', 'MODIFIED', 'Button Primary'],
	['cms_item', 'MODIFIED', 'Spring launch notes'],
	['cms_item', 'CREATED', 'Team offsite recap'],
	['cms_item', 'PUBLISHED', 'Pricing update'],
	['site_published', 'PUBLISHED', null],
	['page_settings_modified', 'MODIFIED', 'Pricing'],
	['symbols_modified', 'MODIFIED', 'Navbar'],
	['variables_modified', 'MODIFIED', 'Brand colors'],
	['page_renamed', 'MODIFIED', 'Case studies'],
	['page_created', 'CREATED', 'Careers'],
	['secondary_locale_page_content_modified', 'MODIFIED', 'About (French)'],
	['site_custom_code_modified', 'MODIFIED', null],
	['backup_created', 'CREATED', null],
	['branch_created', 'CREATED', 'Homepage refresh'],
	['branch_review_created', 'CREATED', 'Homepage refresh'],
	['cms_collection', 'MODIFIED', 'Blog Posts'],
	['ix2_modified_on_page', 'MODIFIED', 'Home'],
	['library_update_accepted', 'MODIFIED', 'Acme Design System'],
	['page_deleted', 'DELETED', 'Old landing']
];
const SOURCES = ['DESIGNER', 'DESIGNER', 'DESIGNER', 'WEBFLOW_AI', 'WEBFLOW_MCP', 'SYSTEM'];

export function teamOps(
	json: Json,
	fail: Fail,
	sites: { id: string; workspaceId?: string; enterprise?: object | null }[]
) {
	const enterprise = new Map(sites.map((s) => [s.id, !!s.enterprise]));
	const workspaces = new Set(
		sites.filter((s) => s.enterprise && s.workspaceId).map((s) => s.workspaceId!)
	);
	const people = new Map<string, Person[]>();
	/** Access by site, then by person id. */
	const access = new Map<string, Map<string, Access>>();
	const activity = new Map<string, Activity[]>();
	const audit = new Map<string, Record<string, unknown>[]>();
	const t0 = Date.parse('2026-12-01T17:00:00.000Z');

	let n = 0;
	const oid = (prefix: string) => `${prefix}${String(++n).padStart(24 - prefix.length, '0')}`;
	for (const ws of workspaces) {
		people.set(
			ws,
			PEOPLE.map((p, i) => ({
				...p,
				id: oid('64a0aa'),
				addedOn: new Date(t0 - (400 - i * 30) * 86_400_000).toISOString()
			}))
		);
		const log: Record<string, unknown>[] = [];
		const ppl = people.get(ws)!;
		for (let i = 0; i < 60; i++) {
			const actor = ppl[i % 2];
			const target = ppl[2 + (i % 7)];
			const at = new Date(t0 - i * 9 * 3_600_000).toISOString();
			const kinds: [string, string, Record<string, unknown>][] = [
				['user_access', 'login', { method: i % 3 ? 'dashboard' : 'sso', location: 'Lisbon, PT' }],
				[
					'site_membership',
					'user_role_updated',
					{
						site: { id: sites[0]?.id, slug: 'acme-marketing' },
						targetUser: { id: target.id, email: target.email },
						method: 'dashboard',
						roleName: 'designer',
						previousRoleName: 'marketer'
					}
				],
				[
					'workspace_invitation',
					'invite_sent',
					{ targetUser: { email: `new${i}@acme.example` }, method: 'dashboard', roleName: 'member' }
				],
				[
					'custom_role',
					'role_updated',
					{ roleName: 'Client editor', previousRoleName: 'Client editor' }
				],
				[
					'workspace_setting',
					'setting_updated',
					{ setting: 'ai_toggle', value: 'true', previousValue: 'false', method: 'dashboard' }
				]
			];
			const [eventType, eventSubType, payload] = kinds[i % kinds.length];
			log.push({
				timestamp: at,
				eventType,
				eventSubType,
				actor: { id: actor.id, email: actor.email },
				workspace: { id: ws, slug: 'acme' },
				payload
			});
		}
		audit.set(ws, log);
	}
	for (const s of sites) {
		if (!s.enterprise || !s.workspaceId) continue;
		const ppl = people.get(s.workspaceId)!;
		access.set(
			s.id,
			new Map(ppl.flatMap((p) => (START[p.email] ? [[p.id, { ...START[p.email] }] as const] : [])))
		);
		const events: Activity[] = [];
		for (let i = 0; i < 230; i++) {
			const [event, op, name] = EVENTS[(i * 7) % EVENTS.length];
			const source = SOURCES[i % SOURCES.length];
			const by = source === 'SYSTEM' ? null : ppl[[2, 3, 4, 0, 1][i % 5]];
			const at = new Date(t0 - i * 3.1 * 3_600_000).toISOString();
			events.push({
				id: oid('64a0ac'),
				createdOn: at,
				lastUpdated: at,
				event,
				resourceOperation: op,
				user: by ? { id: by.id, displayName: `${by.firstName} ${by.lastName}` } : null,
				resourceId: name ? oid('64a0ad') : null,
				resourceName: name,
				previousValue: event === 'page_renamed' ? 'Customers' : null,
				newValue: event === 'page_renamed' ? 'Case studies' : null,
				payload: null,
				source: i > 220 ? null : source,
				actorType: i > 220 ? null : source === 'WEBFLOW_MCP' && i % 4 === 0 ? 'agent' : 'user'
			});
		}
		activity.set(s.id, events);
	}

	const notEnterprise = (headers: Record<string, string>) =>
		fail(403, 'forbidden', 'This endpoint requires an Enterprise workspace.', headers);
	const limitOf = (url: URL, max = 100, fallback = 100) =>
		Math.min(max, Math.max(1, Number(url.searchParams.get('limit') ?? fallback) || fallback));
	const memberJson = (p: Person, a: Access) => ({
		id: p.id,
		email: p.email,
		firstName: p.firstName,
		lastName: p.lastName,
		roles: {
			workspace: p.workspace,
			site: a.site,
			...(a.siteRoleId ? { siteRoleId: a.siteRoleId } : {})
		}
	});
	const workspaceOf = (siteId: string) => sites.find((s) => s.id === siteId)?.workspaceId ?? '';

	async function body<T>(request: Request): Promise<T | null> {
		try {
			return (await request.json()) as T;
		} catch {
			return null;
		}
	}

	function role(
		b: { siteRole?: unknown; siteRoleId?: unknown } | null,
		headers: Record<string, string>
	): Access | Response {
		if (typeof b?.siteRole !== 'string' || !GRANTABLE.includes(b.siteRole)) {
			return fail(
				400,
				'validation_error',
				'siteRole must be one of ' + GRANTABLE.join(', '),
				headers
			);
		}
		if (b.siteRole === 'custom') {
			if (typeof b.siteRoleId !== 'string' || !CUSTOM_ROLES.includes(b.siteRoleId)) {
				return fail(
					400,
					'validation_error',
					'siteRoleId must name a custom Site Role in this workspace',
					headers
				);
			}
			return { site: 'custom', siteRoleId: b.siteRoleId };
		}
		if (b.siteRoleId !== undefined) {
			return fail(
				400,
				'validation_error',
				'siteRoleId is only allowed with the custom siteRole',
				headers
			);
		}
		return { site: b.siteRole };
	}

	async function handle(
		request: Request,
		url: URL,
		template: string,
		params: Record<string, string>,
		headers: Record<string, string>
	): Promise<Response | null> {
		const m = request.method;
		// Workspace endpoints.
		if (template === '/workspaces/{workspace_id}/members' && m === 'GET') {
			const ws = params.workspace_id;
			if (!workspaces.has(ws)) return notEnterprise(headers);
			const email = url.searchParams.get('email')?.toLowerCase();
			const list = (people.get(ws) ?? []).filter((p) => !email || p.email === email);
			const limit = limitOf(url);
			const offset = Number(url.searchParams.get('cursor') ?? 0) || 0;
			const page = list.slice(offset, offset + limit);
			return json(
				200,
				{
					members: page.map((p) => ({
						id: p.id,
						email: p.email,
						firstName: p.firstName,
						lastName: p.lastName,
						roles: { workspace: p.workspace },
						addedOn: p.addedOn
					})),
					invites: [],
					pagination: {
						limit,
						nextCursor: offset + limit < list.length ? String(offset + limit) : null
					}
				},
				headers
			);
		}
		if (template === '/workspaces/{workspace_id_or_slug}/audit_logs' && m === 'GET') {
			const ws = params.workspace_id_or_slug === 'acme' ? 'ws1' : params.workspace_id_or_slug;
			if (!workspaces.has(ws)) return notEnterprise(headers);
			const type = url.searchParams.get('eventType');
			const from = url.searchParams.get('from');
			const to = url.searchParams.get('to');
			let list = (audit.get(ws) ?? []).filter(
				(e) =>
					(!type || e.eventType === type) &&
					(!from || String(e.timestamp) >= from) &&
					(!to || String(e.timestamp) <= to)
			);
			if (url.searchParams.get('sortOrder') === 'asc') list = [...list].reverse();
			const limit = limitOf(url);
			const offset = Number(url.searchParams.get('offset') ?? 0) || 0;
			return json(
				200,
				{
					items: list.slice(offset, offset + limit),
					pagination: { limit, offset, total: list.length }
				},
				headers
			);
		}

		// Site endpoints.
		const siteId = params.site_id;
		if (!siteId) return null;
		const isActivity = template === '/sites/{site_id}/activity_logs';
		const isMembers = template.startsWith('/sites/{site_id}/members');
		if (!isActivity && !isMembers) return null;
		if (!enterprise.get(siteId)) return notEnterprise(headers);

		if (isActivity && m === 'GET') {
			const list = activity.get(siteId) ?? [];
			const limit = limitOf(url, 100, 25);
			const offset = Number(url.searchParams.get('offset') ?? 0) || 0;
			return json(
				200,
				{
					items: list.slice(offset, offset + limit),
					pagination: { limit, offset, total: list.length }
				},
				headers
			);
		}

		const grants = access.get(siteId)!;
		const ppl = people.get(workspaceOf(siteId)) ?? [];
		if (template === '/sites/{site_id}/members' && m === 'GET') {
			const email = url.searchParams.get('email')?.toLowerCase();
			const list = ppl.filter((p) => grants.has(p.id) && (!email || p.email === email));
			const limit = limitOf(url);
			const offset = Number(url.searchParams.get('cursor') ?? 0) || 0;
			return json(
				200,
				{
					members: list.slice(offset, offset + limit).map((p) => memberJson(p, grants.get(p.id)!)),
					pagination: {
						limit,
						nextCursor: offset + limit < list.length ? String(offset + limit) : null
					}
				},
				headers
			);
		}
		if (template === '/sites/{site_id}/members' && m === 'POST') {
			const b = await body<{
				email?: unknown;
				memberId?: unknown;
				siteRole?: unknown;
				siteRoleId?: unknown;
			}>(request);
			if (!b || (b.email === undefined) === (b.memberId === undefined)) {
				return fail(400, 'validation_error', 'Provide either email or memberId, not both', headers);
			}
			const r = role(b, headers);
			if (r instanceof Response) return r;
			const p = ppl.find((x) =>
				b.email !== undefined
					? x.email === (typeof b.email === 'string' ? b.email.toLowerCase() : '')
					: x.id === b.memberId
			);
			if (!p) return fail(404, 'resource_not_found', 'Member not found in this workspace', headers);
			if (grants.has(p.id)) {
				return fail(
					409,
					'member_already_has_access',
					'This member already has access to this site',
					headers
				);
			}
			grants.set(p.id, r);
			return json(201, memberJson(p, r), headers);
		}
		if (template === '/sites/{site_id}/members/{member_id}') {
			const p = ppl.find((x) => x.id === params.member_id);
			if (!p) return fail(404, 'resource_not_found', 'Member not found in this workspace', headers);
			if (m === 'PATCH') {
				const r = role(await body(request), headers);
				if (r instanceof Response) return r;
				if (!grants.has(p.id)) {
					return fail(
						409,
						'conflict',
						'This member has no access to this site. Grant it first.',
						headers
					);
				}
				if (p.workspace === 'owner') {
					return fail(409, 'conflict', "The workspace owner's site role can't be changed", headers);
				}
				grants.set(p.id, r);
				return json(200, memberJson(p, r), headers);
			}
			if (m === 'DELETE') {
				if (p.workspace === 'owner' && grants.has(p.id)) {
					return fail(409, 'conflict', "The workspace owner can't lose access to a site", headers);
				}
				grants.delete(p.id);
				return new Response(null, { status: 204, headers });
			}
		}
		return null;
	}

	return {
		handle,
		/** Test helpers. */
		members: (siteId: string) =>
			[...(access.get(siteId)?.entries() ?? [])].map(([id, a]) => ({
				...(people.get(workspaceOf(siteId)) ?? []).find((p) => p.id === id)!,
				...a
			})),
		setRole: (siteId: string, email: string, a: Access | null) => {
			const p = (people.get(workspaceOf(siteId)) ?? []).find((x) => x.email === email);
			if (!p) return;
			if (a) access.get(siteId)?.set(p.id, a);
			else access.get(siteId)?.delete(p.id);
		}
	};
}
