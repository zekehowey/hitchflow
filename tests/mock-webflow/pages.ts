// Static pages for the mock Webflow API: metadata (title, slug, SEO, Open Graph), page content
// (DOM nodes: text, component instances, form fields), JSON-LD schema markup (a beta endpoint),
// components (their DOM and properties), and, on localized sites, each secondary locale's version.
import type { MockCollection, MockLocale } from './cms.ts';

export type MockNode =
	| { id: string; type: 'text'; text: { html: string; text: string } }
	| { id: string; type: 'image'; image: { alt: string; assetId: string } }
	| {
			id: string;
			type: 'component-instance';
			componentId: string;
			propertyOverrides: {
				propertyId: string;
				type: string;
				label: string;
				text: { html: string | null; text: string };
			}[];
	  }
	| { id: string; type: 'text-input'; placeholder: string }
	| { id: string; type: 'select'; choices: { value: string; text: string }[] }
	| { id: string; type: 'submit-button'; value: string; waitingText: string }
	| { id: string; type: 'search-button'; value: string };

/** A secondary locale's version: page settings and nodes that differ from the primary's. */
export interface MockLocalized {
	title?: string;
	slug?: string;
	seo?: { title: string; description: string };
	openGraph?: MockPage['openGraph'];
	nodes: Record<string, MockNode>;
	properties?: Record<string, { html: string | null; text: string }>;
	lastUpdated?: string;
}

export interface MockPage {
	id: string;
	siteId: string;
	title: string;
	slug: string;
	parentId: string | null;
	collectionId: string | null;
	createdOn: string;
	lastUpdated: string;
	archived: boolean;
	draft: boolean;
	canBranch: boolean;
	isBranch: boolean;
	seo: { title: string; description: string };
	openGraph: {
		title: string;
		titleCopied: boolean;
		description: string;
		descriptionCopied: boolean;
	};
	localeId: string | null;
	publishedPath: string;
	nodes: MockNode[];
	jsonLdSchema: Record<string, unknown> | null;
	locales: Record<string, MockLocalized>;
}

export interface MockComponent {
	id: string;
	siteId: string;
	name: string;
	group: string;
	description: string;
	readonly: boolean;
	nodes: MockNode[];
	properties: {
		propertyId: string;
		type: string;
		label: string;
		text: { html: string | null; text: string };
	}[];
	locales: Record<string, MockLocalized>;
}

const text = (id: string, html: string): MockNode => ({
	id,
	type: 'text',
	text: { html, text: html.replace(/<[^>]*>/g, '') }
});

export function buildMockComponents(sites: { id: string }[]) {
	const components = new Map<string, MockComponent>();
	for (const site of sites) {
		const short = site.id.slice(-6);
		const id = (key: string) => `${short}c${key}`.padEnd(24, '0');
		const add = (c: Omit<MockComponent, 'siteId' | 'locales' | 'readonly' | 'description'>) =>
			components.set(c.id, {
				...c,
				siteId: site.id,
				description: '',
				readonly: false,
				locales: {}
			});
		add({
			id: id('nav'),
			name: 'Navbar',
			group: 'Navigation',
			nodes: [
				text(`${id('nav')}-n0`, '<a href="/">Home</a>'),
				text(`${id('nav')}-n1`, '<a href="/about">About</a>'),
				text(`${id('nav')}-n2`, '<a href="/pricing">Pricing</a>'),
				{ id: `${id('nav')}-n3`, type: 'search-button', value: 'Search' }
			],
			properties: []
		});
		add({
			id: id('cta'),
			name: 'Call to action',
			group: 'Sections',
			nodes: [text(`${id('cta')}-n0`, '<p>Questions? We answer within a day.</p>')],
			properties: [
				{
					propertyId: `${id('cta')}-heading`,
					type: 'Plain Text',
					label: 'Heading',
					text: { html: null, text: 'Ready to start?' }
				},
				{
					propertyId: `${id('cta')}-body`,
					type: 'Rich Text',
					label: 'Body',
					text: {
						html: '<p>Try it free for <strong>14 days</strong>.</p>',
						text: 'Try it free for 14 days.'
					}
				},
				{
					propertyId: `${id('cta')}-button`,
					type: 'Plain Text',
					label: 'Button label',
					text: { html: null, text: 'Get started' }
				}
			]
		});
		add({
			id: id('foot'),
			name: 'Footer',
			group: 'Navigation',
			nodes: [
				text(`${id('foot')}-n0`, '<p>© Acme Inc. All rights reserved.</p>'),
				text(`${id('foot')}-n1`, '<p>Made with care in <em>Berlin</em>.</p>')
			],
			properties: []
		});
	}
	return components;
}

export function buildMockPages(
	sites: { id: string; shortName: string; displayName: string }[],
	collections: MockCollection[],
	now: () => number
) {
	const pages = new Map<string, MockPage>();
	const at = new Date(now() - 7 * 86400_000).toISOString();
	for (const site of sites) {
		const short = site.id.slice(-6);
		const cta = `${short}ccta`.padEnd(24, '0');
		const add = (
			key: string,
			title: string,
			slug: string,
			publishedPath: string,
			extra: Partial<MockPage> = {},
			content: (string | ((id: string) => MockNode))[] = []
		) => {
			const id = `${short}p${key}`.padEnd(24, '0');
			const seoTitle = extra.seo?.title ?? `${title} | ${site.displayName}`;
			pages.set(id, {
				id,
				siteId: site.id,
				title,
				slug,
				parentId: null,
				collectionId: null,
				createdOn: at,
				lastUpdated: at,
				archived: false,
				draft: false,
				canBranch: false,
				isBranch: false,
				seo: { title: seoTitle, description: '' },
				openGraph: { title: '', titleCopied: true, description: '', descriptionCopied: true },
				localeId: null,
				publishedPath,
				nodes: content.map((c, i) =>
					typeof c === 'string' ? text(`${id}-n${i}`, `<p>${c}</p>`) : c(`${id}-n${i}`)
				),
				jsonLdSchema: null,
				locales: {},
				...extra
			});
		};
		add(
			'0001',
			'Home',
			'',
			'/',
			{
				seo: {
					title: `${site.displayName}: build better websites`,
					description: 'Teams ship sites their clients love.'
				}
			},
			[
				(id) => text(id, '<h1>Build better websites</h1>'),
				'Acme helps teams ship sites their clients love.',
				(id) => ({ id, type: 'image', image: { alt: 'A team at work', assetId: 'asset-hero' } }),
				(id) => ({
					id,
					type: 'component-instance',
					componentId: cta,
					propertyOverrides: [
						{
							propertyId: `${cta}-heading`,
							type: 'Plain Text',
							label: 'Heading',
							text: { html: null, text: 'Start your project today' }
						}
					]
				}),
				(id) => ({ id, type: 'text-input', placeholder: 'Your email' }),
				(id) => ({ id, type: 'submit-button', value: 'Subscribe', waitingText: 'Please wait…' })
			]
		);
		add('0002', 'About', 'about', '/about', {}, [
			(id) => text(id, '<h1>About us</h1>'),
			'We have built for the web since 2009.'
		]);
		add('0003', 'Pricing', 'pricing', '/pricing', {}, [
			(id) => text(id, '<h1>Pricing</h1>'),
			'Simple plans for every team.',
			(id) => ({
				id,
				type: 'select',
				choices: [
					{ value: 'monthly', text: 'Monthly' },
					{ value: 'yearly', text: 'Yearly (save 20%)' }
				]
			})
		]);
		add('0004', 'Blog', 'blog', '/blog', { parentId: `${short}folder-resources` }, [
			'Latest posts'
		]);
		add('0005', 'Case studies', 'case-studies', '/resources/case-studies', {
			parentId: `${short}folder-resources`
		});
		add('0006', 'Careers', 'careers', '/careers', { draft: true });
		add('0007', 'Old landing page', 'old-landing', '/old-landing', { archived: true });
		add('0008', '404', '404', '/404', { seo: { title: 'Page not found', description: '' } });
		for (const c of collections.filter((c) => c.siteId === site.id)) {
			add(`c${c.id.slice(-4)}`, `${c.displayName} Template`, `detail_${c.slug}`, `/${c.slug}`, {
				collectionId: c.id
			});
		}
	}
	return pages;
}

/** Some French already done: the home page's title and heading, and the navbar's first link. */
export function seedStaticTranslations(
	pages: Map<string, MockPage>,
	components: Map<string, MockComponent>,
	siteId: string,
	locales: { primary: MockLocale; secondary: MockLocale[] }
) {
	const fr = locales.secondary.find((l) => l.tag === 'fr');
	if (!fr) return;
	const home = [...pages.values()].find((p) => p.siteId === siteId && p.publishedPath === '/');
	if (home) {
		home.locales[fr.id] = {
			title: 'Accueil',
			seo: { title: 'Acme : de meilleurs sites web', description: '' },
			nodes: { [home.nodes[0].id]: text(home.nodes[0].id, '<h1>Créez de meilleurs sites web</h1>') }
		};
	}
	const nav = [...components.values()].find((c) => c.siteId === siteId && c.name === 'Navbar');
	if (nav) {
		nav.locales[fr.id] = {
			nodes: { [nav.nodes[0].id]: text(nav.nodes[0].id, '<a href="/fr">Accueil</a>') }
		};
	}
}

/** The nodes as a locale sees them: its own versions over the primary's. */
export function localizedNodes(
	owner: { nodes: MockNode[]; locales: Record<string, MockLocalized> },
	localeId: string | null
): MockNode[] {
	const own = localeId ? owner.locales[localeId]?.nodes : undefined;
	return owner.nodes.map((n) => own?.[n.id] ?? n);
}

export function pageJson(
	{ nodes: _n, jsonLdSchema: _s, locales, ...page }: MockPage,
	localeId: string | null = null
) {
	const own = localeId ? locales[localeId] : undefined;
	return {
		...page,
		localeId,
		title: own?.title ?? page.title,
		slug: own?.slug ?? page.slug,
		seo: own?.seo ?? page.seo,
		openGraph: own?.openGraph ?? page.openGraph,
		lastUpdated: own?.lastUpdated ?? page.lastUpdated
	};
}

/** Applies Webflow's node update body to a locale's version; an error message for a bad one. */
export function updateNodes(
	owner: { nodes: MockNode[]; locales: Record<string, MockLocalized> },
	localeId: string,
	updates: Record<string, unknown>[],
	at: string
): string | null {
	const current = localizedNodes(owner, localeId);
	const byId = new Map(current.map((n) => [n.id, n]));
	const next: Record<string, MockNode> = {};
	for (const u of updates) {
		const node = byId.get(String(u.nodeId));
		if (!node) return `Node ${String(u.nodeId)} not found`;
		const copy = structuredClone(node);
		if (copy.type === 'text' && typeof u.text === 'string') {
			copy.text = { html: u.text, text: u.text.replace(/<[^>]*>/g, '') };
		} else if (copy.type === 'component-instance' && Array.isArray(u.propertyOverrides)) {
			for (const o of u.propertyOverrides as { propertyId: string; text: string }[]) {
				const existing = copy.propertyOverrides.find((p) => p.propertyId === o.propertyId);
				if (!existing) return `Property ${o.propertyId} is not overridden on node ${copy.id}`;
				existing.text = /rich/i.test(existing.type)
					? { html: o.text, text: o.text.replace(/<[^>]*>/g, '') }
					: { html: null, text: o.text };
			}
		} else if (copy.type === 'text-input' && typeof u.placeholder === 'string') {
			copy.placeholder = u.placeholder;
		} else if (copy.type === 'select' && Array.isArray(u.choices)) {
			copy.choices = (u.choices as { value: string; text: string }[]).map((c) => ({
				value: c.value,
				text: c.text
			}));
		} else if (copy.type === 'submit-button' && ('value' in u || 'waitingText' in u)) {
			if (typeof u.value === 'string') copy.value = u.value;
			if (typeof u.waitingText === 'string') copy.waitingText = u.waitingText;
		} else if (copy.type === 'search-button' && typeof u.value === 'string') {
			copy.value = u.value;
		} else {
			return `Node ${copy.id} (${copy.type}) can't be updated that way`;
		}
		next[copy.id] = copy;
	}
	const own = (owner.locales[localeId] ??= { nodes: {} });
	Object.assign(own.nodes, next);
	own.lastUpdated = at;
	return null;
}

export function componentJson(c: MockComponent) {
	return {
		id: c.id,
		name: c.name,
		group: c.group,
		description: c.description,
		readonly: c.readonly
	};
}

export function componentProperties(c: MockComponent, localeId: string | null) {
	const own = localeId ? c.locales[localeId]?.properties : undefined;
	return c.properties.map((p) => ({ ...p, text: own?.[p.propertyId] ?? p.text }));
}
