// Custom roles for a site: created from a preset, edited in the role matrix.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, asc, eq, sql } from 'drizzle-orm';
import { siteLocales } from '#lib/server/locales.js';
import { siteShop } from '#lib/server/ecommerce/webflow.js';
import { siteEnterprise } from '#lib/server/enterprise/webflow.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import * as v from 'valibot';
import { newId } from '#lib/server/crypto.js';
import { schema } from '#lib/server/db/index.js';
import { requireSite, requireWithin, type SiteAccess } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { accessChanged, publish } from '#lib/server/realtime.js';
import { topics } from '#lib/realtime/protocol.js';
import {
	MODULES,
	normalizePolicy,
	PRESET_INFO,
	PRESETS,
	presetPolicy,
	type Policy,
	type Preset
} from '#lib/permissions/policy.js';

const db = () => getRequestEvent().locals.db;
const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const Slug = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,100}$/));

const ItemScope = v.variant('kind', [
	v.object({ kind: v.literal('all') }),
	v.object({ kind: v.literal('own') }),
	v.object({ kind: v.literal('match'), field: Slug, value: v.pipe(v.string(), v.maxLength(500)) })
]);
const Rule = v.object({
	access: v.picklist(['none', 'view', 'edit']),
	create: v.boolean(),
	publish: v.boolean(),
	archive: v.boolean(),
	delete: v.boolean(),
	writeMode: v.picklist(['direct', 'approval', 'draft']),
	items: v.pipe(v.array(ItemScope), v.minLength(1), v.maxLength(20)),
	fields: v.record(Slug, v.picklist(['hidden', 'read', 'edit'])),
	maxItems: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(100_000))),
	richText: v.object({ headings: v.boolean(), images: v.boolean(), embeds: v.boolean() })
});
const PolicySchema = v.object({
	// Modules added later (analytics) are optional: a tab opened before them sends none.
	modules: v.object({
		...(Object.fromEntries(MODULES.map((m) => [m, v.boolean()])) as Record<
			(typeof MODULES)[number],
			v.BooleanSchema<undefined>
		>),
		analytics: v.optional(v.boolean())
	}),
	people: v.boolean(),
	roles: v.boolean(),
	sync: v.boolean(),
	publishSite: v.boolean(),
	// Optional: roles saved from a tab opened before this setting existed.
	settings: v.optional(v.boolean(), false),
	// Optional: a tab opened before these settings existed keeps what the role had.
	editPages: v.optional(v.boolean()),
	customCode: v.optional(v.picklist(['none', 'view', 'edit'])),
	siteDomains: v.optional(v.picklist(['all', 'staging']), 'all'),
	// Locale tags, or every language. Optional like `settings`.
	locales: v.optional(
		v.union([
			v.literal('all'),
			v.pipe(
				v.array(v.pipe(v.string(), v.regex(/^[A-Za-z0-9-]{1,35}$/, 'Unknown language.'))),
				v.maxLength(100)
			)
		]),
		'all'
	),
	// Optional like `settings`: without it, the role keeps its preset's Ecommerce rights.
	ecommerce: v.optional(
		v.object({
			products: v.picklist(['none', 'view', 'edit']),
			stock: v.boolean(),
			orders: v.picklist(['none', 'view', 'edit']),
			refunds: v.boolean()
		})
	),
	// Optional, and each right in it too: a tab opened before them keeps what the role had.
	enterprise: v.optional(
		v.object({
			redirects: v.optional(v.picklist(['none', 'view', 'edit'])),
			indexing: v.optional(v.picklist(['none', 'view', 'edit'])),
			activity: v.optional(v.boolean()),
			members: v.optional(v.picklist(['none', 'view', 'edit'])),
			branches: v.optional(v.picklist(['none', 'view', 'edit'])),
			mergeBranches: v.optional(v.boolean())
		})
	),
	cms: v.object({ default: Rule, collections: v.record(Id, Rule) })
});

async function requireRoleManager(siteId: string) {
	const access = await requireSite(siteId);
	if (!access.policy.roles) error(403, 'Only site managers and admins can manage roles.');
	return access;
}

/**
 * Changing or deleting a role changes what everyone holding it may do: someone who isn't an admin
 * may not do it to a role they hold themselves, or to one that allows more than theirs.
 */
function requireChangeable(
	access: SiteAccess,
	role: { id: string; base: Preset; policy: unknown }
) {
	if (access.resolved.admin) return;
	if (access.resolved.grants.some((g) => g.roleId === role.id)) {
		error(403, 'You can’t change a role you hold yourself. Ask an admin.');
	}
	requireWithin(access, normalizePolicy(role.policy, role.base));
}

/** Everyone whose access depends on a role, to tell their open tabs to re-check. */
async function holders(roleId: string) {
	const direct = await db()
		.select({ userId: schema.siteMembers.userId })
		.from(schema.siteMembers)
		.where(eq(schema.siteMembers.roleId, roleId));
	const viaGroups = await db()
		.select({ userId: schema.groupMembers.userId })
		.from(schema.siteGroups)
		.innerJoin(schema.groupMembers, eq(schema.groupMembers.groupId, schema.siteGroups.groupId))
		.where(eq(schema.siteGroups.roleId, roleId));
	return [...new Set([...direct, ...viaGroups].map((r) => r.userId))];
}

async function announce(siteId: string, roleId: string | null, by: string) {
	if (roleId) {
		for (const userId of await holders(roleId)) await accessChanged([`site:${siteId}`], userId);
	}
	await publish(
		`site:${siteId}`,
		[topics.roles(siteId), topics.cms(siteId), topics.siteMembers(siteId)],
		by
	);
}

export const listRoles = query(Id, async (siteId) => {
	const { site } = await requireRoleManager(siteId);
	const custom = await db()
		.select({
			id: schema.roles.id,
			name: schema.roles.name,
			description: schema.roles.description,
			base: schema.roles.base,
			updatedAt: schema.roles.updatedAt,
			people: sql<number>`(select count(*) from ${schema.siteMembers} where ${schema.siteMembers.roleId} = "roles"."id")`,
			groups: sql<number>`(select count(*) from ${schema.siteGroups} where ${schema.siteGroups.roleId} = "roles"."id")`
		})
		.from(schema.roles)
		.where(eq(schema.roles.siteId, siteId))
		.orderBy(asc(schema.roles.name));
	return {
		site: { id: site.id, name: site.name },
		presets: PRESETS.map((p) => ({ key: p, ...PRESET_INFO[p] })),
		custom: custom.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() }))
	};
});

export const getRole = query(v.object({ siteId: Id, roleId: Id }), async ({ siteId, roleId }) => {
	const { site } = await requireRoleManager(siteId);
	const role = await db()
		.select()
		.from(schema.roles)
		.where(and(eq(schema.roles.id, roleId), eq(schema.roles.siteId, siteId)))
		.get();
	if (!role) error(404, 'Role not found.');
	const collections = await db()
		.select({
			id: schema.wfCollections.id,
			displayName: schema.wfCollections.displayName,
			fields: schema.wfCollections.fields
		})
		.from(schema.wfCollections)
		.where(eq(schema.wfCollections.siteId, siteId))
		.orderBy(asc(schema.wfCollections.displayName));
	// The site's languages, for the role's language limits. Without them, the copy we have.
	const locales = await siteLocales(db(), site, () => clientForSite(site)).catch(
		() => site.localesCache ?? []
	);
	return {
		id: role.id,
		name: role.name,
		description: role.description,
		base: role.base,
		policy: normalizePolicy(role.policy, role.base),
		updatedAt: role.updatedAt.toISOString(),
		collections,
		locales: locales.map((l) => ({ tag: l.tag, displayName: l.displayName, primary: l.primary })),
		// Whether the site has a shop, for the role's Ecommerce rights.
		shop: !!(await siteShop(db(), site, () => clientForSite(site)).catch(() => site.shopCache))
			?.enabled,
		// Whether it's on Enterprise, for the role's SEO settings rights.
		enterprise: !!(
			await siteEnterprise(db(), site, () => clientForSite(site)).catch(() => site.enterpriseCache)
		)?.enterprise,
		// Whether the Webflow app is connected to it, for the role's custom code right.
		customCode: !!site.appGrantId
	};
});

export const createRole = command(
	v.object({
		siteId: Id,
		name: v.pipe(v.string(), v.trim(), v.minLength(1, 'Give the role a name.'), v.maxLength(80)),
		base: v.picklist(PRESETS),
		/** Start from a copy of another custom role instead of the preset. */
		copyOf: v.optional(Id)
	}),
	async ({ siteId, name, base, copyOf }) => {
		const access = await requireRoleManager(siteId);
		const { user } = access;
		let policy: Policy = presetPolicy(base);
		let description: string | null = PRESET_INFO[base].description;
		if (copyOf) {
			const source = await db()
				.select()
				.from(schema.roles)
				.where(and(eq(schema.roles.id, copyOf), eq(schema.roles.siteId, siteId)))
				.get();
			if (!source) error(404, 'Role to copy not found.');
			policy = normalizePolicy(source.policy, source.base);
			description = source.description;
			base = source.base;
		}
		requireWithin(access, policy);
		const id = newId();
		await db()
			.insert(schema.roles)
			.values({ id, siteId, name, description, base, policy, createdBy: user.id });
		await audit(db(), {
			actorUserId: user.id,
			action: 'role.create',
			siteId,
			target: id,
			data: { name, base }
		});
		await announce(siteId, null, user.id);
		void listRoles(siteId).refresh();
		return { id };
	}
);

export const updateRole = command(
	v.object({
		siteId: Id,
		roleId: Id,
		name: v.pipe(v.string(), v.trim(), v.minLength(1, 'Give the role a name.'), v.maxLength(80)),
		description: v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(300))),
		policy: PolicySchema
	}),
	async ({ siteId, roleId, name, description, policy }) => {
		const access = await requireRoleManager(siteId);
		const { user } = access;
		const where = and(eq(schema.roles.id, roleId), eq(schema.roles.siteId, siteId));
		const role = await db().select().from(schema.roles).where(where).get();
		if (!role) error(404, 'Role not found.');
		requireChangeable(access, role);
		// A tab opened before Ecommerce, Analytics or Enterprise rights existed sends none (or only
		// some of them): keep what the role had.
		const before = normalizePolicy(role.policy, role.base);
		const stored = normalizePolicy(
			{
				...policy,
				modules: {
					...policy.modules,
					analytics: policy.modules.analytics ?? before.modules.analytics
				},
				editPages: policy.editPages ?? before.editPages,
				customCode: policy.customCode ?? before.customCode,
				ecommerce: policy.ecommerce ?? before.ecommerce,
				enterprise: {
					redirects: policy.enterprise?.redirects ?? before.enterprise.redirects,
					indexing: policy.enterprise?.indexing ?? before.enterprise.indexing,
					activity: policy.enterprise?.activity ?? before.enterprise.activity,
					members: policy.enterprise?.members ?? before.enterprise.members,
					branches: policy.enterprise?.branches ?? before.enterprise.branches,
					mergeBranches: policy.enterprise?.mergeBranches ?? before.enterprise.mergeBranches
				}
			},
			role.base
		);
		requireWithin(access, stored, 'The role as changed');
		await db()
			.update(schema.roles)
			.set({
				name,
				description: description || null,
				policy: stored,
				updatedAt: new Date()
			})
			.where(where);
		await audit(db(), {
			actorUserId: user.id,
			action: 'role.update',
			siteId,
			target: roleId,
			data: { name }
		});
		await announce(siteId, roleId, user.id);
		void listRoles(siteId).refresh();
		void getRole({ siteId, roleId }).refresh();
	}
);

export const deleteRole = command(
	v.object({ siteId: Id, roleId: Id }),
	async ({ siteId, roleId }) => {
		const access = await requireRoleManager(siteId);
		const { user } = access;
		const where = and(eq(schema.roles.id, roleId), eq(schema.roles.siteId, siteId));
		const role = await db().select().from(schema.roles).where(where).get();
		if (!role) error(404, 'Role not found.');
		requireChangeable(access, role);
		// Its holders get the preset it was based on, which may allow more than the role did.
		requireWithin(
			access,
			presetPolicy(role.base),
			`Deleting it gives its holders the ${PRESET_INFO[role.base].label} preset, which`
		);
		const affected = await holders(roleId);
		// People and groups with this role fall back to the preset it was based on.
		await db().batch([
			db()
				.update(schema.siteMembers)
				.set({ roleId: null })
				.where(eq(schema.siteMembers.roleId, roleId)),
			db()
				.update(schema.siteGroups)
				.set({ roleId: null })
				.where(eq(schema.siteGroups.roleId, roleId)),
			db().delete(schema.roles).where(where)
		]);
		await audit(db(), {
			actorUserId: user.id,
			action: 'role.delete',
			siteId,
			target: roleId,
			data: { name: role.name }
		});
		for (const userId of affected) await accessChanged([`site:${siteId}`], userId);
		await announce(siteId, null, user.id);
		void listRoles(siteId).refresh();
		return { fallback: PRESET_INFO[role.base].label };
	}
);
