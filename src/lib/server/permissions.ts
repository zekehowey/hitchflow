// Who may do what on a site: a person's roles there (direct, and through their groups) resolved
// into one policy. Worker-safe (relative imports only), so the realtime and upload routes share it.
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from './db/schema';
import {
	editScope,
	mergePolicies,
	normalizePolicy,
	presetPolicy,
	PRESET_INFO,
	type CollectionRule,
	type Policy,
	type Preset
} from '../permissions/policy';

type Db = DrizzleD1Database<typeof schema>;

export interface RoleGrant {
	/** Where the role comes from: the person directly, or one of their groups. */
	via: { kind: 'direct' } | { kind: 'group'; id: string; name: string };
	preset: Preset;
	roleId: string | null;
	roleName: string;
}

export interface ResolvedAccess {
	admin: boolean;
	grants: RoleGrant[];
	policy: Policy;
	/** Short description of the person's role(s), e.g. "Editor" or "Author, via Acme". */
	label: string;
	/** The strongest preset among the grants, for code that still thinks in preset roles. */
	preset: Preset | 'admin';
}

const STRENGTH: Preset[] = ['viewer', 'reviewer', 'author', 'editor', 'manager'];

export async function resolveSiteAccess(
	db: Db,
	user: { id: string; role: string },
	siteId: string
): Promise<ResolvedAccess | null> {
	if (user.role === 'owner' || user.role === 'admin') {
		return {
			admin: true,
			grants: [],
			policy: presetPolicy('admin'),
			label: 'Admin',
			preset: 'admin'
		};
	}
	const [direct, viaGroups] = await Promise.all([
		db
			.select({ role: schema.siteMembers.role, roleId: schema.siteMembers.roleId })
			.from(schema.siteMembers)
			.where(and(eq(schema.siteMembers.siteId, siteId), eq(schema.siteMembers.userId, user.id))),
		db
			.select({
				role: schema.siteGroups.role,
				roleId: schema.siteGroups.roleId,
				groupId: schema.groups.id,
				groupName: schema.groups.name
			})
			.from(schema.groupMembers)
			.innerJoin(schema.siteGroups, eq(schema.siteGroups.groupId, schema.groupMembers.groupId))
			.innerJoin(schema.groups, eq(schema.groups.id, schema.groupMembers.groupId))
			.where(and(eq(schema.groupMembers.userId, user.id), eq(schema.siteGroups.siteId, siteId)))
	]);
	const raw = [
		...direct.map((d) => ({ ...d, via: { kind: 'direct' as const } })),
		...viaGroups.map((g) => ({
			role: g.role,
			roleId: g.roleId,
			via: { kind: 'group' as const, id: g.groupId, name: g.groupName }
		}))
	];
	if (!raw.length) return null;

	const roleIds = [...new Set(raw.map((r) => r.roleId).filter((id): id is string => !!id))];
	const custom = roleIds.length
		? await db
				.select()
				.from(schema.roles)
				.where(and(inArray(schema.roles.id, roleIds), eq(schema.roles.siteId, siteId)))
		: [];
	const byId = new Map(custom.map((r) => [r.id, r]));

	const grants: RoleGrant[] = raw.map((r) => {
		const role = r.roleId ? byId.get(r.roleId) : undefined;
		return {
			via: r.via,
			preset: role?.base ?? r.role,
			roleId: role?.id ?? null,
			roleName: role?.name ?? PRESET_INFO[r.role].label
		};
	});
	const policy = mergePolicies(
		grants.map((g) =>
			g.roleId ? normalizePolicy(byId.get(g.roleId)!.policy, g.preset) : presetPolicy(g.preset)
		)
	);
	const label = grants
		.map((g) => (g.via.kind === 'group' ? `${g.roleName}, via ${g.via.name}` : g.roleName))
		.join(' + ');
	const preset = grants.reduce<Preset>(
		(best, g) => (STRENGTH.indexOf(g.preset) > STRENGTH.indexOf(best) ? g.preset : best),
		'viewer'
	);
	return { admin: false, grants, policy, label, preset };
}

/** SQL for the items a rule lets someone see, on the wf_items table. */
export function itemScopeSql(
	r: CollectionRule,
	userId: string,
	purpose: 'view' | 'edit' = 'view'
): SQL | undefined {
	const scopes = purpose === 'edit' ? editScope(r) : r.items;
	if (scopes.some((s) => s.kind === 'all')) return undefined;
	const t = schema.wfItems;
	const clauses = scopes.map((s) => {
		if (s.kind === 'own') return sql`${t.createdBy} = ${userId}`;
		if (s.kind === 'match' && /^[A-Za-z0-9_-]{1,100}$/.test(s.field)) {
			// Matches a single value (text, option, reference) or one entry of a multi-reference.
			return sql`exists (select 1 from json_each(${t.fieldData}, ${`$."${s.field}"`}) where cast(json_each.value as text) = ${s.value})`;
		}
		return sql`0`;
	});
	return clauses.length ? sql`(${sql.join(clauses, sql` or `)})` : sql`0`;
}
