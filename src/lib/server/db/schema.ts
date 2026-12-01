import { sql } from 'drizzle-orm';
import {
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
		userAgent: text('user_agent')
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
		createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
		...timestamps
	},
	(t) => [uniqueIndex('sites_webflow_site_unique').on(t.webflowSiteId)]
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
		role: text('role', { enum: ['manager', 'editor', 'reviewer', 'viewer'] }).notNull(),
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
			.$type<{ siteId: string; role: 'manager' | 'editor' | 'reviewer' | 'viewer' }[]>()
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

export type User = typeof users.$inferSelect;
export type Invite = typeof invites.$inferSelect;
export type Site = typeof sites.$inferSelect;
