// The permission model, shared by server checks and the UI (which only hides what the server
// would refuse anyway). Pure functions, no I/O.
//
// A role is a policy: which modules someone may use, what they may do on the site, and, per CMS
// collection, what they may see and do down to single fields and items. A person can hold several
// roles on a site (directly and through groups); their effective policy is the union: anything any
// of their roles allows is allowed. To restrict someone, give them a narrower role.

import { decodeForCheck, HANDLER, scriptAddress } from '#lib/html-safety.js';

export type Access = 'none' | 'view' | 'edit';
export type FieldMode = 'hidden' | 'read' | 'edit';
/** direct: save and publish freely; approval: changes wait for a reviewer; draft: drafts only. */
export type WriteMode = 'direct' | 'approval' | 'draft';

export type ItemScope =
	| { kind: 'all' }
	/** Items this person created in Hitchflow. */
	| { kind: 'own' }
	/** Items whose field equals a value (an option id, a referenced item id, or text). */
	| { kind: 'match'; field: string; value: string };

export interface RichTextRules {
	headings: boolean;
	images: boolean;
	embeds: boolean;
}

export interface CollectionRule {
	access: Access;
	create: boolean;
	publish: boolean;
	archive: boolean;
	delete: boolean;
	writeMode: WriteMode;
	/** Which items are visible and editable. Several scopes combine with OR. */
	items: ItemScope[];
	/** Per field slug; fields not listed follow the collection's access. */
	fields: Record<string, FieldMode>;
	/** Most items this person may create in the collection; null for no limit. */
	maxItems: number | null;
	richText: RichTextRules;
	/**
	 * Only on a person's combined rule (see `combineRules`), never on a saved role. The items they
	 * may change, when fewer than the items they may see: a viewer who is also an author sees
	 * every item and changes their own.
	 */
	editItems?: ItemScope[];
	/**
	 * Only on a person's combined rule: the languages they may change this collection in, from
	 * the roles that let them change it (the policy's `locales` may come from other roles).
	 */
	locales?: 'all' | string[];
	/**
	 * Only on a person's combined rule, when more than one of their roles can change items here:
	 * each role's own rule and languages. A change is allowed when one of them allows all of it
	 * (see `grantsFor`), so roles add up without one role's rights spilling onto another's items.
	 */
	grants?: Grant[];
}

/** One role's rule for a collection, with the languages that role may change content in. */
export interface Grant {
	rule: CollectionRule;
	locales: 'all' | string[];
}

export const MODULES = ['cms', 'assets', 'pages', 'forms', 'review', 'analytics'] as const;
export type Module = (typeof MODULES)[number];

/**
 * Webflow Ecommerce. Products: see them (view) or change them, their prices and their variants
 * (edit). Stock: change inventory levels. Orders hold customers' names and addresses: see them
 * (view), or also add tracking and notes and mark them fulfilled (edit). Refunds: refund orders
 * through Stripe or PayPal, which can't be undone.
 */
export interface EcommerceRights {
	products: Access;
	stock: boolean;
	orders: Access;
	refunds: boolean;
}

export const NO_ECOMMERCE: EcommerceRights = {
	products: 'none',
	stock: false,
	orders: 'none',
	refunds: false
};

/**
 * Webflow Enterprise. Redirects: the site's 301 redirects. Indexing: robots.txt, llms.txt,
 * well-known files and which pages and CMS items are in the sitemap. Activity: the site's activity
 * log in Webflow (Designer changes, publishes and the rest, with who made them). Members: who has
 * access to the site in Webflow, with their Webflow role (view), or also granting, changing and
 * removing it (edit). Branches: page branches (beta) and their previews (view), or also creating,
 * updating with main, publishing previews and deleting them (edit); merging a branch into the main
 * design is a right of its own. All of them only show on Enterprise sites.
 */
export interface EnterpriseRights {
	redirects: Access;
	indexing: Access;
	activity: boolean;
	members: Access;
	branches: Access;
	mergeBranches: boolean;
}

export const NO_ENTERPRISE: EnterpriseRights = {
	redirects: 'none',
	indexing: 'none',
	activity: false,
	members: 'none',
	branches: 'none',
	mergeBranches: false
};

export interface Policy {
	modules: Record<Module, boolean>;
	/** Add, remove and re-role people on the site. */
	people: boolean;
	/** Create and edit the site's roles. */
	roles: boolean;
	/** Run a full sync from Webflow. */
	sync: boolean;
	/** Publish the whole site. */
	publishSite: boolean;
	/** Change site settings: custom fonts, Google tags and Webflow webhooks. */
	settings: boolean;
	/**
	 * Change pages in Pages & SEO (titles, addresses, search and social details) and translate
	 * pages and components. Without it, Pages & SEO is read-only.
	 */
	editPages: boolean;
	/**
	 * Scripts added to the published site through the optional Webflow app (custom code): see
	 * them (view), or also register new ones and add, change or remove them on the site and its
	 * pages (edit). Scripts run for every visitor, so only managers have it by default.
	 */
	customCode: Access;
	/** Where the site may be published: any domain, or only the webflow.io staging address. */
	siteDomains: 'all' | 'staging';
	/**
	 * Languages this role may change content in (Webflow Localization), by locale tag: 'all', or
	 * only these. A translator gets their language and not the primary, so the original stays as
	 * it is. Reading is not limited.
	 */
	locales: 'all' | string[];
	/**
	 * Only on a person's combined policy: the languages they may change products in, from the roles
	 * that let them change products (`locales` then comes from the roles that change pages).
	 */
	productLocales?: 'all' | string[];
	ecommerce: EcommerceRights;
	enterprise: EnterpriseRights;
	cms: { default: CollectionRule; collections: Record<string, CollectionRule> };
}

export const PRESETS = ['manager', 'editor', 'author', 'reviewer', 'viewer'] as const;
export type Preset = (typeof PRESETS)[number];

export const PRESET_INFO: Record<Preset, { label: string; description: string }> = {
	manager: {
		label: 'Site manager',
		description: 'Everything on this site, including its people and roles.'
	},
	editor: { label: 'Editor', description: 'Edits and publishes all content. Cannot delete.' },
	author: {
		label: 'Author',
		description: 'Creates items and edits their own, as drafts for someone else to publish.'
	},
	reviewer: { label: 'Reviewer', description: 'Reads content and leaves comments.' },
	viewer: { label: 'Viewer', description: 'Read-only access to this site.' }
};

const ALL: ItemScope[] = [{ kind: 'all' }];
const richAll: RichTextRules = { headings: true, images: true, embeds: true };

export function rule(overrides: Partial<CollectionRule> = {}): CollectionRule {
	return {
		access: 'none',
		create: false,
		publish: false,
		archive: false,
		delete: false,
		writeMode: 'direct',
		items: ALL,
		fields: {},
		maxItems: null,
		richText: richAll,
		...overrides
	};
}

const modules = (on: Partial<Record<Module, boolean>>): Record<Module, boolean> => ({
	cms: false,
	assets: false,
	pages: false,
	forms: false,
	review: false,
	analytics: false,
	...on
});

export function presetPolicy(preset: Preset | 'admin'): Policy {
	const allModules = modules({
		cms: true,
		assets: true,
		pages: true,
		forms: true,
		review: true,
		analytics: true
	});
	switch (preset) {
		case 'admin':
		case 'manager':
			return {
				modules: allModules,
				people: true,
				roles: true,
				sync: true,
				publishSite: true,
				settings: true,
				editPages: true,
				customCode: 'edit',
				siteDomains: 'all',
				locales: 'all',
				ecommerce: { products: 'edit', stock: true, orders: 'edit', refunds: true },
				enterprise: {
					redirects: 'edit',
					indexing: 'edit',
					activity: true,
					members: 'edit',
					branches: 'edit',
					mergeBranches: true
				},
				cms: {
					default: rule({
						access: 'edit',
						create: true,
						publish: true,
						archive: true,
						delete: true
					}),
					collections: {}
				}
			};
		case 'editor':
			return {
				modules: allModules,
				people: false,
				roles: false,
				sync: false,
				publishSite: true,
				settings: false,
				editPages: true,
				customCode: 'none',
				siteDomains: 'all',
				locales: 'all',
				// Products are content; orders (customers' details) are for site managers.
				ecommerce: { products: 'edit', stock: true, orders: 'none', refunds: false },
				// Redirects go with changing addresses; robots.txt and the rest are for site managers.
				enterprise: {
					redirects: 'edit',
					indexing: 'view',
					activity: true,
					members: 'none',
					branches: 'view',
					mergeBranches: false
				},
				cms: {
					default: rule({ access: 'edit', create: true, publish: true, archive: true }),
					collections: {}
				}
			};
		case 'author':
			return {
				modules: modules({ cms: true, assets: true, review: true }),
				people: false,
				roles: false,
				sync: false,
				publishSite: false,
				settings: false,
				editPages: false,
				customCode: 'none',
				siteDomains: 'all',
				locales: 'all',
				ecommerce: { ...NO_ECOMMERCE },
				enterprise: { ...NO_ENTERPRISE },
				cms: {
					default: rule({
						access: 'edit',
						create: true,
						writeMode: 'draft',
						items: [{ kind: 'own' }]
					}),
					collections: {}
				}
			};
		case 'reviewer':
			return {
				modules: modules({ cms: true, review: true }),
				people: false,
				roles: false,
				sync: false,
				publishSite: false,
				settings: false,
				editPages: false,
				customCode: 'none',
				siteDomains: 'all',
				locales: 'all',
				ecommerce: { ...NO_ECOMMERCE },
				enterprise: { ...NO_ENTERPRISE },
				cms: { default: rule({ access: 'view' }), collections: {} }
			};
		case 'viewer':
			return {
				modules: modules({ cms: true, pages: true, review: true, analytics: true }),
				people: false,
				roles: false,
				sync: false,
				publishSite: false,
				settings: false,
				editPages: false,
				customCode: 'none',
				siteDomains: 'all',
				locales: 'all',
				ecommerce: { ...NO_ECOMMERCE, products: 'view' },
				enterprise: {
					redirects: 'view',
					indexing: 'view',
					activity: false,
					members: 'none',
					branches: 'view',
					mergeBranches: false
				},
				cms: { default: rule({ access: 'view' }), collections: {} }
			};
	}
}

/** A policy that allows nothing: the starting point for merging. */
export function emptyPolicy(): Policy {
	return {
		modules: modules({}),
		people: false,
		roles: false,
		sync: false,
		publishSite: false,
		settings: false,
		editPages: false,
		customCode: 'none',
		siteDomains: 'staging',
		locales: [],
		ecommerce: { ...NO_ECOMMERCE },
		enterprise: { ...NO_ENTERPRISE },
		cms: { default: rule(), collections: {} }
	};
}

const ACCESS_ORDER: Access[] = ['none', 'view', 'edit'];
const WRITE_ORDER: WriteMode[] = ['draft', 'approval', 'direct'];
const most = <T>(order: T[], a: T, b: T) => (order.indexOf(a) >= order.indexOf(b) ? a : b);
const least = <T>(order: T[], a: T, b: T) => (order.indexOf(a) <= order.indexOf(b) ? a : b);

function sameScope(a: ItemScope, b: ItemScope) {
	return JSON.stringify(a) === JSON.stringify(b);
}

const isAll = (scopes: ItemScope[]) => scopes.some((s) => s.kind === 'all');

/** Every item any of the rules reaches. */
function unionScopes(rules: CollectionRule[]): ItemScope[] {
	if (rules.some((r) => isAll(r.items))) return ALL;
	const out: ItemScope[] = [];
	for (const r of rules)
		for (const s of r.items) if (!out.some((x) => sameScope(x, s))) out.push(s);
	return out;
}

function sameScopes(a: ItemScope[], b: ItemScope[]) {
	if (isAll(a) || isAll(b)) return isAll(a) && isAll(b);
	return a.length === b.length && a.every((s) => b.some((x) => sameScope(x, s)));
}

/** Whether a rule reaches at least every item of `scope`. */
function covers(r: CollectionRule, scope: ItemScope[]) {
	if (isAll(r.items)) return true;
	return !isAll(scope) && scope.every((s) => r.items.some((x) => sameScope(x, s)));
}

/** The items a rule lets someone change (when it lets them change any). */
export const editScope = (r: CollectionRule): ItemScope[] => r.editItems ?? r.items;

const localeCount = (l: 'all' | string[]) => (l === 'all' ? Infinity : l.length);

function intersectLocales(lists: ('all' | string[])[]): 'all' | string[] {
	const named = lists.filter((l): l is string[] => l !== 'all');
	if (!named.length) return 'all';
	const lower = (l: string[]) => l.map((x) => x.toLowerCase());
	return named[0].filter((tag) => named.every((l) => lower(l).includes(tag.toLowerCase())));
}

/** Orders rules that change items, most permissive first (ties broken by content, not order). */
function rankWriters(grants: Grant[], slugs: string[]): Grant[] {
	const score = (g: Grant) => [
		WRITE_ORDER.indexOf(g.rule.writeMode),
		localeCount(g.locales),
		+g.rule.publish + +g.rule.archive + +g.rule.delete + +g.rule.create,
		slugs.filter((slug) => fieldMode(g.rule, slug) === 'edit').length,
		+g.rule.richText.headings + +g.rule.richText.images + +g.rule.richText.embeds,
		g.rule.maxItems ?? Infinity
	];
	const key = (g: Grant) => JSON.stringify(g);
	return [...grants].sort((a, b) => {
		const [x, y] = [score(a), score(b)];
		for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return y[i] - x[i];
		return key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
	});
}

/**
 * Several roles' rules for one collection as one rule that never lets someone do anything none
 * of their roles lets them do, and in the usual cases (a single role, roles that reach the same
 * items, a broad role with a narrow one like Viewer and Author) lets them do exactly what any
 * one does:
 *
 * - Only rules that change items give rights to change them; a view-only rule's leftover
 *   switches (publish, rich text, fields set to edit) count for nothing.
 * - Items are seen when any rule sees them, and changed when any rule that changes items reaches
 *   them (`editItems`, when those are fewer than the items seen).
 * - A field is seen when a rule that reaches every item seen shows it.
 * - Changing items (which fields, live or as drafts or for approval, publishing, archiving,
 *   deleting, creating, rich text, languages) follows the single most permissive rule that
 *   reaches every item that may be changed, so rights of different roles never add up to a
 *   change no role allows.
 * - When no rule reaches all of those items (say two roles for different categories), only
 *   what every one of them allows holds, since one rule's rights must not spill onto another's
 *   items.
 */
function combineGrants(grants: Grant[]): { rule: CollectionRule; locales: 'all' | string[] } {
	const seen = grants.filter((g) => g.rule.access !== 'none');
	if (!seen.length) return { rule: rule(), locales: [] };
	if (seen.length === 1) {
		const { editItems: _e, locales: _l, grants: _g, ...only } = seen[0].rule;
		return { rule: only, locales: seen[0].locales };
	}
	const slugs = [...new Set(seen.flatMap((g) => Object.keys(g.rule.fields)))];
	const editors = seen.filter((g) => g.rule.access === 'edit');
	const items = unionScopes(seen.map((g) => g.rule));
	const readers = seen.filter((g) => covers(g.rule, items));
	const fieldSeen = (slug: string) =>
		readers.length
			? readers.some((g) => fieldMode(g.rule, slug) !== 'hidden')
			: seen.every((g) => fieldMode(g.rule, slug) !== 'hidden');

	const own = seen.map((g) => {
		const { editItems: _e, locales: _l, grants: _g, ...rest } = g.rule;
		return { rule: rest, locales: g.locales };
	});
	if (!editors.length) {
		return {
			rule: {
				...rule({
					access: 'view',
					items,
					writeMode: 'draft',
					richText: { headings: false, images: false, embeds: false },
					fields: Object.fromEntries(
						slugs.map((slug) => [slug, fieldSeen(slug) ? 'read' : 'hidden'])
					)
				}),
				grants: own
			},
			locales: []
		};
	}

	const editItems = unionScopes(editors.map((g) => g.rule));
	const writers = editors.filter((g) => covers(g.rule, editItems));
	let write: Omit<CollectionRule, 'access' | 'items' | 'fields' | 'editItems' | 'locales'>;
	let fieldEdited: (slug: string) => boolean;
	let locales: 'all' | string[];
	if (writers.length) {
		const base = rankWriters(writers, slugs)[0];
		const { writeMode, create, publish, archive, delete: del, maxItems, richText } = base.rule;
		write = {
			writeMode,
			create,
			publish,
			archive,
			delete: del,
			maxItems,
			richText: { ...richText }
		};
		fieldEdited = (slug) => fieldMode(base.rule, slug) === 'edit';
		locales = base.locales;
	} else {
		const all = (f: (r: CollectionRule) => boolean) => editors.every((g) => f(g.rule));
		const limits = editors.map((g) => g.rule.maxItems).filter((l): l is number => l !== null);
		write = {
			writeMode: editors.map((g) => g.rule.writeMode).reduce((a, b) => least(WRITE_ORDER, a, b)),
			create: all((r) => r.create),
			publish: all((r) => r.publish),
			archive: all((r) => r.archive),
			delete: all((r) => r.delete),
			maxItems: limits.length ? Math.min(...limits) : null,
			richText: {
				headings: all((r) => r.richText.headings),
				images: all((r) => r.richText.images),
				embeds: all((r) => r.richText.embeds)
			}
		};
		fieldEdited = (slug) => all((r) => fieldMode(r, slug) === 'edit');
		locales = intersectLocales(editors.map((g) => g.locales));
	}
	const fields: Record<string, FieldMode> = {};
	for (const slug of slugs) {
		fields[slug] = !fieldSeen(slug) ? 'hidden' : fieldEdited(slug) ? 'edit' : 'read';
	}
	return {
		rule: {
			access: 'edit',
			...write,
			items,
			...(sameScopes(editItems, items) ? {} : { editItems }),
			fields,
			grants: own
		},
		locales
	};
}

/** An item as scopes see it: who created it in Hitchflow, and its field values. */
export interface ScopedItem {
	createdBy: string | null;
	fieldData: Record<string, unknown>;
}

/** A field value as the database compares it (`cast(json_each.value as text)`). */
function scopeValues(v: unknown): string[] {
	const one = (x: unknown): string[] =>
		typeof x === 'boolean'
			? [x ? '1' : '0']
			: typeof x === 'string' || typeof x === 'number'
				? [String(x)]
				: [];
	if (Array.isArray(v)) return v.flatMap(one);
	if (v && typeof v === 'object') return Object.values(v).flatMap(one);
	return one(v);
}

/** Whether scopes reach an item: the same test as `itemScopeSql`, for one loaded item. */
export function itemInScope(scopes: ItemScope[], item: ScopedItem, userId: string): boolean {
	return scopes.some((s) => {
		if (s.kind === 'all') return true;
		if (s.kind === 'own') return item.createdBy === userId;
		if (!/^[A-Za-z0-9_-]{1,100}$/.test(s.field)) return false;
		return scopeValues(item.fieldData[s.field]).includes(s.value);
	});
}

/**
 * How each field may be used on one item: shown when a role that sees the item shows it, and
 * editable when a role that can change the item lets it be changed.
 */
export function itemFieldModes(
	policy: Policy,
	collectionId: string,
	slugs: string[],
	item: ScopedItem,
	userId: string
): Record<string, FieldMode> {
	const r = collectionRule(policy, collectionId);
	const rules = (r.grants?.map((g) => g.rule) ?? [r]).filter(
		(g) => g.access !== 'none' && itemInScope(g === r ? r.items : g.items, item, userId)
	);
	const editable = (g: CollectionRule) =>
		g === r ? itemInScope(editScope(r), item, userId) : g.access === 'edit';
	return Object.fromEntries(
		slugs.map((slug) => {
			const modes = rules.map((g) =>
				fieldMode(g, slug) === 'edit' && !editable(g) ? 'read' : fieldMode(g, slug)
			);
			const mode: FieldMode = modes.includes('edit')
				? 'edit'
				: modes.includes('read')
					? 'read'
					: 'hidden';
			return [slug, mode];
		})
	);
}

/**
 * The ways a person may change a collection: one policy per role that can (with that role's rule
 * and languages), or the policy itself when only one can. A change is allowed when one of these
 * allows all of it.
 */
export function grantsFor(policy: Policy, collectionId: string): Policy[] {
	const r = collectionRule(policy, collectionId);
	const editing = r.grants?.filter((g) => g.rule.access === 'edit');
	if (!editing?.length) return [cmsPolicy(policy, collectionId)];
	return rankWriters(editing, Object.keys(r.fields)).map((g) => {
		const one = { ...g.rule, locales: g.locales };
		return {
			...policy,
			locales: g.locales,
			cms: {
				default: policy.cms.collections[collectionId] ? policy.cms.default : one,
				collections: policy.cms.collections[collectionId]
					? { ...policy.cms.collections, [collectionId]: one }
					: policy.cms.collections
			}
		};
	});
}

/** Several roles' rules for one collection as one (see `combineGrants`). */
export function combineRules(rules: CollectionRule[]): CollectionRule {
	return combineGrants(rules.map((r) => ({ rule: r, locales: 'all' }))).rule;
}

/** Two rules combined (see `combineRules`). */
export function mergeRules(a: CollectionRule, b: CollectionRule): CollectionRule {
	return combineRules([a, b]);
}

export function collectionRule(policy: Policy, collectionId: string): CollectionRule {
	return policy.cms.collections[collectionId] ?? policy.cms.default;
}

const unionLocales = (lists: ('all' | string[])[]): 'all' | string[] =>
	lists.includes('all') ? 'all' : [...new Set((lists as string[][]).flat())];

/**
 * A person's roles on a site as one policy: anything any role allows is allowed. CMS rules
 * combine per collection (see `combineRules`), counting only roles that include the CMS, and
 * remember the languages of the roles that change each collection.
 */
export function mergePolicies(policies: Policy[]): Policy {
	if (!policies.length) return emptyPolicy();
	const cmsRoles = policies.filter((p) => p.modules.cms);
	const ids = [...new Set(cmsRoles.flatMap((p) => Object.keys(p.cms.collections)))];
	const combined = (pick: (p: Policy) => CollectionRule): CollectionRule => {
		const { rule: r, locales } = combineGrants(
			cmsRoles.map((p) => ({ rule: pick(p), locales: p.locales }))
		);
		return r.access === 'edit' ? { ...r, locales } : r;
	};
	const any = (f: (p: Policy) => boolean) => policies.some(f);
	const best = (f: (p: Policy) => Access) =>
		policies.map(f).reduce((a, b) => most(ACCESS_ORDER, a, b), 'none' as Access);
	// Languages, per kind of content: from the roles that change pages, and from those that change
	// products (CMS collections keep their own, see `combineGrants`).
	const pageWriters = policies.filter((p) => p.modules.pages && p.editPages);
	const productWriters = policies.filter((p) => p.ecommerce.products === 'edit');
	return {
		modules: Object.fromEntries(MODULES.map((m) => [m, any((p) => p.modules[m])])) as Record<
			Module,
			boolean
		>,
		people: any((p) => p.people),
		roles: any((p) => p.roles),
		sync: any((p) => p.sync),
		publishSite: any((p) => p.publishSite),
		settings: any((p) => p.settings),
		editPages: any((p) => p.modules.pages && p.editPages),
		customCode: best((p) => p.customCode),
		siteDomains: any((p) => p.publishSite && p.siteDomains === 'all') ? 'all' : 'staging',
		locales: unionLocales((pageWriters.length ? pageWriters : policies).map((p) => p.locales)),
		...(productWriters.length
			? { productLocales: unionLocales(productWriters.map((p) => p.locales)) }
			: {}),
		ecommerce: {
			products: best((p) => p.ecommerce.products),
			stock: any((p) => p.ecommerce.products !== 'none' && p.ecommerce.stock),
			orders: best((p) => p.ecommerce.orders),
			refunds: any((p) => p.ecommerce.orders !== 'none' && p.ecommerce.refunds)
		},
		enterprise: {
			redirects: best((p) => p.enterprise.redirects),
			indexing: best((p) => p.enterprise.indexing),
			activity: any((p) => p.enterprise.activity),
			members: best((p) => p.enterprise.members),
			branches: best((p) => p.enterprise.branches),
			mergeBranches: any((p) => p.enterprise.branches !== 'none' && p.enterprise.mergeBranches)
		},
		cms: {
			default: combined((p) => p.cms.default),
			collections: Object.fromEntries(ids.map((id) => [id, combined((p) => collectionRule(p, id))]))
		}
	};
}

/**
 * The policy to check CMS changes in a collection against: the languages are those of the roles
 * that let the person change it.
 */
export function cmsPolicy(policy: Policy, collectionId: string): Policy {
	const locales = collectionRule(policy, collectionId).locales;
	return locales ? { ...policy, locales } : policy;
}

/**
 * The languages a person may change anything in (pages, a collection or products), for showing
 * which languages they work in; each change still checks its own (`cmsPolicy`, `productPolicy`).
 */
export function anyLocales(policy: Policy): Policy {
	const rules = [policy.cms.default, ...Object.values(policy.cms.collections)];
	const lists = [
		policy.locales,
		...(policy.productLocales ? [policy.productLocales] : []),
		...rules.flatMap((r) => (r.locales ? [r.locales] : []))
	];
	return { ...policy, locales: unionLocales(lists) };
}

/** The policy to check changes to products against: the languages of the roles that change them. */
export function productPolicy(policy: Policy): Policy {
	return policy.productLocales ? { ...policy, locales: policy.productLocales } : policy;
}

/**
 * Whether a policy may change content in a locale, given by its tag. `null`: the site has no
 * languages to tell apart, which only a role limited to some languages is refused.
 */
export function canWriteLocale(policy: Pick<Policy, 'locales'>, tag: string | null): boolean {
	if (policy.locales === 'all') return true;
	if (!tag) return false;
	const want = tag.toLowerCase();
	return policy.locales.some((l) => l.toLowerCase() === want);
}

/** How a field may be used under a rule. Name and slug are never hidden from someone who can see items. */
export function fieldMode(r: CollectionRule, slug: string): FieldMode {
	if (r.access === 'none') return 'hidden';
	const mode = r.fields[slug] ?? (r.access === 'edit' ? 'edit' : 'read');
	if (r.access === 'view' && mode === 'edit') return 'read';
	if (slug === 'name' && mode === 'hidden') return 'read';
	return mode;
}

export type CmsAction = 'view' | 'edit' | 'create' | 'publish' | 'archive' | 'delete';

export interface Decision {
	ok: boolean;
	/** Why, in words someone can act on (shown on refusals and disabled buttons). */
	reason: string;
}

const VERBS: Record<CmsAction, string> = {
	view: 'see',
	edit: 'edit items in',
	create: 'create items in',
	publish: 'publish items in',
	archive: 'archive items in',
	delete: 'delete items in'
};

/** Whether a policy allows a CMS action on a collection, and why. */
export function canCms(
	policy: Policy,
	action: CmsAction,
	collectionId: string,
	name = 'this collection'
): Decision {
	if (!policy.modules.cms) return { ok: false, reason: 'Your role does not include the CMS.' };
	const r = collectionRule(policy, collectionId);
	const deny = (why: string) => ({
		ok: false,
		reason: `Your role can't ${VERBS[action]} ${name}${why}.`
	});
	if (r.access === 'none') return deny('');
	if (action === 'view') return { ok: true, reason: '' };
	if (r.access !== 'edit') return deny(' (read-only)');
	if (action === 'edit') return { ok: true, reason: '' };
	if (action === 'publish' && r.writeMode !== 'direct') {
		return deny(r.writeMode === 'draft' ? ' (drafts only)' : ' directly (changes need approval)');
	}
	return r[action] ? { ok: true, reason: '' } : deny('');
}

/** The rights the UI needs for one collection. */
export interface CollectionRights {
	view: boolean;
	edit: boolean;
	create: boolean;
	publish: boolean;
	archive: boolean;
	delete: boolean;
	writeMode: WriteMode;
	richText: RichTextRules;
	/** Reasons for anything refused, by action. */
	why: Partial<Record<CmsAction, string>>;
}

export function collectionRights(
	policy: Policy,
	collectionId: string,
	name?: string,
	/** For one item: only the roles that may change it count. */
	on?: { item: ScopedItem; userId: string }
): CollectionRights {
	const actions: CmsAction[] = ['view', 'edit', 'create', 'publish', 'archive', 'delete'];
	// With several roles that can change items, an action is offered when one of them allows it
	// (the server then checks the change against that role).
	let ways = collectionRule(policy, collectionId).grants
		? [policy, ...grantsFor(policy, collectionId)]
		: [policy];
	if (on) {
		ways = grantsFor(policy, collectionId).filter((p) =>
			itemInScope(editScope(collectionRule(p, collectionId)), on.item, on.userId)
		);
	}
	const decide = (a: CmsAction): Decision => {
		if (!ways.length) {
			return a === 'view'
				? canCms(policy, a, collectionId, name)
				: { ok: false, reason: 'Your role can only change some items here, and not this one.' };
		}
		const tried = ways.map((p) => canCms(p, a, collectionId, name));
		return tried.find((d) => d.ok) ?? tried[0];
	};
	const decisions = Object.fromEntries(actions.map((a) => [a, decide(a)])) as Record<
		CmsAction,
		Decision
	>;
	const editing = ways.find((p) => canCms(p, 'edit', collectionId).ok) ?? ways[0] ?? policy;
	const r = collectionRule(editing, collectionId);
	return {
		view: decisions.view.ok,
		edit: decisions.edit.ok,
		create: decisions.create.ok,
		publish: decisions.publish.ok,
		archive: decisions.archive.ok,
		delete: decisions.delete.ok,
		writeMode: r.writeMode,
		richText: r.richText,
		why: Object.fromEntries(
			actions.filter((a) => !decisions[a].ok).map((a) => [a, decisions[a].reason])
		)
	};
}

/** Reads a stored policy, filling anything missing (policies saved by older versions). */
export function normalizePolicy(raw: unknown, base: Preset = 'viewer'): Policy {
	const fallback = presetPolicy(base);
	if (!raw || typeof raw !== 'object') return fallback;
	const p = raw as Partial<Policy>;
	const fixRule = (r: Partial<CollectionRule> | undefined, d: CollectionRule): CollectionRule => {
		// Combined rules' extras never belong to a saved role.
		const { editItems: _e, locales: _l, grants: _g, ...saved } = r ?? {};
		return {
			...d,
			...saved,
			items: Array.isArray(r?.items) && r.items.length ? r.items : d.items,
			fields: { ...(r?.fields ?? {}) },
			richText: { ...d.richText, ...(r?.richText ?? {}) }
		};
	};
	const def = fixRule(p.cms?.default, fallback.cms.default);
	return {
		// Modules added later (analytics) take the preset's value for roles saved before them.
		modules: Object.fromEntries(
			MODULES.map((m) => [
				m,
				typeof p.modules?.[m] === 'boolean' ? p.modules[m] : fallback.modules[m]
			])
		) as Record<Module, boolean>,
		people: p.people ?? fallback.people,
		roles: p.roles ?? fallback.roles,
		sync: p.sync ?? fallback.sync,
		publishSite: p.publishSite ?? fallback.publishSite,
		settings: p.settings ?? fallback.settings,
		// Roles saved before this right existed get their preset's (viewers' pages are read-only).
		editPages: typeof p.editPages === 'boolean' ? p.editPages : fallback.editPages,
		// Roles saved before custom code existed get their preset's right.
		customCode:
			p.customCode === 'none' || p.customCode === 'view' || p.customCode === 'edit'
				? p.customCode
				: fallback.customCode,
		siteDomains: p.siteDomains === 'staging' ? 'staging' : 'all',
		locales: Array.isArray(p.locales)
			? [...new Set(p.locales.filter((l): l is string => typeof l === 'string' && !!l))]
			: fallback.locales,
		// Roles saved before Ecommerce existed get their preset's rights.
		ecommerce: normalizeEcommerce(p.ecommerce, fallback.ecommerce),
		// Rights added later take the preset's value, one by one, for roles saved before them.
		enterprise: normalizeEnterprise(p.enterprise, fallback.enterprise),
		cms: {
			default: def,
			collections: Object.fromEntries(
				Object.entries(p.cms?.collections ?? {}).map(([id, r]) => [id, fixRule(r, def)])
			)
		}
	};
}

/** Counts tags a rich text rule forbids, to refuse new ones while keeping what was already there. */
export function richTextViolations(html: string, rules: RichTextRules) {
	const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;
	return {
		headings: rules.headings ? 0 : count(html, HEADING),
		images: rules.images ? 0 : count(html, IMAGE),
		embeds: rules.embeds ? 0 : count(decodeForCheck(html), EMBED)
	};
}

// What each rich text rule counts, however the HTML is written (any case, quotes or none, a
// slash for a space). Embeds include anything that runs code: custom code and components,
// frames, scripts, plugins and inline SVG, event handler attributes and script addresses.
const HEADING = /<h[1-6][\s/>]/gi;
const IMAGE = /<figure\b[^>]*figure-type-image|<img[\s/>]/gi;
const EMBED = new RegExp(
	[
		String.raw`\bclass\s*=\s*["']?[^"'>]*\bw-embed\b`,
		String.raw`\bdata-rt-embed-type\b`,
		String.raw`<(?:iframe|frame|script|object|embed|applet|wf-component|svg|math|style|link|meta|base|form)[\s/>]`,
		HANDLER,
		scriptAddress(['javascript:', 'vbscript:', 'data:text/html'])
	].join('|'),
	'gi'
);

export type RequestKind =
	'edit' | 'create' | 'publish' | 'unpublish' | 'archive' | 'unarchive' | 'delete';

const RIGHT_FOR: Record<RequestKind, 'edit' | 'create' | 'publish' | 'archive' | 'delete'> = {
	edit: 'edit',
	create: 'create',
	publish: 'publish',
	unpublish: 'publish',
	archive: 'archive',
	unarchive: 'archive',
	delete: 'delete'
};

/**
 * Whether someone whose changes need approval may ask for this change (through one of their
 * roles, with several; its items and languages are checked where the request is made).
 */
export function mayRequest(policy: Policy, kind: RequestKind, collectionId: string): boolean {
	if (!policy.modules.cms) return false;
	return grantsFor(policy, collectionId).some((p) => {
		const r = collectionRule(p, collectionId);
		if (r.access !== 'edit' || r.writeMode !== 'approval') return false;
		const right = RIGHT_FOR[kind];
		return right === 'edit' || r[right];
	});
}

/**
 * Whether someone may approve a change: they could make it themselves, directly, through one of
 * their roles (its items and languages are checked when approving).
 */
export function mayApprove(
	policy: Policy,
	kind: RequestKind,
	collectionId: string,
	fieldSlugs: string[] = []
): boolean {
	if (!policy.modules.cms) return false;
	return grantsFor(policy, collectionId).some((p) => {
		const r = collectionRule(p, collectionId);
		if (r.access !== 'edit' || r.writeMode !== 'direct') return false;
		const right = RIGHT_FOR[kind];
		if (right !== 'edit' && !r[right]) return false;
		return fieldSlugs.every((slug) => fieldMode(r, slug) === 'edit');
	});
}

/** The CMS action a request needs from whoever approves it. */
export const requestRight = (kind: RequestKind): CmsAction => RIGHT_FOR[kind];

function normalizeEcommerce(raw: unknown, fallback: EcommerceRights): EcommerceRights {
	if (!raw || typeof raw !== 'object') return fallback;
	const e = raw as Partial<Record<keyof EcommerceRights, unknown>>;
	const access = (x: unknown, d: Access): Access =>
		x === 'none' || x === 'view' || x === 'edit' ? x : d;
	const products = access(e.products, fallback.products);
	const orders = access(e.orders, fallback.orders);
	return {
		products,
		// Changing stock needs at least sight of the products; refunds need sight of the orders.
		stock: products !== 'none' && (typeof e.stock === 'boolean' ? e.stock : fallback.stock),
		orders,
		refunds: orders !== 'none' && (typeof e.refunds === 'boolean' ? e.refunds : fallback.refunds)
	};
}

function normalizeEnterprise(raw: unknown, fallback: EnterpriseRights): EnterpriseRights {
	if (!raw || typeof raw !== 'object') return { ...fallback };
	const e = raw as Partial<Record<keyof EnterpriseRights, unknown>>;
	const access = (x: unknown, d: Access): Access =>
		x === 'none' || x === 'view' || x === 'edit' ? x : d;
	return {
		redirects: access(e.redirects, fallback.redirects),
		indexing: access(e.indexing, fallback.indexing),
		activity: typeof e.activity === 'boolean' ? e.activity : fallback.activity,
		members: access(e.members, fallback.members),
		branches: access(e.branches, fallback.branches),
		mergeBranches: typeof e.mergeBranches === 'boolean' ? e.mergeBranches : fallback.mergeBranches
	};
}

/** Whether a policy shows the SEO settings of an Enterprise site. */
export const seesSeo = (policy: Pick<Policy, 'enterprise'>) =>
	policy.enterprise.redirects !== 'none' || policy.enterprise.indexing !== 'none';

/** Whether a policy shows the site's Webflow team: its activity log or members. */
export const seesTeam = (policy: Pick<Policy, 'enterprise'>) =>
	policy.enterprise.activity || policy.enterprise.members !== 'none';

/** Whether a policy shows the site's page branches. */
export const seesBranches = (policy: Pick<Policy, 'enterprise'>) =>
	policy.enterprise.branches !== 'none';

/** Whether a policy can merge branches: it sees them and has the right to merge. */
export const mergesBranches = (policy: Pick<Policy, 'enterprise'>) =>
	seesBranches(policy) && policy.enterprise.mergeBranches;

/** Whether a policy shows any of a site's Enterprise features. */
export const seesEnterprise = (policy: Pick<Policy, 'enterprise'>) =>
	seesSeo(policy) || seesTeam(policy) || seesBranches(policy);

/** Whether a policy shows the site's custom code (scripts added through the Webflow app). */
export const seesCustomCode = (policy: Pick<Policy, 'customCode'>) => policy.customCode !== 'none';

/** Whether a policy shows the shop at all. */
export const seesShop = (policy: Pick<Policy, 'ecommerce'>) =>
	policy.ecommerce.products !== 'none' || policy.ecommerce.orders !== 'none';

const FIELD_ORDER: FieldMode[] = ['hidden', 'read', 'edit'];
const atMost = <T>(order: T[], a: T, b: T) => order.indexOf(a) <= order.indexOf(b);

function localesWithin(inner: 'all' | string[], outer: 'all' | string[]) {
	if (outer === 'all') return true;
	if (inner === 'all') return false;
	const have = outer.map((t) => t.toLowerCase());
	return inner.every((t) => have.includes(t.toLowerCase()));
}

/** Each of a person's roles' rules for a collection, with the languages it changes it in. */
function rulesOf(policy: Policy, collectionId: string): Grant[] {
	if (!policy.modules.cms) return [];
	const r = collectionRule(policy, collectionId);
	if (r.grants) return r.grants;
	return r.access === 'none' ? [] : [{ rule: r, locales: r.locales ?? policy.locales }];
}

/** Whether every field `inner` shows (or lets someone change) `outer` does too. */
function fieldsWithin(inner: CollectionRule, outer: CollectionRule) {
	const slugs = new Set([...Object.keys(inner.fields), ...Object.keys(outer.fields), 'name']);
	return [...slugs].every((s) => atMost(FIELD_ORDER, fieldMode(inner, s), fieldMode(outer, s)));
}

/** Whether a role's rule for a collection allows nothing that one of `own` doesn't. */
function ruleWithin(r: CollectionRule, locales: 'all' | string[], own: Grant[]) {
	if (r.access === 'none') return true;
	return own.some(({ rule: o, locales: ownLocales }) => {
		if (!atMost(ACCESS_ORDER, r.access, o.access)) return false;
		if (!sameOrNarrower(r.items, o.items) || !fieldsWithin(r, o)) return false;
		if (r.access !== 'edit') return true;
		const flags = ['create', 'publish', 'archive', 'delete'] as const;
		const rich = ['headings', 'images', 'embeds'] as const;
		return (
			(r.writeMode === o.writeMode || o.writeMode === 'direct') &&
			flags.every((f) => !r[f] || o[f]) &&
			rich.every((f) => !r.richText[f] || o.richText[f]) &&
			(o.maxItems === null || (r.maxItems !== null && r.maxItems <= o.maxItems)) &&
			localesWithin(locales, ownLocales)
		);
	});
}

function sameOrNarrower(inner: ItemScope[], outer: ItemScope[]) {
	if (isAll(outer)) return true;
	return !isAll(inner) && inner.every((s) => outer.some((x) => sameScope(x, s)));
}

/**
 * Whether giving someone `role` would give them nothing that `own` (the policy of the person
 * giving it) doesn't already allow. Site managers and role editors who aren't admins may only
 * give, create and change roles within their own rights, so they can't raise anyone, themselves
 * included, above themselves. Only what a role can actually do counts: switches a role can't use
 * (publishing on a view-only collection, rich text without editing, a module that's off) don't.
 */
export function policyCovers(own: Policy, role: Policy): boolean {
	const flag = (f: (p: Policy) => boolean) => !f(role) || f(own);
	const level = (f: (p: Policy) => Access) => atMost(ACCESS_ORDER, f(role), f(own));
	if (!MODULES.every((m) => flag((p) => p.modules[m]))) return false;
	if (!flag((p) => p.people) || !flag((p) => p.roles) || !flag((p) => p.sync)) return false;
	if (!flag((p) => p.publishSite) || !flag((p) => p.settings)) return false;
	if (!flag((p) => p.publishSite && p.siteDomains === 'all')) return false;
	const changesPages = role.modules.pages && role.editPages;
	if (changesPages && !(own.editPages && localesWithin(role.locales, own.locales))) return false;
	if (!level((p) => p.customCode)) return false;

	const shop = role.ecommerce;
	if (!level((p) => p.ecommerce.products) || !level((p) => p.ecommerce.orders)) return false;
	if (shop.products === 'edit' && !localesWithin(role.locales, productPolicy(own).locales))
		return false;
	if (!flag((p) => p.ecommerce.products !== 'none' && p.ecommerce.stock)) return false;
	if (!flag((p) => p.ecommerce.orders !== 'none' && p.ecommerce.refunds)) return false;

	const e = (f: (x: EnterpriseRights) => Access) => level((p) => f(p.enterprise));
	if (!e((x) => x.redirects) || !e((x) => x.indexing) || !e((x) => x.members)) return false;
	if (!e((x) => x.branches) || !flag((p) => p.enterprise.activity)) return false;
	if (!flag((p) => mergesBranches(p))) return false;

	if (!role.modules.cms) return true;
	// Every collection either names, and the default rule for the rest.
	const ids = [
		...new Set([...Object.keys(role.cms.collections), ...Object.keys(own.cms.collections)]),
		'\0default'
	];
	return ids.every((id) => ruleWithin(collectionRule(role, id), role.locales, rulesOf(own, id)));
}
