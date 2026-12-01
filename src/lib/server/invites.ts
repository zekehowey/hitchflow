import { and, eq, isNull, sql } from 'drizzle-orm';
import type { SiteRole } from '#lib/types.js';
import { newId, randomToken, sha256 } from './crypto.js';
import type { Db } from './db/index.js';
import { schema } from './db/index.js';

export const INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export type InviteStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

export function inviteStatus(
	invite: Pick<schema.Invite, 'acceptedAt' | 'revokedAt' | 'expiresAt'>,
	now = Date.now()
): InviteStatus {
	if (invite.acceptedAt) return 'accepted';
	if (invite.revokedAt) return 'revoked';
	if (invite.expiresAt.getTime() <= now) return 'expired';
	return 'pending';
}

export function inviteUrl(origin: string, token: string) {
	return `${origin}/invite/${token}`;
}

/** Creates an invite and returns its one-time token (only the hash is stored). */
export async function createInvite(
	db: Db,
	input: {
		email: string;
		role: 'admin' | 'member';
		sites: { siteId: string; role: SiteRole; roleId?: string | null }[];
		invitedBy: string;
	}
) {
	const token = randomToken(24);
	const id = newId();
	await db.insert(schema.invites).values({
		id,
		tokenHash: await sha256(token),
		email: input.email.trim().toLowerCase(),
		role: input.role,
		sites: input.sites,
		invitedBy: input.invitedBy,
		expiresAt: new Date(Date.now() + INVITE_TTL_MS)
	});
	return { id, token };
}

/** Replaces an invite's token (the old link stops working) and extends its expiry. */
export async function regenerateInvite(db: Db, id: string) {
	const token = randomToken(24);
	await db
		.update(schema.invites)
		.set({ tokenHash: await sha256(token), expiresAt: new Date(Date.now() + INVITE_TTL_MS) })
		.where(and(eq(schema.invites.id, id), isNull(schema.invites.acceptedAt)));
	return token;
}

export async function findInviteByToken(db: Db, token: string) {
	if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
	return (
		(await db
			.select()
			.from(schema.invites)
			.where(eq(schema.invites.tokenHash, await sha256(token)))
			.get()) ?? null
	);
}

export async function findUserByEmail(db: Db, email: string) {
	return (
		(await db
			.select()
			.from(schema.users)
			.where(eq(sql`lower(${schema.users.email})`, email.trim().toLowerCase()))
			.get()) ?? null
	);
}

/**
 * Statements that give a user the invite's site roles. An existing membership keeps the
 * higher-privilege role.
 */
export function membershipStatements(
	db: Db,
	userId: string,
	sites: { siteId: string; role: SiteRole; roleId?: string | null }[]
) {
	// An invite to a site the person is already on keeps the stronger of the two roles.
	const stronger = sql`${rank(sql`excluded.role`)} < ${rank(schema.siteMembers.role)}`;
	return sites.map((s) =>
		db
			.insert(schema.siteMembers)
			.values({ siteId: s.siteId, userId, role: s.role, roleId: s.roleId ?? null })
			.onConflictDoUpdate({
				target: [schema.siteMembers.siteId, schema.siteMembers.userId],
				set: {
					role: sql`CASE WHEN ${stronger} THEN excluded.role ELSE ${schema.siteMembers.role} END`,
					roleId: sql`CASE WHEN ${stronger} THEN excluded.role_id ELSE ${schema.siteMembers.roleId} END`
				}
			})
	);
}

function rank(column: ReturnType<typeof sql> | typeof schema.siteMembers.role) {
	return sql`CASE ${column} WHEN 'manager' THEN 0 WHEN 'editor' THEN 1 WHEN 'author' THEN 2 WHEN 'reviewer' THEN 3 ELSE 4 END`;
}
