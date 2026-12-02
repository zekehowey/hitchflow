// A stateful CMS for the mock Webflow API: collections with every common field type and
// enough items to exercise paging, plus the item endpoints Hitchflow uses (list, get, bulk
// update, insert, delete, publish, unpublish). Deterministic, so tests can rely on it.

export interface MockField {
	id: string;
	slug: string;
	displayName: string;
	type: string;
	isRequired: boolean;
	isEditable: boolean;
	helpText: string | null;
	validations: Record<string, unknown> | null;
}

export interface MockItem {
	id: string;
	cmsLocaleId: string | null;
	lastPublished: string | null;
	lastUpdated: string;
	createdOn: string;
	isArchived: boolean;
	isDraft: boolean;
	fieldData: Record<string, unknown> & { name: string; slug: string };
}

export interface MockCollection {
	id: string;
	siteId: string;
	displayName: string;
	singularName: string;
	slug: string;
	createdOn: string;
	lastUpdated: string;
	/** The site's primary CMS locale. Webflow puts it on every item, localized site or not. */
	cmsLocaleId: string;
	fields: MockField[];
	items: MockItem[];
	/** Secondary CMS locales the collection is translated into (Localization). */
	locales?: string[];
	/** Each item's version in a secondary locale: only the fields set there; the rest follow the primary. */
	variants?: Record<string, Record<string, MockVariant>>;
}

export interface MockVariant {
	fieldData: Record<string, unknown>;
	isDraft: boolean;
	lastUpdated: string;
	lastPublished: string | null;
}

function rng(seed: number) {
	let s = seed >>> 0;
	return () => {
		s = (s * 1664525 + 1013904223) >>> 0;
		return s / 2 ** 32;
	};
}

let counter = 0;
export function hexId(prefix = '6') {
	counter++;
	return (prefix + counter.toString(16).padStart(23, '0')).slice(0, 24);
}

const field = (
	slug: string,
	displayName: string,
	type: string,
	extra: Partial<MockField> = {}
): MockField => ({
	id: hexId('f'),
	slug,
	displayName,
	type,
	isRequired: false,
	isEditable: true,
	helpText: null,
	validations: null,
	...extra
});

const base = () => [
	field('name', 'Name', 'PlainText', { isRequired: true }),
	field('slug', 'Slug', 'PlainText', { isRequired: true, helpText: 'Part of the page URL.' })
];

const slugify = (s: string) =>
	s
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/(^-|-$)/g, '');

const WORDS =
	'launch guide brand story design spring growth playbook studio craft remote team product insight field notes webflow motion color type system scale pricing journey client wins'.split(
		' '
	);

function title(r: () => number, n = 3) {
	return Array.from({ length: n }, () => WORDS[Math.floor(r() * WORDS.length)])
		.map((w) => w[0].toUpperCase() + w.slice(1))
		.join(' ');
}

const day = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString();

function makeItems(
	cmsLocaleId: string,
	count: number,
	r: () => number,
	fieldData: (i: number) => Record<string, unknown>,
	names: (i: number) => string
): MockItem[] {
	return Array.from({ length: count }, (_, i) => {
		const name = names(i);
		const status = r();
		const published = status < 0.65;
		const changes = published && status > 0.55;
		const created = day(i);
		const updated = day(i + 20);
		return {
			id: hexId('7'),
			cmsLocaleId,
			createdOn: created,
			lastUpdated: updated,
			// Published items went live after their last save, except those with changes since.
			lastPublished: published ? (changes ? day(i + 10) : day(i + 21)) : null,
			isDraft: changes || (!published && status < 0.9),
			isArchived: status > 0.97,
			fieldData: { name, slug: `${slugify(name)}-${i + 1}`, ...fieldData(i) }
		};
	});
}

function collection(
	cmsLocaleId: string,
	siteId: string,
	displayName: string,
	singularName: string,
	fields: MockField[]
): MockCollection {
	return {
		id: hexId('c'),
		siteId,
		cmsLocaleId,
		displayName,
		singularName,
		slug: slugify(displayName),
		createdOn: day(0),
		lastUpdated: day(30),
		fields,
		items: []
	};
}

/** The fixture CMS for the mock's sites, keyed by Webflow site id. */
export function buildMockCms(siteIds: string[]): MockCollection[] {
	const r = rng(42);
	const out: MockCollection[] = [];
	const [first, second] = siteIds;
	const firstLocale = hexId('1');
	const secondLocale = hexId('1');

	if (first) {
		const authors = collection(firstLocale, first, 'Authors', 'Author', [
			...base(),
			field('bio', 'Bio', 'PlainText'),
			field('avatar', 'Avatar', 'Image'),
			field('email', 'Email', 'Email')
		]);
		const people = [
			'Ada Lovelace',
			'Grace Hopper',
			'Alan Kay',
			'Margaret Hamilton',
			'Linus Pauling'
		];
		authors.items = makeItems(
			firstLocale,
			5,
			r,
			(i) => ({
				bio: `${people[i]} writes about product and design.`,
				avatar: {
					fileId: hexId('a'),
					url: `https://picsum.photos/seed/author${i}/200/200`,
					alt: people[i]
				},
				email: `${slugify(people[i])}@example.com`
			}),
			(i) => people[i]
		).map((item) => ({ ...item, isDraft: false, isArchived: false, lastPublished: day(40) }));

		const categories = collection(firstLocale, first, 'Categories', 'Category', [
			...base(),
			field('color', 'Color', 'Color'),
			field('description', 'Description', 'PlainText')
		]);
		const cats = ['Design', 'Engineering', 'Marketing', 'Company', 'Customers', 'Guides'];
		const palette = ['#e11d48', '#2563eb', '#16a34a', '#d97706', '#7c3aed', '#0891b2'];
		categories.items = makeItems(
			firstLocale,
			6,
			r,
			(i) => ({ color: palette[i], description: `Posts about ${cats[i].toLowerCase()}.` }),
			(i) => cats[i]
		).map((item) => ({ ...item, isDraft: false, isArchived: false, lastPublished: day(40) }));

		const stages = [
			{ id: hexId('o'), name: 'Idea' },
			{ id: hexId('o'), name: 'Writing' },
			{ id: hexId('o'), name: 'Ready' }
		];
		const posts = collection(firstLocale, first, 'Blog Posts', 'Blog Post', [
			...base(),
			field('summary', 'Summary', 'PlainText', { helpText: 'One or two sentences for listings.' }),
			field('body', 'Body', 'RichText'),
			field('author', 'Author', 'Reference', { validations: { collectionId: authors.id } }),
			field('categories', 'Categories', 'MultiReference', {
				validations: { collectionId: categories.id }
			}),
			field('cover', 'Cover image', 'Image'),
			field('gallery', 'Gallery', 'MultiImage'),
			field('published-on', 'Published on', 'DateTime'),
			field('featured', 'Featured', 'Switch'),
			field('reading-time', 'Reading time (minutes)', 'Number'),
			field('stage', 'Stage', 'Option', { validations: { options: stages } }),
			field('external-link', 'External link', 'Link'),
			field('video', 'Video', 'VideoLink'),
			field('contact-email', 'Contact email', 'Email'),
			field('contact-phone', 'Contact phone', 'Phone'),
			field('accent', 'Accent color', 'Color'),
			field('attachment', 'Attachment', 'File')
		]);
		posts.items = makeItems(
			firstLocale,
			120,
			r,
			(i) => ({
				summary: `A short look at ${title(r, 2).toLowerCase()} and what it means for teams.`,
				body: `<h2>${title(r)}</h2><p>${title(r, 8)}. This post covers ${title(r, 3).toLowerCase()}.</p><ul><li>${title(r, 2)}</li><li>${title(r, 2)}</li></ul>`,
				author: authors.items[i % authors.items.length].id,
				categories: [categories.items[i % 6].id, categories.items[(i + 2) % 6].id],
				cover: { fileId: hexId('a'), url: `https://picsum.photos/seed/post${i}/1200/630`, alt: '' },
				gallery: [],
				'published-on': day(i + 10),
				featured: i % 7 === 0,
				'reading-time': 3 + (i % 9),
				stage: stages[i % 3].id,
				'external-link': i % 5 === 0 ? 'https://webflow.com' : null,
				video: null,
				'contact-email': null,
				'contact-phone': null,
				accent: palette[i % palette.length],
				attachment: null
			}),
			() => title(r, 3 + Math.floor(r() * 3))
		);
		out.push(authors, categories, posts);
	}

	if (second) {
		const team = collection(secondLocale, second, 'Team Members', 'Team Member', [
			...base(),
			field('role', 'Role', 'PlainText'),
			field('photo', 'Photo', 'Image'),
			field('bio', 'Bio', 'RichText')
		]);
		team.items = makeItems(
			secondLocale,
			8,
			r,
			(i) => ({
				role: ['Designer', 'Engineer', 'Writer', 'Lead'][i % 4],
				photo: null,
				bio: `<p>${title(r, 6)}.</p>`
			}),
			(i) => `Team member ${i + 1}`
		);
		const studies = collection(secondLocale, second, 'Case Studies', 'Case Study', [
			...base(),
			field('client', 'Client', 'PlainText', { isRequired: true }),
			field('result', 'Result', 'PlainText'),
			field('story', 'Story', 'RichText')
		]);
		studies.items = makeItems(
			secondLocale,
			12,
			r,
			(i) => ({
				client: `Client ${i + 1}`,
				result: `${10 + i * 3}% more signups`,
				story: `<p>${title(r, 10)}.</p>`
			}),
			() => title(r, 3)
		);
		out.push(team, studies);
	}
	return out;
}

export interface MockLocale {
	id: string;
	cmsLocaleId: string;
	enabled: boolean;
	displayName: string;
	redirect: boolean;
	subdirectory: string;
	tag: string;
}

/**
 * Turns on Localization for a site: English primary, French and German secondary, with a few
 * Blog Posts already translated. Returns the site's `locales` for GET /sites/{site_id}.
 */
export function localizeMockCms(
	cms: MockCollection[],
	siteId: string
): { primary: MockLocale; secondary: MockLocale[] } | null {
	const own = cms.filter((c) => c.siteId === siteId);
	if (!own.length) return null;
	const primaryCms = own[0].cmsLocaleId;
	const derive = (n: string) => `${primaryCms.slice(0, -2)}${n}`;
	const locale = (tag: string, name: string, n: string, primary = false): MockLocale => ({
		id: primary ? `l${primaryCms.slice(1)}` : `l${derive(n).slice(1)}`,
		cmsLocaleId: primary ? primaryCms : derive(n),
		enabled: true,
		displayName: name,
		redirect: true,
		subdirectory: primary ? '' : tag,
		tag
	});
	const en = locale('en', 'English', '', true);
	const fr = locale('fr', 'French', 'f1');
	const de = locale('de', 'German', 'd1');
	for (const c of own) {
		c.locales = [fr.cmsLocaleId, de.cmsLocaleId];
		c.variants = {};
	}
	const posts = own.find((c) => c.slug === 'blog-posts');
	// Translated an hour after the original was last saved; the fifth was edited again since.
	const at = (item: MockItem, i: number) =>
		new Date(Date.parse(item.lastUpdated) + (i === 4 ? -1 : 1) * 3_600_000).toISOString();
	posts?.items.slice(0, 8).forEach((item, i) => {
		const fieldData: Record<string, unknown> = { name: `Article : ${item.fieldData.name}` };
		// The first five are fully translated, the rest only have their title.
		if (i < 5) {
			fieldData.slug = `fr-${item.fieldData.slug}`;
			fieldData.summary = `Un aperçu de ${String(item.fieldData.name).toLowerCase()}.`;
			fieldData.body = `<h2>${item.fieldData.name}</h2><p>Traduction de cet article.</p>`;
		}
		posts.variants![item.id] = {
			[fr.cmsLocaleId]: {
				fieldData,
				isDraft: false,
				lastUpdated: at(item, i),
				lastPublished: at(item, i)
			}
		};
	});
	posts?.items.slice(0, 2).forEach((item, i) => {
		posts.variants![item.id][de.cmsLocaleId] = {
			fieldData: { name: `Beitrag: ${item.fieldData.name}` },
			isDraft: false,
			lastUpdated: at(item, i),
			lastPublished: at(item, i)
		};
	});
	return { primary: en, secondary: [fr, de] };
}

/** An item as a secondary locale sees it: its own fields over the primary's. */
export function localizedItem(c: MockCollection, item: MockItem, cmsLocaleId: string): MockItem {
	const v = c.variants?.[item.id]?.[cmsLocaleId];
	return {
		...item,
		cmsLocaleId,
		fieldData: { ...item.fieldData, ...(v?.fieldData ?? {}) } as MockItem['fieldData'],
		isDraft: v?.isDraft ?? item.isDraft,
		lastUpdated: v?.lastUpdated ?? item.lastUpdated,
		lastPublished: v?.lastPublished ?? item.lastPublished
	};
}

function variantOf(c: MockCollection, item: MockItem, cmsLocaleId: string): MockVariant {
	c.variants ??= {};
	const forItem = (c.variants[item.id] ??= {});
	return (forItem[cmsLocaleId] ??= {
		fieldData: {},
		isDraft: item.isDraft,
		lastUpdated: item.lastUpdated,
		lastPublished: item.lastPublished
	});
}

/** Applies Webflow's write rules to the mock state. */
export const cmsOps = {
	/** Updates items in a secondary locale. */
	updateLocale(
		c: MockCollection,
		cmsLocaleId: string,
		changes: { id: string; fieldData?: Record<string, unknown>; isDraft?: boolean }[]
	) {
		const now = new Date().toISOString();
		return changes.map((change) => {
			const item = c.items.find((i) => i.id === change.id);
			if (!item) throw Object.assign(new Error(`Item ${change.id} not found`), { status: 404 });
			const v = variantOf(c, item, cmsLocaleId);
			Object.assign(v.fieldData, change.fieldData ?? {});
			if (change.isDraft !== undefined) v.isDraft = change.isDraft;
			v.lastUpdated = now;
			return localizedItem(c, item, cmsLocaleId);
		});
	},
	/** Publishes items in the given secondary locales. */
	publishLocales(c: MockCollection, entries: { id: string; cmsLocaleIds?: string[] }[]) {
		const now = new Date().toISOString();
		for (const entry of entries) {
			const item = c.items.find((i) => i.id === entry.id);
			if (!item) continue;
			for (const loc of entry.cmsLocaleIds ?? []) {
				if (loc === c.cmsLocaleId) {
					item.lastPublished = now;
					item.isDraft = false;
					continue;
				}
				const v = variantOf(c, item, loc);
				v.lastPublished = now;
				v.isDraft = false;
			}
		}
		return entries.map((e) => e.id);
	},
	list(c: MockCollection, offset: number, limit: number) {
		return {
			items: c.items.slice(offset, offset + limit),
			pagination: { limit, offset, total: c.items.length }
		};
	},
	update(
		c: MockCollection,
		changes: {
			id: string;
			fieldData?: Record<string, unknown>;
			isDraft?: boolean;
			isArchived?: boolean;
		}[]
	) {
		const now = new Date().toISOString();
		return changes.map((change) => {
			const item = c.items.find((i) => i.id === change.id);
			if (!item) throw Object.assign(new Error(`Item ${change.id} not found`), { status: 404 });
			Object.assign(item.fieldData, change.fieldData ?? {});
			if (change.isDraft !== undefined) item.isDraft = change.isDraft;
			if (change.isArchived !== undefined) item.isArchived = change.isArchived;
			item.lastUpdated = now;
			return item;
		});
	},
	insert(c: MockCollection, entries: { fieldData: Record<string, unknown>; isDraft?: boolean }[]) {
		const now = new Date().toISOString();
		return entries.map((entry) => {
			const item: MockItem = {
				id: hexId('7'),
				cmsLocaleId: c.cmsLocaleId,
				createdOn: now,
				lastUpdated: now,
				lastPublished: null,
				isArchived: false,
				isDraft: entry.isDraft ?? true,
				fieldData: { name: '', slug: '', ...entry.fieldData } as MockItem['fieldData']
			};
			c.items.push(item);
			return item;
		});
	},
	remove(c: MockCollection, ids: string[]) {
		c.items = c.items.filter((i) => !ids.includes(i.id));
	},
	publish(c: MockCollection, ids: string[]) {
		const now = new Date().toISOString();
		for (const item of c.items.filter((i) => ids.includes(i.id))) {
			item.lastPublished = now;
			item.isDraft = false;
		}
		return ids;
	},
	unpublish(c: MockCollection, ids: string[]) {
		for (const item of c.items.filter((i) => ids.includes(i.id))) {
			item.lastPublished = null;
			item.isDraft = true;
		}
	}
};
