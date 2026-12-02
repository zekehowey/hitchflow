// Static pages for the mock Webflow API: metadata (title, slug, SEO, Open Graph), page content
// (text nodes) and JSON-LD schema markup (a beta endpoint).
import type { MockCollection } from './cms.ts';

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
	nodes: { id: string; type: 'text'; text: { html: string; text: string } }[];
	jsonLdSchema: Record<string, unknown> | null;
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
		const add = (
			key: string,
			title: string,
			slug: string,
			publishedPath: string,
			extra: Partial<MockPage> = {},
			text: string[] = []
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
				nodes: text.map((t, i) => ({
					id: `${id}-n${i}`,
					type: 'text' as const,
					text: { html: `<p>${t}</p>`, text: t }
				})),
				jsonLdSchema: null,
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
			['Build better websites', 'Acme helps teams ship sites their clients love.']
		);
		add('0002', 'About', 'about', '/about', {}, [
			'About us',
			'We have built for the web since 2009.'
		]);
		add('0003', 'Pricing', 'pricing', '/pricing', {}, ['Pricing', 'Simple plans for every team.']);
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

export function pageJson({ nodes: _n, jsonLdSchema: _s, ...page }: MockPage) {
	return page;
}
