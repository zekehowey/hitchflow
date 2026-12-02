// Webflow pages and components: page settings, and static content (DOM nodes and component
// properties), in the primary locale or a secondary one. Pages and components address locales by
// Webflow's locale `id` (not the CMS locale id).
import { error } from '@sveltejs/kit';
import * as v from 'valibot';
import { WebflowApiError, type WebflowClient } from './client';
import type { ComponentProperty, DomNode } from '../../static-content';

export interface WebflowPage {
	id: string;
	/** The Webflow site the page belongs to. */
	siteId?: string;
	title?: string;
	slug?: string;
	parentId?: string | null;
	collectionId?: string | null;
	lastUpdated?: string;
	archived?: boolean;
	draft?: boolean;
	publishedPath?: string | null;
	/** A page branch's copy of a page (Enterprise page branching): not a page of its own. */
	isBranch?: boolean;
	seo?: { title?: string | null; description?: string | null } | null;
	openGraph?: {
		title?: string | null;
		titleCopied?: boolean | null;
		description?: string | null;
		descriptionCopied?: boolean | null;
	} | null;
}

const UTILITY = new Set(['404', '401', 'search', 'password']);

/** The fields people edit, flattened, as the editor and the bulk table use them. */
export function pageView(p: WebflowPage) {
	const path = p.publishedPath || (p.slug ? `/${p.slug}` : '/');
	const kind = p.collectionId
		? ('template' as const)
		: path === '/'
			? ('home' as const)
			: UTILITY.has(p.slug ?? '')
				? ('utility' as const)
				: ('page' as const);
	return {
		id: p.id,
		title: p.title ?? '',
		slug: p.slug ?? '',
		path,
		parentId: p.parentId ?? null,
		collectionId: p.collectionId ?? null,
		kind,
		draft: !!p.draft,
		archived: !!p.archived,
		lastUpdated: p.lastUpdated ?? null,
		seoTitle: p.seo?.title ?? '',
		seoDescription: p.seo?.description ?? '',
		ogTitle: p.openGraph?.title ?? '',
		ogTitleCopied: p.openGraph?.titleCopied ?? true,
		ogDescription: p.openGraph?.description ?? '',
		ogDescriptionCopied: p.openGraph?.descriptionCopied ?? true,
		/** Home, collection templates and utility pages keep their slug. */
		slugLocked: kind !== 'page'
	};
}
export type PageView = ReturnType<typeof pageView>;

/** Turns a Webflow error on a page or component into a message for the person who clicked. */
export function explainPages(e: unknown, what = 'page'): never {
	if (e instanceof WebflowApiError) {
		if (e.isAuthError) error(400, "Webflow rejected this site's token. Reconnect the site.");
		if (e.isForbidden) {
			error(
				403,
				`This site's Webflow token can't edit ${what}s. Reconnect it with ${what === 'component' ? 'components' : 'pages'}:write.`
			);
		}
		if (e.status === 404) error(404, `That ${what} is gone from Webflow.`);
		if (e.status === 429) error(429, 'Webflow is busy for this site. Try again in a moment.');
		const details = (e.details ?? [])
			.map((d) =>
				d && typeof d === 'object' ? String((d as { description?: string }).description ?? '') : ''
			)
			.filter(Boolean);
		error(e.status >= 500 ? 502 : 400, `Webflow said: ${[e.message, ...details].join(' — ')}`);
	}
	throw e;
}

const locale = (localeId?: string | null) => (localeId ? { localeId } : {});

/**
 * One page of the site `webflowSiteId`, or a 404. A token can reach several sites, so a page id is
 * only trusted once Webflow says the page is on the site the person is working on.
 */
export async function fetchPage(
	client: WebflowClient,
	webflowSiteId: string,
	pageId: string,
	localeId?: string | null
) {
	let page: WebflowPage;
	try {
		page = await client.request<WebflowPage>('GET', `/pages/${encodeURIComponent(pageId)}`, {
			query: locale(localeId)
		});
	} catch (e) {
		explainPages(e);
	}
	if (page.siteId !== webflowSiteId) error(404, 'That page is not on this site.');
	return page;
}

const Slug = v.pipe(
	v.string(),
	v.trim(),
	v.maxLength(256),
	v.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and hyphens.')
);
const Text = (max: number) => v.pipe(v.string(), v.maxLength(max));
export const PageChanges = v.object({
	title: v.optional(
		v.pipe(v.string(), v.trim(), v.minLength(1, 'Give the page a title.'), v.maxLength(256))
	),
	slug: v.optional(Slug),
	seoTitle: v.optional(Text(500)),
	seoDescription: v.optional(Text(2000)),
	ogTitle: v.optional(Text(500)),
	ogTitleCopied: v.optional(v.boolean()),
	ogDescription: v.optional(Text(2000)),
	ogDescriptionCopied: v.optional(v.boolean())
});
export type PageChanges = v.InferOutput<typeof PageChanges>;
export type PageField = keyof PageChanges;

/** Webflow's page update body for the changed fields. */
function body(changes: PageChanges, current: PageView) {
	const out: Record<string, unknown> = {};
	if (changes.title !== undefined) out.title = changes.title;
	if (changes.slug !== undefined) out.slug = changes.slug;
	if (changes.seoTitle !== undefined || changes.seoDescription !== undefined) {
		out.seo = {
			title: changes.seoTitle ?? current.seoTitle,
			description: changes.seoDescription ?? current.seoDescription
		};
	}
	const og: PageField[] = ['ogTitle', 'ogTitleCopied', 'ogDescription', 'ogDescriptionCopied'];
	if (og.some((k) => changes[k] !== undefined)) {
		out.openGraph = {
			title: changes.ogTitle ?? current.ogTitle,
			titleCopied: changes.ogTitleCopied ?? current.ogTitleCopied,
			description: changes.ogDescription ?? current.ogDescription,
			descriptionCopied: changes.ogDescriptionCopied ?? current.ogDescriptionCopied
		};
	}
	return out;
}

/**
 * Applies changes to one page (in a secondary locale with `localeId`) if nobody changed the same
 * fields since `base` was read.
 */
export async function applyPageChanges(
	client: WebflowClient,
	webflowSiteId: string,
	pageId: string,
	changes: PageChanges,
	base: Partial<Record<PageField, unknown>>,
	localeId?: string | null
) {
	const current = pageView(await fetchPage(client, webflowSiteId, pageId, localeId));
	const fields = Object.keys(changes) as PageField[];
	const conflicts = fields.filter(
		(f) => f in base && base[f] !== current[f] && changes[f] !== current[f]
	);
	if (conflicts.length) return { ok: false as const, conflicts, current };
	if (changes.slug !== undefined && current.slugLocked && changes.slug !== current.slug) {
		error(400, "This page's address can't be changed.");
	}
	const update = body(changes, current);
	if (!Object.keys(update).length) return { ok: true as const, page: current };
	try {
		const saved = await client.request<WebflowPage>('PUT', `/pages/${encodeURIComponent(pageId)}`, {
			query: locale(localeId),
			body: update
		});
		return { ok: true as const, page: pageView({ ...saved, id: saved.id ?? pageId }) };
	} catch (e) {
		explainPages(e);
	}
}

/** All of a DOM's nodes, page by page (Webflow returns up to 100 at a time). */
async function readDom(client: WebflowClient, path: string, localeId?: string | null) {
	const nodes: DomNode[] = [];
	for (let offset = 0; offset < 5000; offset += 100) {
		const page = await client.request<{
			nodes?: DomNode[];
			pagination?: { total?: number };
		}>('GET', path, { query: { limit: 100, offset, ...locale(localeId) } });
		nodes.push(...(page.nodes ?? []));
		const total = page.pagination?.total ?? 0;
		if ((page.nodes?.length ?? 0) < 100 || nodes.length >= total) break;
	}
	return nodes;
}

export const readPageNodes = (client: WebflowClient, pageId: string, localeId?: string | null) =>
	readDom(client, `/pages/${encodeURIComponent(pageId)}/dom`, localeId);

const componentPath = (webflowSiteId: string, componentId: string) =>
	`/sites/${encodeURIComponent(webflowSiteId)}/components/${encodeURIComponent(componentId)}`;

export const readComponentNodes = (
	client: WebflowClient,
	webflowSiteId: string,
	componentId: string,
	localeId?: string | null
) => readDom(client, `${componentPath(webflowSiteId, componentId)}/dom`, localeId);

export async function readComponentProperties(
	client: WebflowClient,
	webflowSiteId: string,
	componentId: string,
	localeId?: string | null
) {
	const result = await client.request<{ name?: string | null; properties?: ComponentProperty[] }>(
		'GET',
		`${componentPath(webflowSiteId, componentId)}/properties`,
		{ query: locale(localeId) }
	);
	return result.properties ?? [];
}

export interface WebflowComponent {
	id: string;
	name?: string;
	group?: string;
	description?: string;
	readonly?: boolean;
}

export async function listComponents(client: WebflowClient, webflowSiteId: string) {
	const all: WebflowComponent[] = [];
	for (let offset = 0; offset < 2000; offset += 100) {
		const page = await client.request<{ components?: WebflowComponent[] }>(
			'GET',
			`/sites/${encodeURIComponent(webflowSiteId)}/components`,
			{ query: { limit: 100, offset } }
		);
		all.push(...(page.components ?? []));
		if ((page.components?.length ?? 0) < 100) break;
	}
	return all;
}

/** Writes node updates in a secondary locale, at most 1000 per request as Webflow allows. */
export async function writeNodes(
	client: WebflowClient,
	path: string,
	localeId: string,
	nodes: unknown[]
) {
	for (let i = 0; i < nodes.length; i += 1000) {
		await client.request('POST', path, {
			query: { localeId },
			body: { nodes: nodes.slice(i, i + 1000) }
		});
	}
}

export const pageDomPath = (pageId: string) => `/pages/${encodeURIComponent(pageId)}/dom`;
export const componentDomPath = (webflowSiteId: string, componentId: string) =>
	`${componentPath(webflowSiteId, componentId)}/dom`;
export const componentPropertiesPath = (webflowSiteId: string, componentId: string) =>
	`${componentPath(webflowSiteId, componentId)}/properties`;
