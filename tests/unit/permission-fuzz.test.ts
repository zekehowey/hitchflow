// Fuzz tests for the permission engine. Random roles (as saved, through normalizePolicy) are
// combined the way a person's roles on a site are (mergePolicies), and every decision the
// combined policy makes is checked against the roles one by one:
//
// - never more: anything the combined policy allows, one of the roles allows on its own (for a
//   change: all of it, on that item, in that language);
// - never less, for changes: anything one role allows, the combined policy allows too, so giving
//   someone another role never takes a right away.
//
// The oracle below re-implements what a change needs from the rule that allows it, using only the
// engine's single-role primitives (fieldMode, canCms, canWriteLocale), so a mistake in how rules
// are combined can't hide behind itself. Runs are seeded: a failure prints the seed to replay.
import { describe, expect, it } from 'vitest';
import {
	canCms,
	canWriteLocale,
	collectionRights,
	collectionRule,
	cmsPolicy,
	editScope,
	emptyPolicy,
	fieldMode,
	grantsFor,
	itemFieldModes,
	itemInScope,
	mayApprove,
	mergePolicies,
	normalizePolicy,
	policyCovers,
	presetPolicy,
	PRESETS,
	productPolicy,
	type Access,
	type CollectionRule,
	type FieldMode,
	type ItemScope,
	type Policy,
	type Preset,
	type RequestKind,
	type ScopedItem
} from '../../src/lib/permissions/policy';
import { and, eq } from 'drizzle-orm';
import * as schema from '../../src/lib/server/db/schema';
import { itemScopeSql } from '../../src/lib/server/permissions';
import { database } from './cms-fixture';
import {
	assignableDeploymentRoles,
	canChangeDeploymentRole,
	canManageUser,
	type DeploymentRole
} from '../../src/lib/access';

// ------------------------------------------------------------------ random generation

function random(seed: number) {
	let a = seed >>> 0;
	const next = () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	return {
		next,
		bool: (p = 0.5) => next() < p,
		int: (n: number) => Math.floor(next() * n),
		pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)],
		some: <T>(xs: readonly T[], p = 0.5): T[] => xs.filter(() => next() < p)
	};
}
type Rng = ReturnType<typeof random>;

const ME = 'me';
const COLLECTIONS = ['c1', 'c2', 'c3'] as const;
const SLUGS = ['name', 'title', 'body', 'price', 'secret'] as const;
const TAGS = ['en', 'fr', 'de'] as const; // en is the primary language
const ACCESS: Access[] = ['none', 'view', 'edit'];
const KINDS: RequestKind[] = ['edit', 'create', 'publish', 'unpublish', 'archive', 'delete'];

/** Items of every shape a scope tells apart. */
const ITEMS: ScopedItem[] = [];
for (const createdBy of [ME, 'someone', null]) {
	for (const category of ['x', 'y', 'z', ['x', 'y'], undefined]) {
		ITEMS.push({ createdBy, fieldData: category === undefined ? {} : { category } });
	}
}

function scopes(r: Rng): ItemScope[] {
	const one = (): ItemScope =>
		r.pick<ItemScope>([
			{ kind: 'all' },
			{ kind: 'own' },
			{ kind: 'match', field: 'category', value: 'x' },
			{ kind: 'match', field: 'category', value: 'y' }
		]);
	return r.bool(0.7) ? [one()] : [one(), one()];
}

function rawRule(r: Rng): Partial<CollectionRule> {
	return {
		access: r.pick(ACCESS),
		create: r.bool(),
		publish: r.bool(),
		archive: r.bool(),
		delete: r.bool(),
		writeMode: r.pick(['direct', 'approval', 'draft'] as const),
		items: scopes(r),
		fields: Object.fromEntries(
			r.some(SLUGS, 0.4).map((s) => [s, r.pick(['hidden', 'read', 'edit'] as const)])
		),
		maxItems: r.bool(0.7) ? null : r.int(4),
		richText: { headings: r.bool(), images: r.bool(), embeds: r.bool() }
	};
}

/** A role as saved: random settings read back the way stored roles are. */
function randomPolicy(r: Rng): Policy {
	const base = r.pick(PRESETS);
	if (r.bool(0.15)) return presetPolicy(base);
	const raw = {
		modules: {
			cms: r.bool(0.85),
			assets: r.bool(),
			pages: r.bool(),
			forms: r.bool(),
			review: r.bool(),
			analytics: r.bool()
		},
		people: r.bool(0.2),
		roles: r.bool(0.2),
		sync: r.bool(),
		publishSite: r.bool(),
		settings: r.bool(),
		editPages: r.bool(),
		customCode: r.pick(ACCESS),
		siteDomains: r.pick(['all', 'staging'] as const),
		locales: r.bool(0.4) ? 'all' : r.some(TAGS),
		ecommerce: {
			products: r.pick(ACCESS),
			stock: r.bool(),
			orders: r.pick(ACCESS),
			refunds: r.bool()
		},
		enterprise: {
			redirects: r.pick(ACCESS),
			indexing: r.pick(ACCESS),
			activity: r.bool(),
			members: r.pick(ACCESS),
			branches: r.pick(ACCESS),
			mergeBranches: r.bool()
		},
		cms: {
			default: rawRule(r),
			collections: Object.fromEntries(
				r.some(['c1', 'c2'] as const, 0.6).map((c) => [c, rawRule(r)])
			)
		}
	};
	return normalizePolicy(raw, base as Preset);
}

// ------------------------------------------------------------------ the oracle

interface Change {
	collection: string;
	/** The item changed; null when creating one. */
	item: ScopedItem | null;
	action: 'save' | 'create' | 'publish' | 'archive' | 'delete';
	/** How it lands: live, as a draft, or as a request for approval. */
	how: 'live' | 'draft' | 'ask';
	fields: string[];
	rich: ('headings' | 'images' | 'embeds')[];
	locale: string;
	/** Items this person created already (for creation limits). */
	created: number;
}

/** Whether a single role (no combining) allows the whole change. */
function oneRoleAllows(p: Policy, c: Change): boolean {
	if (!p.modules.cms) return false;
	const r = collectionRule(p, c.collection);
	if (r.access !== 'edit') return false;
	if (c.item && !itemInScope(editScope(r), c.item, ME)) return false;
	if (!c.fields.every((s) => fieldMode(r, s) === 'edit')) return false;
	if (!c.rich.every((k) => r.richText[k])) return false;
	if (!canWriteLocale(cmsPolicy(p, c.collection), c.locale)) return false;
	const asks = r.writeMode === 'approval';
	if (c.how === 'ask') {
		if (!asks) return false;
		return c.action === 'save' || r[c.action];
	}
	if (asks) return false;
	if (c.how === 'live' && r.writeMode !== 'direct') return false;
	switch (c.action) {
		case 'save':
			return true;
		case 'create':
			return r.create && (r.maxItems === null || c.created < r.maxItems);
		case 'publish':
			return canCms(p, 'publish', c.collection).ok;
		case 'archive':
		case 'delete':
			return r[c.action];
	}
}

/** What the server does with a combined policy: the change must fit one of its ways in. */
function combinedAllows(m: Policy, c: Change): boolean {
	return grantsFor(m, c.collection).some((p) => oneRoleAllows(p, c));
}

function randomChange(r: Rng): Change {
	const action = r.pick(['save', 'create', 'publish', 'archive', 'delete'] as const);
	return {
		collection: r.pick(COLLECTIONS),
		item: action === 'create' ? null : r.pick(ITEMS),
		action,
		how: action === 'publish' ? 'live' : r.pick(['live', 'draft', 'ask'] as const),
		fields: action === 'save' || action === 'create' ? r.some(SLUGS, 0.3) : [],
		rich:
			action === 'save' || action === 'create'
				? r.some(['headings', 'images', 'embeds'] as const, 0.3)
				: [],
		locale: r.pick(TAGS),
		created: r.int(4)
	};
}

/** The rights that matter (reasons and the settings of a role that can't edit aside). */
const rightsOf = (p: Policy, c: string) => {
	const { why: _, writeMode, richText, ...rights } = collectionRights(p, c);
	return rights.edit ? { ...rights, writeMode, richText } : rights;
};

const sees = (p: Policy, c: string, item: ScopedItem) => {
	const r = collectionRule(p, c);
	return p.modules.cms && r.access !== 'none' && itemInScope(r.items, item, ME);
};

// ------------------------------------------------------------------ the properties

const RUNS = 1500;
const CHANGES = 60;

function forEachRun(name: string, body: (r: Rng, roles: Policy[], seed: number) => void) {
	for (let seed = 1; seed <= RUNS; seed++) {
		const r = random(seed);
		const roles = Array.from({ length: 1 + r.int(3) }, () => randomPolicy(r));
		try {
			body(r, roles, seed);
		} catch (e) {
			throw new Error(`${name}: seed ${seed}: ${(e as Error).message}`, { cause: e });
		}
	}
}

describe('combining roles (fuzzed)', () => {
	it('never allows a change no single role allows, and allows every change one does', () => {
		let allowed = 0;
		forEachRun('changes', (r, roles) => {
			const merged = mergePolicies(roles);
			for (let i = 0; i < CHANGES; i++) {
				const c = randomChange(r);
				const alone = roles.some((p) => oneRoleAllows(p, c));
				const together = combinedAllows(merged, c);
				if (alone) allowed++;
				if (together !== alone) {
					throw new Error(
						`${together ? 'allowed' : 'refused'} ${JSON.stringify(c)} that the roles ${alone ? 'allow' : "don't allow"}`
					);
				}
			}
		});
		// The runs exercise both outcomes, not only refusals.
		expect(allowed).toBeGreaterThan(RUNS);
	});

	it('shows items and fields only where one role does', () => {
		forEachRun('reads', (_r, roles) => {
			const merged = mergePolicies(roles);
			for (const c of COLLECTIONS) {
				for (const item of ITEMS) {
					const alone = roles.some((p) => sees(p, c, item));
					expect(sees(merged, c, item)).toBe(alone);
					if (!alone) continue;
					// The item page: each field as the roles that see this item allow it.
					const modes = itemFieldModes(merged, c, [...SLUGS], item, ME);
					for (const slug of SLUGS) {
						const shown = roles.some(
							(p) => sees(p, c, item) && fieldMode(collectionRule(p, c), slug) !== 'hidden'
						);
						expect(modes[slug] !== 'hidden', `${c} ${slug} shown`).toBe(shown);
						const editable = roles.some(
							(p) =>
								p.modules.cms &&
								collectionRule(p, c).access === 'edit' &&
								itemInScope(collectionRule(p, c).items, item, ME) &&
								fieldMode(collectionRule(p, c), slug) === 'edit'
						);
						expect(modes[slug] === 'edit', `${c} ${slug} editable`).toBe(editable);
					}
					// Lists show a field for every item seen only if a role reaching all of them does.
					for (const slug of SLUGS) {
						if (fieldMode(collectionRule(merged, c), slug) === 'hidden') continue;
						expect(
							roles.some(
								(p) => sees(p, c, item) && fieldMode(collectionRule(p, c), slug) !== 'hidden'
							),
							`${c} ${slug} listed`
						).toBe(true);
					}
				}
			}
		});
	});

	it('lets someone approve only what one of their roles could do itself', () => {
		forEachRun('approvals', (r, roles) => {
			const merged = mergePolicies(roles);
			for (let i = 0; i < CHANGES; i++) {
				const c = r.pick(COLLECTIONS);
				const kind = r.pick(KINDS);
				const fields = r.some(SLUGS, 0.3);
				const item = r.pick(ITEMS);
				const tag = r.pick(TAGS);
				const can = (p: Policy) =>
					mayApprove(p, kind, c, fields) &&
					itemInScope(editScope(collectionRule(p, c)), item, ME) &&
					canWriteLocale(cmsPolicy(p, c), tag);
				expect(grantsFor(merged, c).some(can)).toBe(roles.some(can));
			}
		});
	});

	it('combines the other rights as a plain union, and nothing more', () => {
		forEachRun('site rights', (_r, roles) => {
			const m = mergePolicies(roles);
			const any = (f: (p: Policy) => boolean) => roles.some(f);
			for (const mod of ['cms', 'assets', 'pages', 'forms', 'review', 'analytics'] as const) {
				expect(m.modules[mod]).toBe(any((p) => p.modules[mod]));
			}
			for (const key of ['people', 'roles', 'sync', 'publishSite', 'settings'] as const) {
				expect(m[key]).toBe(any((p) => p[key]));
			}
			expect(m.publishSite && m.siteDomains === 'all').toBe(
				any((p) => p.publishSite && p.siteDomains === 'all')
			);
			const level = (a: Access) => ACCESS.indexOf(a);
			const atLeast = (f: (p: Policy) => Access, a: Access) => level(f(m)) >= level(a);
			for (const a of ACCESS) {
				expect(atLeast((p) => p.customCode, a)).toBe(any((p) => level(p.customCode) >= level(a)));
				for (const key of ['products', 'orders'] as const) {
					expect(atLeast((p) => p.ecommerce[key], a)).toBe(
						any((p) => level(p.ecommerce[key]) >= level(a))
					);
				}
				for (const key of ['redirects', 'indexing', 'members', 'branches'] as const) {
					expect(atLeast((p) => p.enterprise[key], a)).toBe(
						any((p) => level(p.enterprise[key]) >= level(a))
					);
				}
			}
			expect(m.ecommerce.products !== 'none' && m.ecommerce.stock).toBe(
				any((p) => p.ecommerce.products !== 'none' && p.ecommerce.stock)
			);
			expect(m.ecommerce.orders !== 'none' && m.ecommerce.refunds).toBe(
				any((p) => p.ecommerce.orders !== 'none' && p.ecommerce.refunds)
			);
			expect(m.enterprise.activity).toBe(any((p) => p.enterprise.activity));
			expect(m.enterprise.branches !== 'none' && m.enterprise.mergeBranches).toBe(
				any((p) => p.enterprise.branches !== 'none' && p.enterprise.mergeBranches)
			);
			// Languages, per kind of content.
			for (const tag of TAGS) {
				expect(m.modules.pages && m.editPages && canWriteLocale(m, tag)).toBe(
					any((p) => p.modules.pages && p.editPages && canWriteLocale(p, tag))
				);
				expect(m.ecommerce.products === 'edit' && canWriteLocale(productPolicy(m), tag)).toBe(
					any((p) => p.ecommerce.products === 'edit' && canWriteLocale(p, tag))
				);
			}
		});
	});

	it('gives the same answers whatever order the roles come in', () => {
		forEachRun('order', (r, roles) => {
			const a = mergePolicies(roles);
			const b = mergePolicies([...roles].reverse());
			for (let i = 0; i < CHANGES; i++) {
				const c = randomChange(r);
				expect(combinedAllows(b, c)).toBe(combinedAllows(a, c));
			}
			for (const c of COLLECTIONS) {
				expect(rightsOf(b, c)).toEqual(rightsOf(a, c));
				expect(collectionRule(b, c).items.length).toBe(collectionRule(a, c).items.length);
			}
		});
	});

	it('offers in the UI exactly the actions one role allows', () => {
		forEachRun('rights', (_r, roles) => {
			const m = mergePolicies(roles);
			for (const c of COLLECTIONS) {
				const rights = collectionRights(m, c);
				for (const a of ['view', 'edit', 'create', 'publish', 'archive', 'delete'] as const) {
					expect(rights[a], `${c} ${a}`).toBe(roles.some((p) => canCms(p, a, c).ok));
				}
			}
		});
	});

	it('keeps a single role exactly as it is', () => {
		forEachRun('single', (r, roles) => {
			const p = roles[0];
			for (const m of [
				mergePolicies([p]),
				mergePolicies([p, p]),
				mergePolicies([p, emptyPolicy()])
			]) {
				for (let i = 0; i < CHANGES; i++) {
					const c = randomChange(r);
					expect(combinedAllows(m, c)).toBe(oneRoleAllows(p, c));
				}
				for (const c of COLLECTIONS) {
					expect(rightsOf(m, c)).toEqual(rightsOf(p, c));
					for (const slug of SLUGS) {
						expect(fieldMode(collectionRule(m, c), slug)).toBe(
							p.modules.cms ? fieldMode(collectionRule(p, c), slug) : 'hidden'
						);
					}
				}
			}
		});
	});
});

describe('preset combinations', () => {
	it('a viewer who is also an author sees everything and changes only their own drafts', () => {
		const m = mergePolicies([presetPolicy('viewer'), presetPolicy('author')]);
		const mine = { createdBy: ME, fieldData: {} };
		const theirs = { createdBy: 'someone', fieldData: {} };
		const save = (item: ScopedItem, how: Change['how']): Change => ({
			collection: 'c1',
			item,
			action: 'save',
			how,
			fields: ['title'],
			rich: [],
			locale: 'en',
			created: 0
		});
		expect(sees(m, 'c1', theirs)).toBe(true);
		expect(combinedAllows(m, save(mine, 'draft'))).toBe(true);
		expect(combinedAllows(m, save(mine, 'live'))).toBe(false);
		expect(combinedAllows(m, save(theirs, 'draft'))).toBe(false);
		expect(itemFieldModes(m, 'c1', ['title'], theirs, ME).title).toBe('read');
		expect(itemFieldModes(m, 'c1', ['title'], mine, ME).title).toBe('edit');
	});

	it('a translator who is also a viewer still changes only their language', () => {
		const translator = { ...presetPolicy('editor'), locales: ['fr'] };
		const m = mergePolicies([translator, presetPolicy('viewer')]);
		expect(canWriteLocale(cmsPolicy(m, 'c1'), 'fr')).toBe(true);
		expect(canWriteLocale(cmsPolicy(m, 'c1'), 'en')).toBe(false);
		// Viewers can't change pages, so they add no language there either.
		expect(m.editPages && canWriteLocale(m, 'en')).toBe(false);
	});

	it('viewers read pages without changing them; editors and managers change them', () => {
		expect(presetPolicy('viewer').editPages).toBe(false);
		expect(presetPolicy('editor').editPages).toBe(true);
		expect(presetPolicy('manager').editPages).toBe(true);
		// Custom roles saved before the setting existed take their preset's.
		const { editPages: _, ...old } = presetPolicy('viewer');
		expect(normalizePolicy(old, 'viewer').editPages).toBe(false);
		expect(normalizePolicy({ ...old, modules: { ...old.modules } }, 'editor').editPages).toBe(true);
	});

	it('every pair of presets combines to their union', () => {
		const r = random(7);
		for (const a of PRESETS) {
			for (const b of PRESETS) {
				const m = mergePolicies([presetPolicy(a), presetPolicy(b)]);
				for (let i = 0; i < 400; i++) {
					const c = randomChange(r);
					const alone = [a, b].some((p) => oneRoleAllows(presetPolicy(p), c));
					expect(combinedAllows(m, c), `${a}+${b} ${JSON.stringify(c)}`).toBe(alone);
				}
			}
		}
	});
});

describe('reading saved roles (fuzzed)', () => {
	const junk = (r: Rng, depth = 0): unknown => {
		const kinds = depth > 2 ? 5 : 7;
		switch (r.int(kinds)) {
			case 0:
				return null;
			case 1:
				return r.pick(['all', 'edit', 'view', 'none', 'own', 'x', '', 'direct']);
			case 2:
				return r.int(5) - 1;
			case 3:
				return r.bool();
			case 4:
				return undefined;
			case 5:
				return Array.from({ length: r.int(3) }, () => junk(r, depth + 1));
			default:
				return Object.fromEntries(
					r
						.some([
							'modules',
							'cms',
							'default',
							'collections',
							'access',
							'items',
							'fields',
							'richText',
							'locales',
							'ecommerce',
							'enterprise',
							'customCode',
							'editPages',
							'grants',
							'editItems',
							'c1'
						])
						.map((k) => [k, junk(r, depth + 1)])
				);
		}
	};

	it('never fails on damaged data, and reading twice changes nothing', () => {
		for (let seed = 1; seed <= 3000; seed++) {
			const r = random(seed);
			const raw = r.bool(0.5) ? junk(r) : { ...randomPolicy(r), ...(junk(r) as object) };
			const base = r.pick(PRESETS);
			let once: Policy;
			try {
				once = normalizePolicy(raw, base);
			} catch (e) {
				throw new Error(`seed ${seed}: ${(e as Error).message}`, { cause: e });
			}
			expect(normalizePolicy(once, base), `seed ${seed}`).toEqual(once);
			// Combined-only extras never survive into a saved role.
			for (const rule of [once.cms.default, ...Object.values(once.cms.collections)]) {
				expect(rule.grants).toBeUndefined();
				expect(rule.editItems).toBeUndefined();
				expect(rule.locales).toBeUndefined();
			}
			expect(() => mergePolicies([once, randomPolicy(r)])).not.toThrow();
		}
	});

	it('keeps presets as they are', () => {
		for (const p of PRESETS) expect(normalizePolicy(presetPolicy(p), p)).toEqual(presetPolicy(p));
	});
});

describe('item scopes in the database and in memory', () => {
	it('reach the same items', async () => {
		const { sqlite, db } = database();
		sqlite.exec('PRAGMA foreign_keys = OFF');
		const VALUES: unknown[] = [
			'x',
			'y',
			'1',
			'0',
			'true',
			5,
			1,
			0,
			true,
			false,
			null,
			['x', 'z'],
			[1, 'y'],
			{ url: 'x' },
			''
		];
		const r = random(3);
		const items = Array.from({ length: 120 }, (_, i) => ({
			id: `item_${i}`,
			createdBy: r.pick([ME, 'someone', null]),
			fieldData: Object.fromEntries(
				r.some(['category', 'tag'] as const, 0.7).map((f) => [f, r.pick(VALUES)])
			)
		}));
		for (const item of items) {
			await db.insert(schema.wfItems).values({
				collectionId: 'c1',
				id: item.id,
				siteId: 's',
				name: item.id,
				slug: item.id,
				fieldData: item.fieldData,
				isDraft: false,
				isArchived: false,
				syncedAt: new Date(),
				createdBy: item.createdBy
			});
		}
		const t = schema.wfItems;
		for (let i = 0; i < 200; i++) {
			const scope = (): ItemScope =>
				r.pick<ItemScope>([
					{ kind: 'all' },
					{ kind: 'own' },
					{
						kind: 'match',
						field: r.pick(['category', 'tag', 'bad field']),
						value: r.pick(['x', 'y', 'z', '1', '0', 'true', '5', ''])
					}
				]);
			const tested = Array.from({ length: 1 + r.int(2) }, scope);
			const viewRule = { ...collectionRule(emptyPolicy(), 'c1'), items: tested };
			const where = itemScopeSql(viewRule, ME);
			const rows = await db
				.select({ id: t.id })
				.from(t)
				.where(and(eq(t.collectionId, 'c1'), ...(where ? [where] : [])));
			const inDb = new Set(rows.map((x) => x.id));
			for (const item of items) {
				expect(
					itemInScope(tested, item, ME),
					`${JSON.stringify(tested)} ${JSON.stringify(item)}`
				).toBe(inDb.has(item.id));
			}
		}
	});
});

/** A copy of a role with some of its rights taken away, read back as a saved role. */
function narrow(r: Rng, p: Policy): Policy {
	const lower = <T>(order: readonly T[], a: T): T =>
		r.bool(0.3) ? order[Math.max(0, order.indexOf(a) - 1)] : a;
	const off = (b: boolean) => b && !r.bool(0.3);
	const MODES: FieldMode[] = ['hidden', 'read', 'edit'];
	const narrowRule = (x: CollectionRule): CollectionRule => ({
		...x,
		access: lower(ACCESS, x.access),
		create: off(x.create),
		publish: off(x.publish),
		archive: off(x.archive),
		delete: off(x.delete),
		writeMode:
			x.writeMode === 'direct' && r.bool(0.2) ? r.pick(['draft', 'approval']) : x.writeMode,
		items:
			x.items.some((s) => s.kind === 'all') && r.bool(0.3)
				? [{ kind: 'own' }]
				: x.items.length > 1 && r.bool(0.3)
					? [x.items[0]]
					: x.items,
		fields: Object.fromEntries(
			SLUGS.map((s) => [s, r.bool(0.3) ? lower(MODES, fieldMode(x, s)) : fieldMode(x, s)])
		),
		maxItems:
			x.maxItems === null
				? r.bool(0.2)
					? 2
					: null
				: r.bool(0.3)
					? Math.max(0, x.maxItems - 1)
					: x.maxItems,
		richText: {
			headings: off(x.richText.headings),
			images: off(x.richText.images),
			embeds: off(x.richText.embeds)
		}
	});
	const raw: Policy = {
		modules: Object.fromEntries(
			Object.entries(p.modules).map(([k, on]) => [k, off(on)])
		) as Policy['modules'],
		people: off(p.people),
		roles: off(p.roles),
		sync: off(p.sync),
		publishSite: off(p.publishSite),
		settings: off(p.settings),
		editPages: off(p.editPages),
		customCode: lower(ACCESS, p.customCode),
		siteDomains: p.siteDomains === 'all' && r.bool(0.3) ? 'staging' : p.siteDomains,
		locales:
			p.locales === 'all'
				? r.bool(0.3)
					? ['fr']
					: 'all'
				: r.bool(0.3)
					? p.locales.slice(1)
					: p.locales,
		ecommerce: {
			products: lower(ACCESS, p.ecommerce.products),
			stock: off(p.ecommerce.stock),
			orders: lower(ACCESS, p.ecommerce.orders),
			refunds: off(p.ecommerce.refunds)
		},
		enterprise: {
			redirects: lower(ACCESS, p.enterprise.redirects),
			indexing: lower(ACCESS, p.enterprise.indexing),
			activity: off(p.enterprise.activity),
			members: lower(ACCESS, p.enterprise.members),
			branches: lower(ACCESS, p.enterprise.branches),
			mergeBranches: off(p.enterprise.mergeBranches)
		},
		cms: {
			default: narrowRule(p.cms.default),
			collections: Object.fromEntries(
				Object.entries(p.cms.collections).map(([c, x]) => [c, narrowRule(x)])
			)
		}
	};
	return normalizePolicy(raw, 'viewer');
}

/** A copy of a role with one setting picked at random again: often just over the line. */
function nudge(r: Rng, p: Policy): Policy {
	const raw = structuredClone(p);
	const ids = ['default', ...Object.keys(raw.cms.collections)];
	const id = r.pick(ids);
	const x = id === 'default' ? raw.cms.default : raw.cms.collections[id];
	const fresh = rawRule(r);
	switch (r.int(7)) {
		case 0:
			raw.locales = r.bool(0.4) ? 'all' : r.some(TAGS);
			break;
		case 1:
			x.writeMode = fresh.writeMode!;
			break;
		case 2:
			x.items = fresh.items!;
			break;
		case 3:
			x.fields = { ...x.fields, [r.pick(SLUGS)]: r.pick(['hidden', 'read', 'edit'] as const) };
			break;
		case 4:
			x.maxItems = fresh.maxItems!;
			break;
		case 5:
			x[r.pick(['create', 'publish', 'archive', 'delete'] as const)] = true;
			x.richText = fresh.richText!;
			break;
		default:
			x.access = fresh.access!;
	}
	return normalizePolicy(raw, 'viewer');
}

/** Everything outside the CMS a policy lets someone do, as plain values. */
function siteRights(m: Policy) {
	const e = m.enterprise;
	return {
		modules: m.modules,
		flags: [m.people, m.roles, m.sync, m.publishSite, m.settings],
		anyDomain: m.publishSite && m.siteDomains === 'all',
		customCode: m.customCode,
		shop: [m.ecommerce.products, m.ecommerce.orders],
		stock: m.ecommerce.products !== 'none' && m.ecommerce.stock,
		refunds: m.ecommerce.orders !== 'none' && m.ecommerce.refunds,
		enterprise: [e.redirects, e.indexing, e.members, e.branches, e.activity],
		merge: e.branches !== 'none' && e.mergeBranches,
		pages: TAGS.map((tag) => m.modules.pages && m.editPages && canWriteLocale(m, tag)),
		products: TAGS.map(
			(tag) => m.ecommerce.products === 'edit' && canWriteLocale(productPolicy(m), tag)
		)
	};
}

describe('giving roles within your own rights (fuzzed)', () => {
	it('accepts every role someone holds, and any narrower copy of one', () => {
		forEachRun('covers own', (r, roles) => {
			const m = mergePolicies(roles);
			for (const p of roles) {
				expect(policyCovers(m, p)).toBe(true);
				expect(policyCovers(p, p)).toBe(true);
				expect(policyCovers(m, narrow(r, p))).toBe(true);
				expect(policyCovers(presetPolicy('manager'), p)).toBe(true);
			}
		});
	});

	it('accepts only roles that add nothing to the giver’s rights', () => {
		let covered = 0;
		forEachRun('covers sound', (r, roles) => {
			const m = mergePolicies(roles);
			const near = narrow(r, r.pick(roles));
			const candidates = [randomPolicy(r), near, nudge(r, near), nudge(r, r.pick(roles))];
			for (const c of candidates) {
				if (!policyCovers(m, c)) continue;
				covered++;
				const both = mergePolicies([...roles, c]);
				expect(siteRights(both)).toEqual(siteRights(m));
				for (let i = 0; i < CHANGES * 5; i++) {
					const ch = randomChange(r);
					if (!combinedAllows(both, ch)) continue;
					// Asking for approval is less than making the change: a role that may make it
					// directly covers one that may only ask (whose requests a reviewer decides, past
					// any creation limit).
					const direct = { ...ch, how: 'live' as const, created: 0 };
					expect(combinedAllows(m, ch) || (ch.how === 'ask' && combinedAllows(m, direct))).toBe(
						true
					);
				}
				for (const col of COLLECTIONS) {
					for (const item of ITEMS) {
						expect(sees(both, col, item)).toBe(sees(m, col, item));
						if (!sees(m, col, item)) continue;
						const shown = (p: Policy) =>
							Object.entries(itemFieldModes(p, col, [...SLUGS], item, ME))
								.filter(([, mode]) => mode !== 'hidden')
								.map(([slug]) => slug);
						expect(shown(both)).toEqual(shown(m));
					}
				}
			}
		});
		expect(covered).toBeGreaterThan(RUNS);
	});

	it('refuses roles with more than the giver has', () => {
		expect(policyCovers(presetPolicy('editor'), presetPolicy('manager'))).toBe(false);
		expect(policyCovers(presetPolicy('author'), presetPolicy('editor'))).toBe(false);
		expect(policyCovers(presetPolicy('viewer'), presetPolicy('reviewer'))).toBe(true);
		expect(policyCovers(presetPolicy('reviewer'), presetPolicy('viewer'))).toBe(false);
		const restricted = normalizePolicy(
			{
				...presetPolicy('manager'),
				ecommerce: { products: 'edit', stock: true, orders: 'none', refunds: false }
			},
			'manager'
		);
		expect(policyCovers(restricted, presetPolicy('manager'))).toBe(false);
		expect(policyCovers(restricted, presetPolicy('editor'))).toBe(true);
		// CMS limits, languages, items and how changes land.
		const author = presetPolicy('author');
		const withRule = (
			p: Policy,
			over: Partial<CollectionRule>,
			locales: Policy['locales'] = 'all'
		) =>
			normalizePolicy(
				{ ...p, locales, cms: { default: { ...p.cms.default, ...over }, collections: {} } },
				'author'
			);
		expect(policyCovers(withRule(author, { maxItems: 2 }), author)).toBe(false);
		expect(policyCovers(author, withRule(author, { maxItems: 2 }))).toBe(true);
		expect(policyCovers(withRule(author, {}, ['fr']), author)).toBe(false);
		expect(policyCovers(author, withRule(author, {}, ['fr']))).toBe(true);
		expect(policyCovers(author, withRule(author, { items: [{ kind: 'all' }] }))).toBe(false);
		expect(policyCovers(author, withRule(author, { writeMode: 'approval' }))).toBe(false);
		expect(
			policyCovers(
				withRule(author, { writeMode: 'direct' }),
				withRule(author, { writeMode: 'approval' })
			)
		).toBe(true);
		expect(policyCovers(author, withRule(author, { fields: { secret: 'hidden' } }))).toBe(true);
		expect(policyCovers(withRule(author, { fields: { secret: 'read' } }), author)).toBe(false);
	});
});

describe('who may manage whom (fuzzed)', () => {
	const ROLES: DeploymentRole[] = ['owner', 'admin', 'member'];
	it('nobody changes themselves, admins never touch owners, and an owner always remains', () => {
		const r = random(11);
		for (let i = 0; i < 5000; i++) {
			const actor = { id: r.pick(['a', 'b']), role: r.pick(ROLES) };
			const target = { id: r.pick(['a', 'b']), role: r.pick(ROLES) };
			const next = r.pick(ROLES);
			const owners = r.int(3) + (target.role === 'owner' ? 1 : 0);
			const ok = canChangeDeploymentRole(actor, target, next, owners);
			if (actor.id === target.id) expect(ok).toBe(false);
			if (actor.role !== 'owner' && target.role === 'owner') expect(ok).toBe(false);
			if (actor.role === 'member') expect(canManageUser(actor, target)).toBe(false);
			if (ok) {
				expect(assignableDeploymentRoles(actor.role)).toContain(next);
				expect(target.role === 'owner' && next !== 'owner' && owners <= 1).toBe(false);
			}
		}
	});
});
