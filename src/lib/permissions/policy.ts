// The permission model, shared by server checks and the UI (which only hides what the server
// would refuse anyway). Pure functions, no I/O.
//
// A role is a policy: which modules someone may use, what they may do on the site, and, per CMS
// collection, what they may see and do down to single fields and items. A person can hold several
// roles on a site (directly and through groups); their effective policy is the union: anything any
// of their roles allows is allowed. To restrict someone, give them a narrower role.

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
		customCode: 'none',
		siteDomains: 'staging',
		locales: [],
		ecommerce: { ...NO_ECOMMERCE },
		enterprise: { ...NO_ENTERPRISE },
		cms: { default: rule(), collections: {} }
	};
}

const ACCESS_ORDER: Access[] = ['none', 'view', 'edit'];
const FIELD_ORDER: FieldMode[] = ['hidden', 'read', 'edit'];
const WRITE_ORDER: WriteMode[] = ['draft', 'approval', 'direct'];
const most = <T>(order: T[], a: T, b: T) => (order.indexOf(a) >= order.indexOf(b) ? a : b);

function sameScope(a: ItemScope, b: ItemScope) {
	return JSON.stringify(a) === JSON.stringify(b);
}

/** The union of two collection rules: whatever either allows. */
export function mergeRules(a: CollectionRule, b: CollectionRule): CollectionRule {
	if (a.access === 'none') return b;
	if (b.access === 'none') return a;
	const items =
		a.items.some((s) => s.kind === 'all') || b.items.some((s) => s.kind === 'all')
			? ALL
			: [...a.items, ...b.items.filter((s) => !a.items.some((x) => sameScope(x, s)))];
	const fields: Record<string, FieldMode> = {};
	const fallbackA: FieldMode = a.access === 'edit' ? 'edit' : 'read';
	const fallbackB: FieldMode = b.access === 'edit' ? 'edit' : 'read';
	for (const slug of new Set([...Object.keys(a.fields), ...Object.keys(b.fields)])) {
		fields[slug] = most(FIELD_ORDER, a.fields[slug] ?? fallbackA, b.fields[slug] ?? fallbackB);
	}
	return {
		access: most(ACCESS_ORDER, a.access, b.access),
		create: a.create || b.create,
		publish: a.publish || b.publish,
		archive: a.archive || b.archive,
		delete: a.delete || b.delete,
		writeMode: most(WRITE_ORDER, a.writeMode, b.writeMode),
		items,
		fields,
		maxItems: a.maxItems === null || b.maxItems === null ? null : Math.max(a.maxItems, b.maxItems),
		richText: {
			headings: a.richText.headings || b.richText.headings,
			images: a.richText.images || b.richText.images,
			embeds: a.richText.embeds || b.richText.embeds
		}
	};
}

export function collectionRule(policy: Policy, collectionId: string): CollectionRule {
	return policy.cms.collections[collectionId] ?? policy.cms.default;
}

export function mergePolicies(policies: Policy[]): Policy {
	return policies.reduce((acc, p) => {
		const ids = new Set([...Object.keys(acc.cms.collections), ...Object.keys(p.cms.collections)]);
		const collections: Record<string, CollectionRule> = {};
		for (const id of ids)
			collections[id] = mergeRules(collectionRule(acc, id), collectionRule(p, id));
		return {
			modules: Object.fromEntries(
				MODULES.map((m) => [m, acc.modules[m] || p.modules[m]])
			) as Record<Module, boolean>,
			people: acc.people || p.people,
			roles: acc.roles || p.roles,
			sync: acc.sync || p.sync,
			publishSite: acc.publishSite || p.publishSite,
			settings: acc.settings || p.settings,
			customCode: most(ACCESS_ORDER, acc.customCode, p.customCode),
			siteDomains:
				(acc.publishSite && acc.siteDomains === 'all') || (p.publishSite && p.siteDomains === 'all')
					? 'all'
					: 'staging',
			locales:
				acc.locales === 'all' || p.locales === 'all'
					? 'all'
					: [...new Set([...acc.locales, ...p.locales])],
			ecommerce: {
				products: most(ACCESS_ORDER, acc.ecommerce.products, p.ecommerce.products),
				stock: acc.ecommerce.stock || p.ecommerce.stock,
				orders: most(ACCESS_ORDER, acc.ecommerce.orders, p.ecommerce.orders),
				refunds: acc.ecommerce.refunds || p.ecommerce.refunds
			},
			enterprise: {
				redirects: most(ACCESS_ORDER, acc.enterprise.redirects, p.enterprise.redirects),
				indexing: most(ACCESS_ORDER, acc.enterprise.indexing, p.enterprise.indexing),
				activity: acc.enterprise.activity || p.enterprise.activity,
				members: most(ACCESS_ORDER, acc.enterprise.members, p.enterprise.members),
				branches: most(ACCESS_ORDER, acc.enterprise.branches, p.enterprise.branches),
				mergeBranches: acc.enterprise.mergeBranches || p.enterprise.mergeBranches
			},
			cms: { default: mergeRules(acc.cms.default, p.cms.default), collections }
		};
	}, emptyPolicy());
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
	name?: string
): CollectionRights {
	const actions: CmsAction[] = ['view', 'edit', 'create', 'publish', 'archive', 'delete'];
	const decisions = Object.fromEntries(
		actions.map((a) => [a, canCms(policy, a, collectionId, name)])
	) as Record<CmsAction, Decision>;
	const r = collectionRule(policy, collectionId);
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
	const fixRule = (r: Partial<CollectionRule> | undefined, d: CollectionRule): CollectionRule => ({
		...d,
		...(r ?? {}),
		items: Array.isArray(r?.items) && r.items.length ? r.items : d.items,
		fields: { ...(r?.fields ?? {}) },
		richText: { ...d.richText, ...(r?.richText ?? {}) }
	});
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
	const count = (re: RegExp) => (html.match(re) ?? []).length;
	return {
		headings: rules.headings ? 0 : count(/<h[1-6][\s>]/gi),
		images: rules.images ? 0 : count(/<figure[^>]*figure-type-image|<img[\s>]/gi),
		embeds: rules.embeds ? 0 : count(/class="[^"]*w-embed|<iframe[\s>]|<wf-component[\s>]/gi)
	};
}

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

/** Whether someone whose changes need approval may ask for this change. */
export function mayRequest(policy: Policy, kind: RequestKind, collectionId: string): boolean {
	if (!policy.modules.cms) return false;
	const r = collectionRule(policy, collectionId);
	if (r.access !== 'edit' || r.writeMode !== 'approval') return false;
	const right = RIGHT_FOR[kind];
	return right === 'edit' || r[right];
}

/** Whether someone may approve a change: they could make it themselves, directly. */
export function mayApprove(
	policy: Policy,
	kind: RequestKind,
	collectionId: string,
	fieldSlugs: string[] = []
): boolean {
	if (!policy.modules.cms) return false;
	const r = collectionRule(policy, collectionId);
	if (r.access !== 'edit' || r.writeMode !== 'direct') return false;
	const right = RIGHT_FOR[kind];
	if (right !== 'edit' && !r[right]) return false;
	return fieldSlugs.every((slug) => fieldMode(r, slug) === 'edit');
}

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
