// Groups: teams of people (a client's staff) who get roles on sites together. Admins only.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, asc, eq, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { newId } from '#lib/server/crypto.js';
import { schema } from '#lib/server/db/index.js';
import { requireAdmin } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { accessChanged, publish } from '#lib/server/realtime.js';
import { topics } from '#lib/realtime/protocol.js';

const db = () => getRequestEvent().locals.db;
const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const Name = v.pipe(
	v.string(),
	v.trim(),
	v.minLength(1, 'Give the group a name.'),
	v.maxLength(80)
);

async function sitesOf(groupId: string) {
	const rows = await db()
		.select({ siteId: schema.siteGroups.siteId })
		.from(schema.siteGroups)
		.where(eq(schema.siteGroups.groupId, groupId));
	return rows.map((r) => r.siteId);
}

async function changed(by: string, groupId: string | null, userIds: string[] = []) {
	const sites = groupId ? await sitesOf(groupId) : [];
	for (const userId of userIds) {
		await accessChanged(['deployment', ...sites.map((s) => `site:${s}` as const)], userId);
	}
	await Promise.all([
		publish('deployment', [topics.groups, topics.users], by),
		...sites.map((s) => publish(`site:${s}`, [topics.siteMembers(s)], by))
	]);
}

export const listGroups = query(async () => {
	requireAdmin();
	const groups = await db()
		.select({
			id: schema.groups.id,
			name: schema.groups.name,
			createdAt: schema.groups.createdAt,
			sites: sql<number>`(select count(*) from ${schema.siteGroups} where ${schema.siteGroups.groupId} = ${schema.groups.id})`
		})
		.from(schema.groups)
		.orderBy(asc(schema.groups.name));
	const members = await db()
		.select({
			groupId: schema.groupMembers.groupId,
			userId: schema.users.id,
			name: schema.users.name,
			email: schema.users.email
		})
		.from(schema.groupMembers)
		.innerJoin(schema.users, eq(schema.users.id, schema.groupMembers.userId))
		.orderBy(asc(schema.users.name));
	const people = await db()
		.select({ id: schema.users.id, name: schema.users.name, email: schema.users.email })
		.from(schema.users)
		.orderBy(asc(schema.users.name));
	return {
		groups: groups.map((g) => ({
			...g,
			createdAt: g.createdAt.toISOString(),
			members: members.filter((m) => m.groupId === g.id)
		})),
		people
	};
});

export const createGroup = command(Name, async (name) => {
	const user = requireAdmin();
	const id = newId();
	await db().insert(schema.groups).values({ id, name });
	await audit(db(), { actorUserId: user.id, action: 'group.create', target: id, data: { name } });
	await changed(user.id, null);
	void listGroups().refresh();
	return { id };
});

export const renameGroup = command(
	v.object({ groupId: Id, name: Name }),
	async ({ groupId, name }) => {
		const user = requireAdmin();
		await db()
			.update(schema.groups)
			.set({ name, updatedAt: new Date() })
			.where(eq(schema.groups.id, groupId));
		await audit(db(), {
			actorUserId: user.id,
			action: 'group.update',
			target: groupId,
			data: { name }
		});
		await changed(user.id, groupId);
		void listGroups().refresh();
	}
);

export const deleteGroup = command(Id, async (groupId) => {
	const user = requireAdmin();
	const group = await db().select().from(schema.groups).where(eq(schema.groups.id, groupId)).get();
	if (!group) error(404, 'Group not found.');
	const members = await db()
		.select({ userId: schema.groupMembers.userId })
		.from(schema.groupMembers)
		.where(eq(schema.groupMembers.groupId, groupId));
	const sites = await sitesOf(groupId);
	await db().delete(schema.groups).where(eq(schema.groups.id, groupId));
	await audit(db(), {
		actorUserId: user.id,
		action: 'group.delete',
		target: groupId,
		data: { name: group.name }
	});
	for (const { userId } of members) {
		await accessChanged(['deployment', ...sites.map((s) => `site:${s}` as const)], userId);
	}
	await changed(user.id, null);
	void listGroups().refresh();
});

export const addGroupMember = command(
	v.object({ groupId: Id, userId: Id }),
	async ({ groupId, userId }) => {
		const user = requireAdmin();
		const group = await db()
			.select()
			.from(schema.groups)
			.where(eq(schema.groups.id, groupId))
			.get();
		if (!group) error(404, 'Group not found.');
		await db().insert(schema.groupMembers).values({ groupId, userId }).onConflictDoNothing();
		await audit(db(), {
			actorUserId: user.id,
			action: 'group.member.add',
			target: userId,
			data: { group: group.name }
		});
		await changed(user.id, groupId, [userId]);
		void listGroups().refresh();
	}
);

export const removeGroupMember = command(
	v.object({ groupId: Id, userId: Id }),
	async ({ groupId, userId }) => {
		const user = requireAdmin();
		await db()
			.delete(schema.groupMembers)
			.where(and(eq(schema.groupMembers.groupId, groupId), eq(schema.groupMembers.userId, userId)));
		await audit(db(), {
			actorUserId: user.id,
			action: 'group.member.remove',
			target: userId,
			data: { groupId }
		});
		await changed(user.id, groupId, [userId]);
		void listGroups().refresh();
	}
);
