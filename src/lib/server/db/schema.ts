import { sql } from 'drizzle-orm';
import type { CmsField } from '../../cms/types';
import type { SiteLocale } from '../../locales';
import type { SiteShop } from '../../ecommerce';
import type { SiteAnalytics } from '../../analytics';
import type { SiteEnterprise } from '../../enterprise';
import type { Policy, Preset } from '../../permissions/policy';
import {
	type AnySQLiteColumn,
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	uniqueIndex
} from 'drizzle-orm/sqlite-core';

const timestamps = {
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.notNull()
		.default(sql`(unixepoch('subsec') * 1000)`),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
		.notNull()
		.default(sql`(unixepoch('subsec') * 1000)`)
};

/** Deployment-wide key/value settings, e.g. `branding`. Values are JSON. */
export const settings = sqliteTable('settings', {
	key: text('key').primaryKey(),
	value: text('value', { mode: 'json' }).notNull(),
	updatedAt: timestamps.updatedAt,
	updatedBy: text('updated_by')
});

/**
 * People who can sign in. `role` is deployment-wide: owners and admins manage everything;
 * members only see the sites they are added to (see `siteMembers`).
 */
export const users = sqliteTable(
	'users',
	{
		id: text('id').primaryKey(),
		email: text('email').notNull(),
		name: text('name').notNull(),
		role: text('role', { enum: ['owner', 'admin', 'member'] })
			.notNull()
			.default('member'),
		disabledAt: integer('disabled_at', { mode: 'timestamp_ms' }),
		...timestamps
	},
	(t) => [uniqueIndex('users_email_unique').on(sql`lower(${t.email})`)]
);

export const passwordCredentials = sqliteTable('password_credentials', {
	userId: text('user_id')
		.primaryKey()
		.references(() => users.id, { onDelete: 'cascade' }),
	/** `pbkdf2-sha256$<iterations>$<salt b64url>$<hash b64url>` */
	hash: text('hash').notNull(),
	updatedAt: timestamps.updatedAt
});

/** Session ids are SHA-256 hashes of the cookie token, so a database leak cannot be replayed. */
export const sessions = sqliteTable(
	'sessions',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		createdAt: timestamps.createdAt,
		lastSeenAt: integer('last_seen_at', { mode: 'timestamp_ms' }).notNull(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		ip: text('ip'),
		userAgent: text('user_agent'),
		/** An admin previewing the app as this user ("view as"); read-only while set. */
		viewAsUserId: text('view_as_user_id')
	},
	(t) => [index('sessions_user_idx').on(t.userId)]
);

/** A connected Webflow site. The API token is encrypted with a key derived from APP_SECRET. */
export const sites = sqliteTable(
	'sites',
	{
		id: text('id').primaryKey(),
		webflowSiteId: text('webflow_site_id').notNull(),
		workspaceId: text('workspace_id'),
		name: text('name').notNull(),
		shortName: text('short_name'),
		previewUrl: text('preview_url'),
		region: text('region', { enum: ['us', 'eu'] })
			.notNull()
			.default('us'),
		tokenCiphertext: text('token_ciphertext').notNull(),
		/** SHA-256 of the token; names the token's rate-limit Durable Object. */
		tokenFingerprint: text('token_fingerprint').notNull(),
		scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull(),
		rateLimit: integer('rate_limit'),
		/** SHA-256 of the secret in this site's webhook URL. */
		hookTokenHash: text('hook_token_hash'),
		/** When Webflow last delivered a webhook for this site. */
		hookLastAt: integer('hook_last_at', { mode: 'timestamp_ms' }),
		/** The site's custom domains, cached (they rarely change). */
		domainsCache: text('domains_cache', { mode: 'json' }).$type<
			{ id: string; url: string; lastPublished: string | null }[]
		>(),
		domainsAt: integer('domains_at', { mode: 'timestamp_ms' }),
		/** The site's languages (Webflow Localization), cached: primary first. Null until read. */
		localesCache: text('locales_cache', { mode: 'json' }).$type<SiteLocale[]>(),
		localesAt: integer('locales_at', { mode: 'timestamp_ms' }),
		/** Whether the site has Webflow Ecommerce, and its currency, cached. Null until read. */
		shopCache: text('shop_cache', { mode: 'json' }).$type<SiteShop>(),
		shopAt: integer('shop_at', { mode: 'timestamp_ms' }),
		/** Which of Webflow's analytics products (Analyze, AEO, Optimize) the site has, cached. */
		analyticsCache: text('analytics_cache', { mode: 'json' }).$type<SiteAnalytics>(),
		analyticsAt: integer('analytics_at', { mode: 'timestamp_ms' }),
		/** Which Enterprise configuration (redirects, robots.txt, llms.txt, sitemap) it has, cached. */
		enterpriseCache: text('enterprise_cache', { mode: 'json' }).$type<SiteEnterprise>(),
		enterpriseAt: integer('enterprise_at', { mode: 'timestamp_ms' }),
		/** When the asset mirror was last refreshed from Webflow. */
		assetsSyncedAt: integer('assets_synced_at', { mode: 'timestamp_ms' }),
		/** When forms and their submissions were last copied from Webflow. */
		formsSyncedAt: integer('forms_synced_at', { mode: 'timestamp_ms' }),
		/** The Webflow app authorization that reaches this site (custom code), if any. */
		appGrantId: text('app_grant_id').references((): AnySQLiteColumn => webflowAppGrants.id, {
			onDelete: 'set null'
		}),
		createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
		...timestamps
	},
	(t) => [uniqueIndex('sites_webflow_site_unique').on(t.webflowSiteId)]
);

/**
 * The optional Webflow app (a Data Client app the deployment's owners register in Webflow), one
 * per region: Webflow's EU hosting needs an app of its own. Its client secret is encrypted with a
 * key derived from APP_SECRET. Only an app's token can manage a site's custom code.
 */
export const webflowApps = sqliteTable('webflow_apps', {
	region: text('region', { enum: ['us', 'eu'] }).primaryKey(),
	clientId: text('client_id').notNull(),
	secretCiphertext: text('secret_ciphertext').notNull(),
	updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
	...timestamps
});

/**
 * One authorization of the Webflow app: someone approved it in Webflow for some sites (or a
 * workspace). Its token is encrypted like site tokens; sites it reaches point at it.
 */
export const webflowAppGrants = sqliteTable('webflow_app_grants', {
	id: text('id').primaryKey(),
	region: text('region', { enum: ['us', 'eu'] }).notNull(),
	/** The app's client id when it was authorized: a new app makes older grants useless. */
	clientId: text('client_id').notNull(),
	tokenCiphertext: text('token_ciphertext').notNull(),
	/** SHA-256 of the token; names the token's rate-limit Durable Object. */
	tokenFingerprint: text('token_fingerprint').notNull(),
	scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull(),
	/** Webflow sites the authorization reaches, connected here or not. */
	webflowSiteIds: text('webflow_site_ids', { mode: 'json' }).$type<string[]>().notNull(),
	/** The app's name in Webflow. */
	appName: text('app_name'),
	/** The Webflow user who approved it (GET /token/authorized_by). */
	authorizedBy: text('authorized_by', { mode: 'json' }).$type<{
		id: string;
		email: string | null;
		name: string | null;
	} | null>(),
	createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
	...timestamps
});

/**
 * Inline scripts registered through Hitchflow, kept because Webflow doesn't give their source back.
 * A script version can't change once registered, so rows are never updated.
 */
export const customScripts = sqliteTable(
	'custom_scripts',
	{
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		scriptId: text('script_id').notNull(),
		version: text('version').notNull(),
		source: text('source').notNull(),
		createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
		createdAt: timestamps.createdAt
	},
	(t) => [primaryKey({ columns: [t.siteId, t.scriptId, t.version] })]
);

/** Custom roles for a site: a named permission policy, based on a preset. */
export const roles = sqliteTable(
	'roles',
	{
		id: text('id').primaryKey(),
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		description: text('description'),
		base: text('base', { enum: ['manager', 'editor', 'author', 'reviewer', 'viewer'] })
			.$type<Preset>()
			.notNull(),
		policy: text('policy', { mode: 'json' }).$type<Policy>().notNull(),
		createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
		...timestamps
	},
	(t) => [index('roles_site_idx').on(t.siteId)]
);

/** Groups of people (a client's team), given roles on sites together. */
export const groups = sqliteTable('groups', {
	id: text('id').primaryKey(),
	name: text('name').notNull(),
	...timestamps
});

export const groupMembers = sqliteTable(
	'group_members',
	{
		groupId: text('group_id')
			.notNull()
			.references(() => groups.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		createdAt: timestamps.createdAt
	},
	(t) => [
		primaryKey({ columns: [t.groupId, t.userId] }),
		index('group_members_user_idx').on(t.userId)
	]
);

/** A group's role on a site: everyone in the group gets it. */
export const siteGroups = sqliteTable(
	'site_groups',
	{
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		groupId: text('group_id')
			.notNull()
			.references(() => groups.id, { onDelete: 'cascade' }),
		role: text('role', { enum: ['manager', 'editor', 'author', 'reviewer', 'viewer'] }).notNull(),
		roleId: text('role_id').references(() => roles.id, { onDelete: 'set null' }),
		createdAt: timestamps.createdAt
	},
	(t) => [
		primaryKey({ columns: [t.siteId, t.groupId] }),
		index('site_groups_group_idx').on(t.groupId)
	]
);

/**
 * Who can use a site. Site managers can add and remove people on their own site; the full
 * grant-based permission engine (phase 1) attaches roles here.
 */
export const siteMembers = sqliteTable(
	'site_members',
	{
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		/** A preset role; with roleId set, the preset the custom role was based on. */
		role: text('role', { enum: ['manager', 'editor', 'author', 'reviewer', 'viewer'] }).notNull(),
		/** A custom role for this site, used instead of the preset when set. */
		roleId: text('role_id').references(() => roles.id, { onDelete: 'set null' }),
		createdAt: timestamps.createdAt
	},
	(t) => [
		primaryKey({ columns: [t.siteId, t.userId] }),
		index('site_members_user_idx').on(t.userId)
	]
);

export const auditLog = sqliteTable(
	'audit_log',
	{
		id: text('id').primaryKey(),
		at: timestamps.createdAt,
		actorUserId: text('actor_user_id'),
		action: text('action').notNull(),
		siteId: text('site_id'),
		target: text('target'),
		data: text('data', { mode: 'json' }),
		ip: text('ip')
	},
	(t) => [index('audit_log_at_idx').on(t.at), index('audit_log_site_idx').on(t.siteId, t.at)]
);

/**
 * A pending invitation. The link carries a random token; only its SHA-256 is stored. On
 * acceptance the invitee gets the deployment role and the listed site roles.
 */
export const invites = sqliteTable(
	'invites',
	{
		id: text('id').primaryKey(),
		tokenHash: text('token_hash').notNull(),
		email: text('email').notNull(),
		role: text('role', { enum: ['admin', 'member'] })
			.notNull()
			.default('member'),
		sites: text('sites', { mode: 'json' })
			.$type<
				{
					siteId: string;
					role: 'manager' | 'editor' | 'author' | 'reviewer' | 'viewer';
					roleId?: string | null;
				}[]
			>()
			.notNull(),
		invitedBy: text('invited_by').references(() => users.id, { onDelete: 'set null' }),
		createdAt: timestamps.createdAt,
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		acceptedAt: integer('accepted_at', { mode: 'timestamp_ms' }),
		acceptedBy: text('accepted_by').references(() => users.id, { onDelete: 'set null' }),
		revokedAt: integer('revoked_at', { mode: 'timestamp_ms' })
	},
	(t) => [
		uniqueIndex('invites_token_unique').on(t.tokenHash),
		index('invites_email_idx').on(sql`lower(${t.email})`)
	]
);

/** Fixed-window counters, e.g. failed sign-ins per email and per IP address. */
export const rateLimits = sqliteTable('rate_limits', {
	key: text('key').primaryKey(),
	count: integer('count').notNull(),
	resetAt: integer('reset_at', { mode: 'timestamp_ms' }).notNull()
});

// ---------------------------------------------------------------- CMS mirror
// A copy of each connected site's CMS, kept fresh by the SiteSync Workflow, so screens load
// without spending Webflow's rate limit. Webflow stays the source of truth.

export const wfCollections = sqliteTable(
	'wf_collections',
	{
		/** Webflow's collection id. */
		id: text('id').primaryKey(),
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		displayName: text('display_name').notNull(),
		singularName: text('singular_name').notNull(),
		slug: text('slug').notNull(),
		fields: text('fields', { mode: 'json' }).$type<CmsField[]>().notNull(),
		itemCount: integer('item_count').notNull().default(0),
		lastUpdated: text('last_updated'),
		syncedAt: integer('synced_at', { mode: 'timestamp_ms' }).notNull()
	},
	(t) => [index('wf_collections_site_idx').on(t.siteId)]
);

export const wfItems = sqliteTable(
	'wf_items',
	{
		collectionId: text('collection_id')
			.notNull()
			.references(() => wfCollections.id, { onDelete: 'cascade' }),
		/** Webflow's item id (shared by an item's locale variants). */
		id: text('id').notNull(),
		/**
		 * '' for the site's primary locale; a secondary locale's `cmsLocaleId` for its variant of the
		 * item. Webflow sends the primary locale's own id on every item, even on sites without
		 * localization, so the primary is always stored as ''.
		 */
		localeId: text('cms_locale_id').notNull().default(''),
		siteId: text('site_id').notNull(),
		name: text('name').notNull(),
		slug: text('slug').notNull(),
		fieldData: text('field_data', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
		isDraft: integer('is_draft', { mode: 'boolean' }).notNull(),
		isArchived: integer('is_archived', { mode: 'boolean' }).notNull(),
		lastPublished: text('last_published'),
		lastUpdated: text('last_updated'),
		createdOn: text('created_on'),
		syncedAt: integer('synced_at', { mode: 'timestamp_ms' }).notNull(),
		/** The Hitchflow user who created the item, for "own items only" roles. */
		createdBy: text('created_by'),
		/**
		 * Locale variants only: translatable fields with a value in the primary locale, and how many
		 * of them read differently here. Counted when the variant is stored.
		 */
		translatableFields: integer('translatable_fields'),
		translatedFields: integer('translated_fields')
	},
	(t) => [
		primaryKey({ columns: [t.collectionId, t.id, t.localeId] }),
		index('wf_items_list_idx').on(t.collectionId, t.localeId, t.lastUpdated),
		index('wf_items_site_idx').on(t.siteId)
	]
);

export const syncState = sqliteTable('sync_state', {
	siteId: text('site_id')
		.primaryKey()
		.references(() => sites.id, { onDelete: 'cascade' }),
	status: text('status', { enum: ['idle', 'running', 'error'] }).notNull(),
	instanceId: text('instance_id'),
	startedAt: integer('started_at', { mode: 'timestamp_ms' }),
	finishedAt: integer('finished_at', { mode: 'timestamp_ms' }),
	lastError: text('last_error'),
	/** Progress of the running sync, shown while it copies. */
	collectionsTotal: integer('collections_total').notNull().default(0),
	collectionsDone: integer('collections_done').notNull().default(0),
	itemsCopied: integer('items_copied').notNull().default(0)
});

/**
 * Webflow analytics reports, kept for a few minutes: Webflow answers one analytics request per
 * token at a time, and the numbers change slowly. `key` is a hash of the request.
 */
export const reportCache = sqliteTable(
	'report_cache',
	{
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		key: text('key').notNull(),
		data: text('data', { mode: 'json' }).notNull(),
		fetchedAt: integer('fetched_at', { mode: 'timestamp_ms' }).notNull()
	},
	(t) => [primaryKey({ columns: [t.siteId, t.key] }), index('report_cache_fetched').on(t.fetchedAt)]
);

/**
 * Well-known files set through Hitchflow (Enterprise). Webflow has no way to list a site's files,
 * so the ones set here are remembered, to show, change and remove them.
 */
export const wellKnownFiles = sqliteTable(
	'well_known_files',
	{
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		contentType: text('content_type', { enum: ['application/json', 'text/plain'] }).notNull(),
		data: text('data').notNull(),
		updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull()
	},
	(t) => [primaryKey({ columns: [t.siteId, t.name] })]
);

/** Webhooks Hitchflow registered with Webflow for a site (so they can be removed again). */
export const webhooks = sqliteTable(
	'webhooks',
	{
		id: text('id').primaryKey(),
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		triggerType: text('trigger_type').notNull(),
		/** Webflow's signing secret for this webhook, encrypted, when it gave one. */
		secretCiphertext: text('secret_ciphertext'),
		createdAt: timestamps.createdAt
	},
	(t) => [index('webhooks_site_idx').on(t.siteId)]
);

/** History of CMS items: every change made in Hitchflow, and changes noticed from Webflow. */
export const itemRevisions = sqliteTable(
	'item_revisions',
	{
		id: text('id').primaryKey(),
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		collectionId: text('collection_id').notNull(),
		itemId: text('item_id').notNull(),
		actorUserId: text('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
		/** edit, create, restore (in Hitchflow) or webflow (noticed in Webflow); or a status action. */
		kind: text('kind').notNull(),
		/** Values of the changed fields before and after. */
		before: text('before', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
		after: text('after', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
		/** The approved change request this came from, if any. */
		requestId: text('request_id'),
		/** '' for the primary locale, or the `cmsLocaleId` of the translation that changed. */
		localeId: text('cms_locale_id').notNull().default(''),
		createdAt: timestamps.createdAt
	},
	(t) => [index('item_revisions_item_idx').on(t.collectionId, t.itemId, t.createdAt)]
);

/**
 * Changes waiting for approval: made by someone whose role says their changes go live "after
 * approval". Applied with the approver's rights when approved.
 */
export const changeRequests = sqliteTable(
	'change_requests',
	{
		id: text('id').primaryKey(),
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		collectionId: text('collection_id').notNull(),
		/** The item; null for a request to create one (until it is approved). */
		itemId: text('item_id'),
		itemName: text('item_name').notNull(),
		kind: text('kind', {
			enum: ['edit', 'create', 'publish', 'unpublish', 'archive', 'unarchive', 'delete']
		}).notNull(),
		/** Proposed values of the changed fields (edit, create). */
		fieldData: text('field_data', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
		/** Those fields' values when the request was made, to spot changes since. */
		base: text('base', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
		/** '' for the primary locale, or the `cmsLocaleId` of a translation (edits only). */
		localeId: text('cms_locale_id').notNull().default(''),
		status: text('status', { enum: ['pending', 'approved', 'rejected', 'withdrawn'] })
			.notNull()
			.default('pending'),
		requestedBy: text('requested_by').references(() => users.id, { onDelete: 'set null' }),
		decidedBy: text('decided_by').references(() => users.id, { onDelete: 'set null' }),
		note: text('note'),
		createdAt: timestamps.createdAt,
		decidedAt: integer('decided_at', { mode: 'timestamp_ms' })
	},
	(t) => [
		index('change_requests_site_idx').on(t.siteId, t.status, t.createdAt),
		index('change_requests_item_idx').on(t.collectionId, t.itemId)
	]
);

/** Site and item publishes, now or scheduled, run by the PublishWorkflow. */
export const publishJobs = sqliteTable(
	'publish_jobs',
	{
		id: text('id').primaryKey(),
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		kind: text('kind', { enum: ['site', 'items'] }).notNull(),
		/** For `items`: which items. */
		collectionId: text('collection_id'),
		itemIds: text('item_ids', { mode: 'json' }).$type<string[]>(),
		/** For `site`: Webflow custom domain ids, and whether to include the webflow.io address. */
		domainIds: text('domain_ids', { mode: 'json' }).$type<string[]>(),
		subdomain: integer('subdomain', { mode: 'boolean' }).notNull().default(false),
		/** A human summary, e.g. "www.acme.com and acme.webflow.io" or "3 items in Blog Posts". */
		label: text('label').notNull(),
		scheduledFor: integer('scheduled_for', { mode: 'timestamp_ms' }),
		status: text('status', {
			enum: ['scheduled', 'queued', 'publishing', 'done', 'failed', 'cancelled']
		}).notNull(),
		requestedBy: text('requested_by').references(() => users.id, { onDelete: 'set null' }),
		error: text('error'),
		createdAt: timestamps.createdAt,
		finishedAt: integer('finished_at', { mode: 'timestamp_ms' })
	},
	(t) => [index('publish_jobs_site_idx').on(t.siteId, t.createdAt)]
);

/** A review project: a site's staging or live address, shown in the review canvas. */
export const reviewProjects = sqliteTable(
	'review_projects',
	{
		id: text('id').primaryKey(),
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		/** Where the canvas starts, e.g. https://acme.webflow.io/ */
		baseUrl: text('base_url').notNull(),
		/** Hosts the proxy may fetch for this project. */
		hosts: text('hosts', { mode: 'json' }).$type<string[]>().notNull(),
		/** The review round new comments belong to (closing a round starts the next). */
		round: integer('round').notNull().default(1),
		/** `site`: a website through the proxy (or the embed script); `files`: images and PDFs. */
		kind: text('kind', { enum: ['site', 'files'] })
			.notNull()
			.default('site'),
		archivedAt: integer('archived_at', { mode: 'timestamp_ms' }),
		createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
		...timestamps
	},
	(t) => [index('review_projects_site_idx').on(t.siteId)]
);

/** The images and PDFs of a `files` review, in R2. Each is a page of the review: /file/<id>. */
export const reviewFiles = sqliteTable(
	'review_files',
	{
		id: text('id').primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => reviewProjects.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		contentType: text('content_type').notNull(),
		size: integer('size').notNull(),
		objectKey: text('object_key').notNull(),
		position: integer('position').notNull().default(0),
		createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
		createdAt: timestamps.createdAt,
		/** Removed from the review (its comments stay, listed under All pages). */
		removedAt: integer('removed_at', { mode: 'timestamp_ms' })
	},
	(t) => [index('review_files_project_idx').on(t.projectId)]
);

/** Share links for guests: a secret token, optional password and expiry, commenting on or off. */
export const reviewLinks = sqliteTable(
	'review_links',
	{
		id: text('id').primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => reviewProjects.id, { onDelete: 'cascade' }),
		tokenHash: text('token_hash').notNull(),
		label: text('label').notNull(),
		passwordHash: text('password_hash'),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }),
		/** Guests may comment (otherwise view only). */
		canComment: integer('can_comment', { mode: 'boolean' }).notNull().default(true),
		/** Commenting paused for everyone using this link. */
		paused: integer('paused', { mode: 'boolean' }).notNull().default(false),
		createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
		createdAt: timestamps.createdAt,
		revokedAt: integer('revoked_at', { mode: 'timestamp_ms' })
	},
	(t) => [
		uniqueIndex('review_links_token_unique').on(t.tokenHash),
		index('review_links_project_idx').on(t.projectId)
	]
);

export type { ReviewAnchor, ReviewAttachment, ReviewSuggestion } from '../../review/types';
import type { ReviewAnchor, ReviewAttachment, ReviewSuggestion } from '../../review/types';

/** A pinned comment thread on a page. */
export const reviewThreads = sqliteTable(
	'review_threads',
	{
		id: text('id').primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => reviewProjects.id, { onDelete: 'cascade' }),
		/** Per-project number shown on the pin (1, 2, 3…). */
		number: integer('number').notNull(),
		pagePath: text('page_path').notNull(),
		pageTitle: text('page_title'),
		anchor: text('anchor', { mode: 'json' }).$type<ReviewAnchor>().notNull(),
		status: text('status', { enum: ['open', 'in_progress', 'resolved'] })
			.notNull()
			.default('open'),
		/** internal: only the team sees it, never guests. */
		visibility: text('visibility', { enum: ['public', 'internal'] })
			.notNull()
			.default('public'),
		authorUserId: text('author_user_id').references(() => users.id, { onDelete: 'set null' }),
		guestName: text('guest_name'),
		guestEmail: text('guest_email'),
		/** The round it was raised in, or carried into while still open. */
		round: integer('round').notNull().default(1),
		assigneeUserId: text('assignee_user_id').references(() => users.id, {
			onDelete: 'set null'
		}),
		priority: text('priority', { enum: ['none', 'low', 'medium', 'high', 'urgent'] })
			.notNull()
			.default('none'),
		dueAt: integer('due_at', { mode: 'timestamp_ms' }),
		labels: text('labels', { mode: 'json' }).$type<string[]>().notNull().default([]),
		/** R2 key of the screenshot taken when it was pinned. */
		screenshotKey: text('screenshot_key'),
		/** A suggested text change (Edit text mode). */
		suggestion: text('suggestion', { mode: 'json' }).$type<ReviewSuggestion>(),
		resolvedBy: text('resolved_by'),
		resolvedAt: integer('resolved_at', { mode: 'timestamp_ms' }),
		...timestamps
	},
	(t) => [
		index('review_threads_project_idx').on(t.projectId, t.pagePath),
		uniqueIndex('review_threads_number_unique').on(t.projectId, t.number)
	]
);

export const reviewComments = sqliteTable(
	'review_comments',
	{
		id: text('id').primaryKey(),
		threadId: text('thread_id')
			.notNull()
			.references(() => reviewThreads.id, { onDelete: 'cascade' }),
		body: text('body').notNull(),
		authorUserId: text('author_user_id').references(() => users.id, { onDelete: 'set null' }),
		guestName: text('guest_name'),
		guestEmail: text('guest_email'),
		/** A team-only note inside a public thread. */
		internal: integer('internal', { mode: 'boolean' }).notNull().default(false),
		/** Files in R2 (review/<project>/files/…). */
		attachments: text('attachments', { mode: 'json' })
			.$type<ReviewAttachment[]>()
			.notNull()
			.default([]),
		/** People @mentioned (user ids), for notifications. */
		mentions: text('mentions', { mode: 'json' }).$type<string[]>().notNull().default([]),
		createdAt: timestamps.createdAt,
		editedAt: integer('edited_at', { mode: 'timestamp_ms' })
	},
	(t) => [index('review_comments_thread_idx').on(t.threadId, t.createdAt)]
);

/** A closed review round: its resolved threads stay with it, open ones move to the next. */
export const reviewRounds = sqliteTable(
	'review_rounds',
	{
		id: text('id').primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => reviewProjects.id, { onDelete: 'cascade' }),
		number: integer('number').notNull(),
		name: text('name'),
		closedBy: text('closed_by').references(() => users.id, { onDelete: 'set null' }),
		closedAt: integer('closed_at', { mode: 'timestamp_ms' }).notNull()
	},
	(t) => [uniqueIndex('review_rounds_number_unique').on(t.projectId, t.number)]
);

/** A copy of the site's Webflow Assets, for searching and browsing without an API call each time. */
export const wfAssets = sqliteTable(
	'wf_assets',
	{
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		id: text('id').notNull(),
		folderId: text('folder_id'),
		name: text('name').notNull(),
		alt: text('alt'),
		url: text('url').notNull(),
		contentType: text('content_type'),
		size: integer('size'),
		createdOn: integer('created_on', { mode: 'timestamp_ms' })
	},
	(t) => [
		primaryKey({ columns: [t.siteId, t.id] }),
		index('wf_assets_folder_idx').on(t.siteId, t.folderId)
	]
);

export const wfAssetFolders = sqliteTable(
	'wf_asset_folders',
	{
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		id: text('id').notNull(),
		name: text('name').notNull(),
		parentId: text('parent_id')
	},
	(t) => [primaryKey({ columns: [t.siteId, t.id] })]
);

/** The site's forms, as Webflow describes them. */
export const wfForms = sqliteTable(
	'wf_forms',
	{
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		id: text('id').notNull(),
		name: text('name').notNull(),
		pageId: text('page_id'),
		pageName: text('page_name'),
		/** Field id → { displayName, type, userVisible }. */
		fields: text('fields', { mode: 'json' })
			.$type<Record<string, { displayName: string; type: string; userVisible: boolean }>>()
			.notNull()
	},
	(t) => [primaryKey({ columns: [t.siteId, t.id] })]
);

/** A copy of form submissions, for searching and exporting. */
export const wfFormSubmissions = sqliteTable(
	'wf_form_submissions',
	{
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		id: text('id').notNull(),
		formId: text('form_id').notNull(),
		submittedAt: integer('submitted_at', { mode: 'timestamp_ms' }).notNull(),
		/** Field name → value, as Webflow stores the response. */
		data: text('data', { mode: 'json' }).$type<Record<string, unknown>>().notNull()
	},
	(t) => [
		primaryKey({ columns: [t.siteId, t.id] }),
		index('wf_form_submissions_form_idx').on(t.siteId, t.formId, t.submittedAt)
	]
);

/** File uploads for a site's forms (works without a paid Webflow plan): settings. */
export const formUploadSettings = sqliteTable(
	'form_upload_settings',
	{
		siteId: text('site_id')
			.primaryKey()
			.references(() => sites.id, { onDelete: 'cascade' }),
		/** Public id in the script URL (not a secret). */
		publicKey: text('public_key').notNull(),
		enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
		maxMb: integer('max_mb').notNull().default(10),
		/** Allowed kinds: image, pdf, document, archive, audio, video. */
		kinds: text('kinds', { mode: 'json' }).$type<string[]>().notNull(),
		/** Delete files this many days after they were submitted (null: keep). */
		retentionDays: integer('retention_days'),
		/** Per form name: stricter limits. */
		perForm: text('per_form', { mode: 'json' })
			.$type<Record<string, { maxMb?: number; kinds?: string[] }>>()
			.notNull()
			.default({}),
		/** Extra page origins allowed to upload (besides the site's own domains). */
		extraOrigins: text('extra_origins', { mode: 'json' }).$type<string[]>().notNull().default([]),
		...timestamps
	},
	(t) => [uniqueIndex('form_upload_settings_key_unique').on(t.publicKey)]
);

/** One uploaded file. Pending until uploaded, submitted once its form was sent. */
export const formUploads = sqliteTable(
	'form_uploads',
	{
		id: text('id').primaryKey(),
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		formName: text('form_name'),
		fieldName: text('field_name'),
		name: text('name').notNull(),
		type: text('type').notNull(),
		size: integer('size').notNull(),
		status: text('status', { enum: ['pending', 'uploaded', 'submitted', 'deleted'] })
			.notNull()
			.default('pending'),
		/** Who uploaded (hashed address), for rate limits and abuse reports. */
		ipHash: text('ip_hash'),
		createdAt: timestamps.createdAt,
		submittedAt: integer('submitted_at', { mode: 'timestamp_ms' }),
		deletedAt: integer('deleted_at', { mode: 'timestamp_ms' })
	},
	(t) => [index('form_uploads_site_idx').on(t.siteId, t.status, t.createdAt)]
);

/** In-app notifications (and the record of what was emailed). */
export const notifications = sqliteTable(
	'notifications',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		siteId: text('site_id').references(() => sites.id, { onDelete: 'cascade' }),
		kind: text('kind').notNull(),
		title: text('title').notNull(),
		body: text('body'),
		/** A path in the app, e.g. /s/<site>/approvals/<id>. */
		href: text('href'),
		/** Shown in the bell (false when the person only wants email for this kind). */
		inApp: integer('in_app', { mode: 'boolean' }).notNull().default(true),
		createdAt: timestamps.createdAt,
		readAt: integer('read_at', { mode: 'timestamp_ms' }),
		emailedAt: integer('emailed_at', { mode: 'timestamp_ms' })
	},
	(t) => [index('notifications_user_idx').on(t.userId, t.readAt, t.createdAt)]
);

/** Each person's notification choices; missing kinds use the defaults. */
export const notificationPrefs = sqliteTable('notification_prefs', {
	userId: text('user_id')
		.primaryKey()
		.references(() => users.id, { onDelete: 'cascade' }),
	prefs: text('prefs', { mode: 'json' })
		.$type<Record<string, { inApp?: boolean; email?: 'off' | 'instant' | 'digest' }>>()
		.notNull()
		.default({}),
	/** UTC hour the daily digest goes out (0–23). */
	digestHour: integer('digest_hour').notNull().default(8),
	lastDigestAt: integer('last_digest_at', { mode: 'timestamp_ms' })
});

/** WebAuthn credentials (passkeys). The id is the credential id, base64url. */
export const passkeys = sqliteTable(
	'passkeys',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		publicKey: text('public_key').notNull(),
		counter: integer('counter').notNull().default(0),
		transports: text('transports', { mode: 'json' }).$type<string[]>(),
		deviceType: text('device_type'),
		backedUp: integer('backed_up', { mode: 'boolean' }).notNull().default(false),
		name: text('name').notNull(),
		createdAt: timestamps.createdAt,
		lastUsedAt: integer('last_used_at', { mode: 'timestamp_ms' })
	},
	(t) => [index('passkeys_user_idx').on(t.userId)]
);

/** Review events sent to another service: any URL (signed JSON), Slack or Discord. */
export const outboundHooks = sqliteTable(
	'outbound_hooks',
	{
		id: text('id').primaryKey(),
		siteId: text('site_id')
			.notNull()
			.references(() => sites.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		url: text('url').notNull(),
		format: text('format', { enum: ['json', 'slack', 'discord'] })
			.notNull()
			.default('json'),
		/** The event types it receives. */
		events: text('events', { mode: 'json' }).$type<string[]>().notNull(),
		/** Only this review's events; null for every review on the site. */
		projectId: text('project_id').references(() => reviewProjects.id, { onDelete: 'cascade' }),
		/** Signing secret, encrypted with a key derived from APP_SECRET. */
		secret: text('secret').notNull(),
		active: integer('active', { mode: 'boolean' }).notNull().default(true),
		/** Deliveries that failed in a row (after their retries); at 20 the hook pauses. */
		failures: integer('failures').notNull().default(0),
		lastDeliveryAt: integer('last_delivery_at', { mode: 'timestamp_ms' }),
		createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
		createdAt: timestamps.createdAt
	},
	(t) => [index('outbound_hooks_site_idx').on(t.siteId)]
);

/** One event sent (or being sent) to an outbound hook, kept 30 days. */
export const outboundDeliveries = sqliteTable(
	'outbound_deliveries',
	{
		id: text('id').primaryKey(),
		hookId: text('hook_id')
			.notNull()
			.references(() => outboundHooks.id, { onDelete: 'cascade' }),
		event: text('event').notNull(),
		payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
		status: text('status', { enum: ['pending', 'delivered', 'failed'] })
			.notNull()
			.default('pending'),
		attempts: integer('attempts').notNull().default(0),
		responseStatus: integer('response_status'),
		error: text('error'),
		createdAt: timestamps.createdAt,
		finishedAt: integer('finished_at', { mode: 'timestamp_ms' })
	},
	(t) => [index('outbound_deliveries_hook_idx').on(t.hookId, t.createdAt)]
);

/** One-time WebAuthn challenges, valid for a few minutes. */
export const webauthnChallenges = sqliteTable('webauthn_challenges', {
	id: text('id').primaryKey(),
	challenge: text('challenge').notNull(),
	purpose: text('purpose', { enum: ['register', 'login', 'invite'] }).notNull(),
	userId: text('user_id'),
	/** For "invite": the invite being accepted and the name the person gave. */
	inviteId: text('invite_id'),
	name: text('name'),
	expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull()
});

export type User = typeof users.$inferSelect;
export type WfCollection = typeof wfCollections.$inferSelect;
export type WfItem = typeof wfItems.$inferSelect;
export type Invite = typeof invites.$inferSelect;
export type Site = typeof sites.$inferSelect;
export type WebflowAppGrant = typeof webflowAppGrants.$inferSelect;
export type SiteMember = typeof siteMembers.$inferSelect;
export type Role = typeof roles.$inferSelect;
export type ChangeRequest = typeof changeRequests.$inferSelect;
export type PublishJob = typeof publishJobs.$inferSelect;
export type WfForm = typeof wfForms.$inferSelect;
export type FormUploadSettings = typeof formUploadSettings.$inferSelect;
export type FormUpload = typeof formUploads.$inferSelect;
export type ReviewProject = typeof reviewProjects.$inferSelect;
export type ReviewLink = typeof reviewLinks.$inferSelect;
export type ReviewThread = typeof reviewThreads.$inferSelect;
export type Group = typeof groups.$inferSelect;
export type OutboundHook = typeof outboundHooks.$inferSelect;

/**
 * Personal API tokens: they act as their person, with that person's permissions, and only on the
 * MCP endpoint. The token itself is shown once; only its SHA-256 is kept.
 */
export const apiTokens = sqliteTable(
	'api_tokens',
	{
		id: text('id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		tokenHash: text('token_hash').notNull(),
		/** The first characters, so people can tell their tokens apart. */
		prefix: text('prefix').notNull(),
		/** `read` can look; `write` can also reply to threads and change their status. */
		access: text('access', { enum: ['read', 'write'] })
			.notNull()
			.default('read'),
		/** Only these sites; null for every site the person can open. */
		siteIds: text('site_ids', { mode: 'json' }).$type<string[] | null>(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }),
		lastUsedAt: integer('last_used_at', { mode: 'timestamp_ms' }),
		revokedAt: integer('revoked_at', { mode: 'timestamp_ms' }),
		createdAt: timestamps.createdAt
	},
	(t) => [
		uniqueIndex('api_tokens_hash_idx').on(t.tokenHash),
		index('api_tokens_user_idx').on(t.userId)
	]
);

export type ApiToken = typeof apiTokens.$inferSelect;
