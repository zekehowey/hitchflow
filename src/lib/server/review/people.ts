import { and, eq, inArray, isNull } from 'drizzle-orm';
import { schema, type Db } from '../db';
import { resolveSiteAccess } from '../permissions';

export interface ReviewPerson {
	id: string;
	name: string;
	email: string;
}

/** Everyone who can use Review on a site: admins, and members whose roles include it. */
export async function reviewPeople(db: Db, siteId: string): Promise<ReviewPerson[]> {
	const [admins, members, viaGroups] = await Promise.all([
		db
			.select({ id: schema.users.id })
			.from(schema.users)
			.where(and(inArray(schema.users.role, ['owner', 'admin']), isNull(schema.users.disabledAt))),
		db
			.select({ id: schema.siteMembers.userId })
			.from(schema.siteMembers)
			.where(eq(schema.siteMembers.siteId, siteId)),
		db
			.select({ id: schema.groupMembers.userId })
			.from(schema.groupMembers)
			.innerJoin(schema.siteGroups, eq(schema.siteGroups.groupId, schema.groupMembers.groupId))
			.where(eq(schema.siteGroups.siteId, siteId))
	]);
	const ids = [...new Set([...admins, ...members, ...viaGroups].map((r) => r.id))];
	const people: ReviewPerson[] = [];
	// In batches: D1 allows at most 100 bound parameters per query.
	for (let i = 0; i < ids.length; i += 90) {
		const users = await db
			.select({
				id: schema.users.id,
				name: schema.users.name,
				email: schema.users.email,
				role: schema.users.role,
				disabledAt: schema.users.disabledAt
			})
			.from(schema.users)
			.where(inArray(schema.users.id, ids.slice(i, i + 90)));
		for (const u of users) {
			if (u.disabledAt) continue;
			const access = await resolveSiteAccess(db, u, siteId);
			if (access?.policy.modules.review) people.push({ id: u.id, name: u.name, email: u.email });
		}
	}
	return people.sort((a, b) => a.name.localeCompare(b.name));
}
