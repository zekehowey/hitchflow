// Everyone with access to a site (admins, members, and members of groups on it), filtered by what
// their combined roles allow. For notifications and pickers.
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { schema } from './db';
import { resolveSiteAccess } from './permissions';
import type { Policy } from '../permissions/policy';

type Db = DrizzleD1Database<typeof schema>;

export interface SiteUser {
	id: string;
	name: string;
	email: string;
}

export async function siteUsers(
	db: Db,
	siteId: string,
	allowed: (policy: Policy, admin: boolean) => boolean
): Promise<SiteUser[]> {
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
	const out: SiteUser[] = [];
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
			if (access && allowed(access.policy, access.admin)) {
				out.push({ id: u.id, name: u.name, email: u.email });
			}
		}
	}
	return out.sort((a, b) => a.name.localeCompare(b.name));
}
