import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { SiteRole } from '#lib/types.js';
import { normalizePolicy, policyCovers, presetPolicy } from '#lib/permissions/policy.js';
import { newId, randomToken, sha256 } from './crypto.js';
import type { Db } from './db/index.js';
import { runBatch, schema } from './db/index.js';
import { auditInsert } from './audit.js';
import { resolveSiteAccess } from './permissions.js';
import { accessChanged, publish } from './realtime.js';
import { topics } from '#lib/realtime/protocol.js';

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

/**
 * Whether the person who sent an invite could still send it now: their account exists and is
 * active, an admin invite came from an admin, and each site role is still one they may give
 * there. An invite never gives more than its sender has at the moment it's accepted.
 */
export async function inviterAllows(db: Db, invite: schema.Invite): Promise<boolean> {
	if (!invite.invitedBy) return false;
	const inviter = await db
		.select({ id: schema.users.id, role: schema.users.role, disabledAt: schema.users.disabledAt })
		.from(schema.users)
		.where(eq(schema.users.id, invite.invitedBy))
		.get();
	if (!inviter || inviter.disabledAt) return false;
	const admin = inviter.role === 'owner' || inviter.role === 'admin';
	if (invite.role === 'admin' || admin) return admin;
	for (const site of invite.sites) {
		const access = await resolveSiteAccess(db, inviter, site.siteId);
		if (!access?.policy.people) return false;
		const custom = site.roleId
			? await db
					.select({ base: schema.roles.base, policy: schema.roles.policy })
					.from(schema.roles)
					.where(and(eq(schema.roles.id, site.roleId), eq(schema.roles.siteId, site.siteId)))
					.get()
			: undefined;
		const given = custom ? normalizePolicy(custom.policy, custom.base) : presetPolicy(site.role);
		if (!policyCovers(access.policy, given)) return false;
	}
	return true;
}

/**
 * Accepts an invite for a user: their site roles, the invite marked used, the audit entry.
 * Returns false, changing nothing, when the invite can't be used any more: someone else used it
 * first, it was revoked or expired meanwhile, or its sender may no longer give what it offers.
 */
export async function completeInvite(
	db: Db,
	invite: schema.Invite,
	userId: string,
	extra: Parameters<typeof runBatch>[1] = []
): Promise<boolean> {
	if (!(await inviterAllows(db, invite))) return false;
	const t = schema.invites;
	// Claimed in one statement first, so two acceptances racing each other can't both go through.
	const claimed = await db
		.update(t)
		.set({ acceptedAt: new Date() })
		.where(
			and(
				eq(t.id, invite.id),
				isNull(t.acceptedAt),
				isNull(t.revokedAt),
				gt(t.expiresAt, new Date())
			)
		)
		.returning({ id: t.id })
		.get();
	if (!claimed) return false;
	try {
		await runBatch(db, [
			...extra,
			...membershipStatements(db, userId, invite.sites),
			db.update(t).set({ acceptedBy: userId }).where(eq(t.id, invite.id)),
			auditInsert(db, {
				actorUserId: userId,
				action: 'invite.accept',
				target: invite.id,
				data: { email: invite.email }
			})
		]);
	} catch (e) {
		await db
			.update(t)
			.set({ acceptedAt: null })
			.where(and(eq(t.id, invite.id), isNull(t.acceptedBy)));
		throw e;
	}
	await Promise.all([
		publish('deployment', [topics.users, topics.invites, topics.audit], userId),
		...invite.sites.map((s) => publish(`site:${s.siteId}`, [topics.siteMembers(s.siteId)], userId)),
		accessChanged(['deployment'], userId)
	]);
	return true;
}
