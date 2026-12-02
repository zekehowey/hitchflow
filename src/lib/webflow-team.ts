// The Webflow team of an Enterprise site, shared by server and browser: the site's activity log
// (what changed in Webflow and who changed it), the site's members and their Webflow roles, and
// the workspace's audit log (sign-ins, invitations, role and access changes).

// --- Site activity log -------------------------------------------------------------------------

export type ActivitySource = 'WEBFLOW_AI' | 'WEBFLOW_MCP' | 'DESIGNER' | 'SYSTEM';
export type ActorType = 'user' | 'agent' | 'workflow' | 'rule';

export interface ActivityEvent {
	id: string;
	createdOn: string;
	event: string;
	resourceOperation: string | null;
	user: { id?: string; displayName?: string } | null;
	resourceId: string | null;
	resourceName: string | null;
	newValue: string | null;
	previousValue: string | null;
	source: ActivitySource | null;
	actorType: ActorType | null;
}

/** Most events Webflow returns at once. */
export const ACTIVITY_PAGE = 100;

/** Kinds of event, to filter the log by. */
export const ACTIVITY_GROUPS: { id: string; label: string; events: string[] }[] = [
	{ id: 'publishing', label: 'Publishing', events: ['site_published', 'site_unpublished'] },
	{
		id: 'pages',
		label: 'Pages',
		events: [
			'page_dom_modified',
			'page_settings_modified',
			'page_renamed',
			'page_created',
			'page_deleted',
			'page_duplicated',
			'ix2_modified_on_page'
		]
	},
	{
		id: 'design',
		label: 'Styles and components',
		events: [
			'styles_modified',
			'symbols_modified',
			'variable_modified',
			'variables_modified',
			'ix2_modified_on_component',
			'ix2_modified_on_class'
		]
	},
	{ id: 'cms', label: 'CMS', events: ['cms_item', 'cms_collection'] },
	{
		id: 'code',
		label: 'Custom code',
		events: [
			'site_custom_code_modified',
			'page_custom_code_modified',
			'page_settings_custom_code_modified'
		]
	},
	{
		id: 'languages',
		label: 'Languages',
		events: [
			'secondary_locale_page_content_modified',
			'locale_added',
			'locale_removed',
			'locale_enabled',
			'locale_disabled',
			'locale_display_name_updated',
			'locale_subdirectory_updated',
			'locale_tag_updated'
		]
	},
	{
		id: 'branches',
		label: 'Branches',
		events: [
			'branch_created',
			'branch_merged',
			'branch_deleted',
			'branch_review_created',
			'branch_review_approved',
			'branch_review_canceled'
		]
	},
	{
		id: 'libraries',
		label: 'Libraries',
		events: [
			'library_shared',
			'library_unshared',
			'library_installed',
			'library_uninstalled',
			'library_update_shared',
			'library_update_accepted'
		]
	},
	{ id: 'backups', label: 'Backups', events: ['backup_created', 'backup_restored'] }
];

const EVENT_LABELS: Record<string, string> = {
	site_published: 'Published the site',
	site_unpublished: 'Unpublished the site',
	styles_modified: 'Changed styles',
	ix2_modified_on_page: 'Changed interactions on a page',
	page_dom_modified: 'Changed a page',
	backup_created: 'Made a backup',
	backup_restored: 'Restored a backup',
	page_custom_code_modified: 'Changed a page’s custom code',
	page_settings_custom_code_modified: 'Changed a page’s custom code',
	symbols_modified: 'Changed components',
	variable_modified: 'Changed a variable',
	variables_modified: 'Changed variables',
	page_settings_modified: 'Changed a page’s settings',
	ix2_modified_on_component: 'Changed interactions on a component',
	ix2_modified_on_class: 'Changed interactions on a class',
	site_custom_code_modified: 'Changed the site’s custom code',
	page_duplicated: 'Duplicated a page',
	secondary_locale_page_content_modified: 'Changed a translated page',
	page_renamed: 'Renamed a page',
	page_created: 'Created a page',
	page_deleted: 'Deleted a page',
	locale_added: 'Added a language',
	locale_removed: 'Removed a language',
	locale_enabled: 'Turned a language on',
	locale_disabled: 'Turned a language off',
	locale_display_name_updated: 'Renamed a language',
	locale_subdirectory_updated: 'Changed a language’s subdirectory',
	locale_tag_updated: 'Changed a language’s tag',
	branch_created: 'Created a branch',
	branch_merged: 'Merged a branch',
	branch_deleted: 'Deleted a branch',
	branch_review_created: 'Asked for a branch review',
	branch_review_approved: 'Approved a branch',
	branch_review_canceled: 'Canceled a branch review',
	library_shared: 'Shared a library',
	library_unshared: 'Stopped sharing a library',
	library_installed: 'Installed a library',
	library_uninstalled: 'Uninstalled a library',
	library_update_shared: 'Shared a library update',
	library_update_accepted: 'Accepted a library update'
};

const OPERATION_VERBS: Record<string, string> = {
	CREATED: 'Created',
	MODIFIED: 'Changed',
	PUBLISHED: 'Published',
	UNPUBLISHED: 'Unpublished',
	DELETED: 'Deleted',
	REORDERED: 'Reordered',
	GROUP_CREATED: 'Created a group in',
	GROUP_DELETED: 'Deleted a group in',
	GROUP_REORDERED: 'Reordered groups in'
};

/** What happened, as a short sentence without the person: "Published a CMS item". */
export function eventLabel(e: Pick<ActivityEvent, 'event' | 'resourceOperation'>): string {
	if (e.event === 'cms_item' || e.event === 'cms_collection') {
		const what = e.event === 'cms_item' ? 'a CMS item' : 'a CMS collection';
		const verb = OPERATION_VERBS[e.resourceOperation ?? ''] ?? 'Changed';
		return `${verb} ${what}`;
	}
	const known = EVENT_LABELS[e.event];
	if (known) return known;
	const words = e.event.replace(/_/g, ' ');
	return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Which group an event belongs to, for its filter and icon. */
export function eventGroup(event: string): string {
	return ACTIVITY_GROUPS.find((g) => g.events.includes(event))?.id ?? 'other';
}

/** Who did it: a person's name, or what acted when no person did. */
export function actorLabel(e: Pick<ActivityEvent, 'user' | 'source' | 'actorType'>): string {
	const name = e.user?.displayName?.trim();
	if (name) return name;
	if (e.actorType === 'agent') return 'An AI agent';
	if (e.actorType === 'workflow') return 'A workflow';
	if (e.actorType === 'rule') return 'A rule';
	if (e.source === 'WEBFLOW_AI') return 'Webflow AI';
	if (e.source === 'WEBFLOW_MCP') return 'An app';
	if (e.source === 'SYSTEM') return 'Webflow';
	return 'Someone';
}

/** How a person did it, when not by hand in the Designer: "with Webflow AI". */
export function viaLabel(e: Pick<ActivityEvent, 'user' | 'source' | 'actorType'>): string | null {
	if (!e.user?.displayName) return null;
	if (e.actorType === 'agent') return 'by an AI agent';
	if (e.actorType === 'workflow') return 'by a workflow';
	if (e.actorType === 'rule') return 'by a rule';
	if (e.source === 'WEBFLOW_AI') return 'with Webflow AI';
	if (e.source === 'WEBFLOW_MCP') return 'through an app or MCP server';
	return null;
}

// --- Site members ------------------------------------------------------------------------------

export type SiteRole =
	| 'site_manager'
	| 'designer'
	| 'branch_designer'
	| 'limited_designer'
	| 'marketer'
	| 'content_editor'
	| 'reviewer'
	| 'viewer'
	| 'custom';

/** The roles Webflow lets the API grant, most access first. */
export const GRANTABLE_ROLES = [
	'site_manager',
	'designer',
	'marketer',
	'content_editor',
	'reviewer',
	'custom'
] as const;
export type GrantableRole = (typeof GRANTABLE_ROLES)[number];

export const SITE_ROLE_INFO: Record<SiteRole, { label: string; description: string }> = {
	site_manager: {
		label: 'Site manager',
		description: 'Everything on the site, including its settings and who has access.'
	},
	designer: { label: 'Designer', description: 'Designs and builds the site, and publishes it.' },
	branch_designer: { label: 'Branch designer', description: 'Designs in branches.' },
	limited_designer: {
		label: 'Limited designer',
		description: 'Designs with limits set in Webflow.'
	},
	marketer: {
		label: 'Marketer',
		description: 'Builds pages from the site’s components and edits content.'
	},
	content_editor: { label: 'Content editor', description: 'Edits content and the CMS.' },
	reviewer: { label: 'Reviewer', description: 'Looks at the site and leaves comments.' },
	viewer: { label: 'Viewer', description: 'Looks at the site.' },
	custom: { label: 'Custom role', description: 'A role made in the workspace’s settings.' }
};

export const WORKSPACE_ROLE_LABELS: Record<string, string> = {
	owner: 'Workspace owner',
	admin: 'Workspace admin',
	member: 'Workspace member',
	guest: 'Guest',
	reviewer: 'Reviewer',
	client: 'Client'
};

export interface SiteMember {
	id: string;
	email: string | null;
	firstName: string | null;
	lastName: string | null;
	/** The site role: one of SiteRole, or one Webflow adds later. */
	roles: { workspace: string; site: string; siteRoleId?: string };
}

export interface WorkspaceMember {
	id: string;
	email: string | null;
	firstName: string | null;
	lastName: string | null;
	roles: { workspace: string; site?: string };
	addedOn: string | null;
}

export const memberName = (m: Pick<SiteMember, 'email' | 'firstName' | 'lastName'>): string =>
	[m.firstName, m.lastName].filter(Boolean).join(' ').trim() || m.email || 'Unnamed member';

export const siteRoleLabel = (role: string): string =>
	SITE_ROLE_INFO[role as SiteRole]?.label ?? role.replace(/_/g, ' ');

/** Whether two members hold the same site role (custom roles compare by id). */
export const sameRole = (
	a: { site: string; siteRoleId?: string | null },
	b: { site: string; siteRoleId?: string | null }
): boolean =>
	a.site === b.site && (a.site !== 'custom' || (a.siteRoleId ?? null) === (b.siteRoleId ?? null));

export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// --- Workspace audit log -----------------------------------------------------------------------

export const AUDIT_TYPES = [
	{ id: 'user_access', label: 'Sign-ins' },
	{ id: 'workspace_membership', label: 'Workspace members' },
	{ id: 'site_membership', label: 'Site access' },
	{ id: 'workspace_invitation', label: 'Invitations' },
	{ id: 'custom_role', label: 'Custom roles' },
	{ id: 'workspace_setting', label: 'Workspace settings' }
] as const;
export type AuditType = (typeof AUDIT_TYPES)[number]['id'];

export interface AuditEvent {
	/** Webflow's documentation leaves these out of the schema, so they may be missing. */
	timestamp?: string | null;
	actor?: { id?: string; email?: string } | null;
	eventType: string;
	eventSubType: string;
	payload: Record<string, unknown> | null;
}

export const AUDIT_PAGE = 100;

type Target = { id?: string; email?: string } | undefined;
const who = (t: Target) => t?.email || 'someone';
const role = (r: unknown) => (typeof r === 'string' && r ? r.replace(/_/g, ' ') : null);

/** What an audit event says happened, as a sentence without the person who did it. */
export function describeAudit(
	e: Pick<AuditEvent, 'eventType' | 'eventSubType' | 'payload'>
): string {
	const p = e.payload ?? {};
	const text = (x: unknown) => (typeof x === 'string' ? x : '');
	const target = p.targetUser as Target;
	const as = role(p.roleName);
	const was = role(p.previousRoleName);
	const site = (p.site as { slug?: string } | undefined)?.slug;
	const method = typeof p.method === 'string' ? p.method : null;
	switch (`${e.eventType}.${e.eventSubType}`) {
		case 'user_access.login':
			return `Signed in${method ? ` (${method === 'sso' ? 'SSO' : method})` : ''}${typeof p.location === 'string' && p.location ? ` from ${p.location}` : ''}`;
		case 'user_access.logout':
			return 'Signed out';
		case 'custom_role.role_created':
			return `Created the custom role “${text(p.roleName)}”`;
		case 'custom_role.role_updated':
			return text(p.previousRoleName) && p.previousRoleName !== p.roleName
				? `Renamed the custom role “${text(p.previousRoleName)}” to “${text(p.roleName)}”`
				: `Changed the custom role “${text(p.roleName)}”`;
		case 'custom_role.role_deleted':
			return `Deleted the custom role “${text(p.roleName)}”`;
		case 'workspace_membership.user_added':
			return `Added ${who(target)} to the workspace${as ? ` as ${as}` : ''}`;
		case 'workspace_membership.user_removed':
			return `Removed ${who(target)} from the workspace`;
		case 'workspace_membership.user_role_updated':
			return `Changed ${who(target)}’s workspace role${was ? ` from ${was}` : ''}${as ? ` to ${as}` : ''}`;
		case 'site_membership.user_added':
			return `Gave ${who(target)} access to ${site ?? 'a site'}${as ? ` as ${as}` : ''}`;
		case 'site_membership.user_removed':
			return `Removed ${who(target)}’s access to ${site ?? 'a site'}`;
		case 'site_membership.user_role_updated':
			return `Changed ${who(target)}’s role on ${site ?? 'a site'}${was ? ` from ${was}` : ''}${as ? ` to ${as}` : ''}`;
		case 'site_membership.user_granular_access_updated': {
			const g = p.granularAccess as { name?: string; restricted?: boolean } | undefined;
			return `${g?.restricted ? 'Limited' : 'Changed'} ${who(target)}’s access${g?.name ? ` to ${g.name}` : ''} on ${site ?? 'a site'}`;
		}
		case 'workspace_invitation.invite_sent': {
			const many = (p.targetUsers as Target[] | undefined)?.length ?? 0;
			return many > 1
				? `Invited ${many} people to the workspace`
				: `Invited ${who(target)} to the workspace${as ? ` as ${as}` : ''}`;
		}
		case 'workspace_invitation.invite_accepted':
			return `${target?.email ?? 'Someone'} accepted an invitation`;
		case 'workspace_invitation.invite_role_updated':
			return `Changed the role in ${who(target)}’s invitation${as ? ` to ${as}` : ''}`;
		case 'workspace_invitation.invite_canceled':
			return `Canceled ${who(target)}’s invitation`;
		case 'workspace_invitation.invite_declined':
			return `${target?.email ?? 'Someone'} declined an invitation`;
		case 'workspace_invitation.access_request_accepted':
			return `Accepted ${who(target)}’s request for access`;
		case 'workspace_invitation.access_request_declined':
			return `Declined ${who(target)}’s request for access`;
		case 'workspace_setting.setting_updated':
			return p.setting === 'ai_toggle'
				? `${p.value === 'false' || p.value === 'off' ? 'Turned off' : 'Turned on'} Webflow AI`
				: `Changed the setting ${text(p.setting)}`;
		default:
			return `${e.eventType.replace(/_/g, ' ')}: ${e.eventSubType.replace(/_/g, ' ')}`;
	}
}
