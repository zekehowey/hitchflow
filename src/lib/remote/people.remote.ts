import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, count, desc, eq, inArray, isNull, lt, max } from 'drizzle-orm';
import * as v from 'valibot';
import {
	assignableDeploymentRoles,
	canChangeDeploymentRole,
	canManageSitePeople,
	canManageUser
} from '#lib/access.js';
import { runBatch, schema } from '#lib/server/db/index.js';
import { requireAdmin, requireSite, requireSiteManager, requireUser } from '#lib/server/guard.js';
import { audit, auditInsert } from '#lib/server/audit.js';
import { accessChanged, publish } from '#lib/server/realtime.js';
import { destroyUserSessions } from '#lib/server/auth/session.js';
import {
	createInvite,
	findUserByEmail,
	inviteStatus,
	inviteUrl,
	membershipStatements,
	regenerateInvite as regenerate
} from '#lib/server/invites.js';
import { topics } from '#lib/realtime/protocol.js';
import type { SiteRole } from '#lib/types.js';
import { getMySites } from './app.remote.js';

const SiteRoleSchema = v.picklist(['manager', 'editor', 'reviewer', 'viewer']);
const Email = v.pipe(
	v.string(),
	v.trim(),
	v.toLowerCase(),
	v.email('Enter a valid email address.')
);
const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));

const db = () => getRequestEvent().locals.db;
const origin = () => getRequestEvent().url.origin;

// ---------------------------------------------------------------- deployment users (admins)

export const listUsers = query(async () => {
	requireAdmin();
	const lastSeen = db()
		.select({
			userId: schema.sessions.userId,
			lastSeenAt: max(schema.sessions.lastSeenAt).as('last_seen')
		})
		.from(schema.sessions)
		.groupBy(schema.sessions.userId)
		.as('last_seen');
	const siteCounts = db()
		.select({ userId: schema.siteMembers.userId, sites: count().as('sites') })
		.from(schema.siteMembers)
		.groupBy(schema.siteMembers.userId)
		.as('site_counts');
	const rows = await db()
		.select({
			id: schema.users.id,
			name: schema.users.name,
			email: schema.users.email,
			role: schema.users.role,
			disabledAt: schema.users.disabledAt,
			createdAt: schema.users.createdAt,
			lastSeenAt: lastSeen.lastSeenAt,
			sites: siteCounts.sites
		})
		.from(schema.users)
		.leftJoin(lastSeen, eq(lastSeen.userId, schema.users.id))
		.leftJoin(siteCounts, eq(siteCounts.userId, schema.users.id))
		.orderBy(schema.users.name);
	return rows.map((r) => ({
		...r,
		lastSeenAt: r.lastSeenAt ? new Date(r.lastSeenAt as unknown as number).toISOString() : null,
		sites: r.sites ?? 0
	}));
});

/** Pending invites: all of them for admins; for a site, those that include it (managers too). */
export const listInvites = query(v.optional(Id), async (siteId) => {
	if (siteId) await requireSiteManager(siteId);
	else requireAdmin();
	const rows = await db()
		.select({
			id: schema.invites.id,
			email: schema.invites.email,
			role: schema.invites.role,
			sites: schema.invites.sites,
			createdAt: schema.invites.createdAt,
			expiresAt: schema.invites.expiresAt,
			acceptedAt: schema.invites.acceptedAt,
			revokedAt: schema.invites.revokedAt,
			invitedBy: schema.users.name
		})
		.from(schema.invites)
		.leftJoin(schema.users, eq(schema.users.id, schema.invites.invitedBy))
		.where(and(isNull(schema.invites.acceptedAt), isNull(schema.invites.revokedAt)))
		.orderBy(desc(schema.invites.createdAt));
	return rows
		.filter((r) => inviteStatus(r) === 'pending')
		.filter((r) => !siteId || r.sites.some((s) => s.siteId === siteId))
		.map((r) => ({
			id: r.id,
			email: r.email,
			role: r.role,
			invitedBy: r.invitedBy,
			expiresAt: r.expiresAt.toISOString(),
			siteRole: siteId ? (r.sites.find((s) => s.siteId === siteId)?.role ?? null) : null,
			siteCount: r.sites.length
		}));
});

async function notifyPeople(siteIds: string[], by: string) {
	await Promise.all([
		publish('deployment', [topics.users, topics.invites, topics.audit], by),
		...siteIds.map((id) => publish(`site:${id}`, [topics.siteMembers(id)], by))
	]);
}

/**
 * Adds someone. If they already have an account they get the site roles straight away;
 * otherwise an invite link is created for the caller to send.
 */
async function addOrInvite(input: {
	email: string;
	role: 'admin' | 'member';
	sites: { siteId: string; role: SiteRole }[];
	actorId: string;
}): Promise<{ kind: 'added'; name: string } | { kind: 'invited'; url: string }> {
	const existing = await findUserByEmail(db(), input.email);
	if (existing) {
		if (existing.disabledAt)
			error(400, 'That account is disabled. Re-enable it on the Users page first.');
		if (input.sites.length === 0) error(400, 'That person already has an account.');
		await runBatch(db(), [
			...membershipStatements(db(), existing.id, input.sites),
			...input.sites.map((s) =>
				auditInsert(db(), {
					actorUserId: input.actorId,
					action: 'member.add',
					siteId: s.siteId,
					target: existing.id,
					data: { role: s.role, email: existing.email }
				})
			)
		]);
		await accessChanged(['deployment'], existing.id);
		return { kind: 'added', name: existing.name };
	}
	const { id, token } = await createInvite(db(), {
		email: input.email,
		role: input.role,
		sites: input.sites,
		invitedBy: input.actorId
	});
	await audit(db(), {
		actorUserId: input.actorId,
		action: 'invite.create',
		siteId: input.sites.length === 1 ? input.sites[0].siteId : null,
		target: id,
		data: { email: input.email, role: input.role, sites: input.sites }
	});
	return { kind: 'invited', url: inviteUrl(origin(), token) };
}

export const inviteUser = command(
	v.object({
		email: Email,
		role: v.picklist(['admin', 'member']),
		sites: v.array(v.object({ siteId: Id, role: SiteRoleSchema }))
	}),
	async (input) => {
		const actor = requireAdmin();
		if (!assignableDeploymentRoles(actor.role).includes(input.role))
			error(403, 'You cannot give that role.');
		const result = await addOrInvite({ ...input, actorId: actor.id });
		await notifyPeople(
			input.sites.map((s) => s.siteId),
			actor.id
		);
		void listUsers().refresh();
		void listInvites(undefined).refresh();
		return result;
	}
);

async function loadTarget(userId: string) {
	const target = await db().select().from(schema.users).where(eq(schema.users.id, userId)).get();
	if (!target) error(404, 'Person not found.');
	return target;
}

async function ownerCount() {
	const row = await db()
		.select({ n: count() })
		.from(schema.users)
		.where(and(eq(schema.users.role, 'owner'), isNull(schema.users.disabledAt)))
		.get();
	return row?.n ?? 0;
}

export const changeUserRole = command(
	v.object({ userId: Id, role: v.picklist(['owner', 'admin', 'member']) }),
	async ({ userId, role }) => {
		const actor = requireAdmin();
		const target = await loadTarget(userId);
		if (!canChangeDeploymentRole(actor, target, role, await ownerCount())) {
			error(
				403,
				'You cannot change this person’s role (owners can only be changed by owners, and one owner must remain).'
			);
		}
		await db().batch([
			db()
				.update(schema.users)
				.set({ role, updatedAt: new Date() })
				.where(eq(schema.users.id, userId)),
			auditInsert(db(), {
				actorUserId: actor.id,
				action: 'user.role',
				target: userId,
				data: { from: target.role, to: role }
			})
		]);
		await accessChanged(['deployment'], userId);
		await notifyPeople([], actor.id);
		void listUsers().refresh();
	}
);

export const setUserDisabled = command(
	v.object({ userId: Id, disabled: v.boolean() }),
	async ({ userId, disabled }) => {
		const actor = requireAdmin();
		const target = await loadTarget(userId);
		if (!canManageUser(actor, target)) error(403, 'You cannot change this account.');
		if (disabled && target.role === 'owner' && (await ownerCount()) <= 1)
			error(400, 'The last owner cannot be disabled.');
		await db().batch([
			db()
				.update(schema.users)
				.set({ disabledAt: disabled ? new Date() : null, updatedAt: new Date() })
				.where(eq(schema.users.id, userId)),
			auditInsert(db(), {
				actorUserId: actor.id,
				action: disabled ? 'user.disable' : 'user.enable',
				target: userId
			})
		]);
		if (disabled) await destroyUserSessions(db(), userId);
		const memberships = await db()
			.select({ siteId: schema.siteMembers.siteId })
			.from(schema.siteMembers)
			.where(eq(schema.siteMembers.userId, userId));
		await accessChanged(
			['deployment', ...memberships.map((m) => `site:${m.siteId}` as const)],
			userId
		);
		await notifyPeople(
			memberships.map((m) => m.siteId),
			actor.id
		);
		void listUsers().refresh();
	}
);

export const removeUser = command(Id, async (userId) => {
	const actor = requireAdmin();
	const target = await loadTarget(userId);
	if (!canManageUser(actor, target)) error(403, 'You cannot remove this account.');
	if (target.role === 'owner' && (await ownerCount()) <= 1)
		error(400, 'The last owner cannot be removed.');
	const memberships = await db()
		.select({ siteId: schema.siteMembers.siteId })
		.from(schema.siteMembers)
		.where(eq(schema.siteMembers.userId, userId));
	await db().batch([
		db().delete(schema.users).where(eq(schema.users.id, userId)),
		auditInsert(db(), {
			actorUserId: actor.id,
			action: 'user.remove',
			target: userId,
			data: { email: target.email, name: target.name }
		})
	]);
	await accessChanged(
		['deployment', ...memberships.map((m) => `site:${m.siteId}` as const)],
		userId
	);
	await notifyPeople(
		memberships.map((m) => m.siteId),
		actor.id
	);
	void listUsers().refresh();
});

async function loadInviteForManagement(inviteId: string) {
	const actor = requireUser();
	const invite = await db()
		.select()
		.from(schema.invites)
		.where(eq(schema.invites.id, inviteId))
		.get();
	if (!invite) error(404, 'Invite not found.');
	if (actor.role !== 'owner' && actor.role !== 'admin') {
		// Site managers may manage invites that only grant roles on sites they manage.
		if (invite.role !== 'member' || invite.sites.length === 0)
			error(403, 'Only admins can manage this invite.');
		for (const s of invite.sites) {
			const access = await requireSite(s.siteId);
			if (!canManageSitePeople(actor.role, access.role))
				error(403, 'Only admins can manage this invite.');
		}
	}
	return { actor, invite };
}

export const revokeInvite = command(Id, async (inviteId) => {
	const { actor, invite } = await loadInviteForManagement(inviteId);
	await db().batch([
		db()
			.update(schema.invites)
			.set({ revokedAt: new Date() })
			.where(eq(schema.invites.id, inviteId)),
		auditInsert(db(), {
			actorUserId: actor.id,
			action: 'invite.revoke',
			target: inviteId,
			data: { email: invite.email }
		})
	]);
	await notifyPeople(
		invite.sites.map((s) => s.siteId),
		actor.id
	);
});

export const regenerateInvite = command(Id, async (inviteId) => {
	const { actor, invite } = await loadInviteForManagement(inviteId);
	if (inviteStatus({ ...invite, expiresAt: new Date(8.64e15) }) !== 'pending')
		error(400, 'This invite was already used or revoked.');
	const token = await regenerate(db(), inviteId);
	await audit(db(), {
		actorUserId: actor.id,
		action: 'invite.regenerate',
		target: inviteId,
		data: { email: invite.email }
	});
	await notifyPeople(
		invite.sites.map((s) => s.siteId),
		actor.id
	);
	return { url: inviteUrl(origin(), token) };
});

// ---------------------------------------------------------------- people on one site

export const listSiteMembers = query(Id, async (siteId) => {
	const { site } = await requireSiteManager(siteId);
	const members = await db()
		.select({
			userId: schema.users.id,
			name: schema.users.name,
			email: schema.users.email,
			role: schema.siteMembers.role,
			disabledAt: schema.users.disabledAt,
			addedAt: schema.siteMembers.createdAt
		})
		.from(schema.siteMembers)
		.innerJoin(schema.users, eq(schema.users.id, schema.siteMembers.userId))
		.where(eq(schema.siteMembers.siteId, siteId))
		.orderBy(schema.users.name);
	const admins = await db()
		.select({ userId: schema.users.id, name: schema.users.name, role: schema.users.role })
		.from(schema.users)
		.where(and(inArray(schema.users.role, ['owner', 'admin']), isNull(schema.users.disabledAt)))
		.orderBy(schema.users.name);
	return {
		site: { id: site.id, name: site.name },
		members: members.map((m) => ({
			...m,
			disabled: !!m.disabledAt,
			addedAt: m.addedAt.toISOString()
		})),
		admins
	};
});

export const addSitePerson = command(
	v.object({ siteId: Id, email: Email, role: SiteRoleSchema }),
	async ({ siteId, email, role }) => {
		const { user } = await requireSiteManager(siteId);
		const result = await addOrInvite({
			email,
			role: 'member',
			sites: [{ siteId, role }],
			actorId: user.id
		});
		await notifyPeople([siteId], user.id);
		void listSiteMembers(siteId).refresh();
		void listInvites(siteId).refresh();
		return result;
	}
);

export const changeSiteRole = command(
	v.object({ siteId: Id, userId: Id, role: SiteRoleSchema }),
	async ({ siteId, userId, role }) => {
		const { user } = await requireSiteManager(siteId);
		const where = and(eq(schema.siteMembers.siteId, siteId), eq(schema.siteMembers.userId, userId));
		const current = await db().select().from(schema.siteMembers).where(where).get();
		if (!current) error(404, 'That person is not on this site.');
		await db().batch([
			db().update(schema.siteMembers).set({ role }).where(where),
			auditInsert(db(), {
				actorUserId: user.id,
				action: 'member.role',
				siteId,
				target: userId,
				data: { from: current.role, to: role }
			})
		]);
		await accessChanged([`site:${siteId}`], userId);
		await notifyPeople([siteId], user.id);
		void listSiteMembers(siteId).refresh();
	}
);

export const removeSitePerson = command(
	v.object({ siteId: Id, userId: Id }),
	async ({ siteId, userId }) => {
		const { user } = await requireSiteManager(siteId);
		const where = and(eq(schema.siteMembers.siteId, siteId), eq(schema.siteMembers.userId, userId));
		const current = await db().select().from(schema.siteMembers).where(where).get();
		if (!current) error(404, 'That person is not on this site.');
		await db().batch([
			db().delete(schema.siteMembers).where(where),
			auditInsert(db(), {
				actorUserId: user.id,
				action: 'member.remove',
				siteId,
				target: userId,
				data: { role: current.role }
			})
		]);
		await accessChanged(['deployment', `site:${siteId}`], userId);
		await notifyPeople([siteId], user.id);
		void listSiteMembers(siteId).refresh();
		if (userId === user.id) void getMySites().refresh();
	}
);

// ---------------------------------------------------------------- audit log

export const listAudit = query(
	v.object({ siteId: v.optional(Id), before: v.optional(v.number()) }),
	async ({ siteId, before }) => {
		if (siteId) await requireSiteManager(siteId);
		else requireAdmin();
		const conditions = [];
		if (siteId) conditions.push(eq(schema.auditLog.siteId, siteId));
		if (before) conditions.push(lt(schema.auditLog.at, new Date(before)));
		const rows = await db()
			.select({
				id: schema.auditLog.id,
				at: schema.auditLog.at,
				action: schema.auditLog.action,
				target: schema.auditLog.target,
				data: schema.auditLog.data,
				siteId: schema.auditLog.siteId,
				siteName: schema.sites.name,
				actorName: schema.users.name,
				actorEmail: schema.users.email,
				ip: schema.auditLog.ip
			})
			.from(schema.auditLog)
			.leftJoin(schema.users, eq(schema.users.id, schema.auditLog.actorUserId))
			.leftJoin(schema.sites, eq(schema.sites.id, schema.auditLog.siteId))
			.where(conditions.length ? and(...conditions) : undefined)
			.orderBy(desc(schema.auditLog.at))
			.limit(51);
		return {
			entries: rows.slice(0, 50).map((r) => ({
				...r,
				at: r.at.toISOString(),
				data: r.data as Record<string, unknown> | null
			})),
			nextBefore: rows.length > 50 ? rows[49].at.getTime() : null
		};
	}
);
