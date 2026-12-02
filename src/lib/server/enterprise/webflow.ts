// Webflow Enterprise site configuration: 301 redirects, robots.txt, llms.txt, well-known files
// and sitemap settings. Which of them a site has is read from Webflow (a site outside an
// Enterprise workspace answers 403; the beta parts answer 404 to workspaces without them) and
// kept on the site, re-read every few hours. Worker-safe.
import { eq } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from '../db/schema';
import { WebflowApiError, type WebflowClient } from '../webflow/client';
import {
	ENTERPRISE_PROBES,
	NOT_ENTERPRISE,
	type Redirect,
	type RobotsRules,
	type SiteEnterprise
} from '../../enterprise';

type Db = DrizzleD1Database<typeof schema>;

/** Plans and betas rarely change; re-read them at most this often. */
export const ENTERPRISE_MAX_AGE_MS = 6 * 60 * 60 * 1000;

const site = (id: string) => `/sites/${encodeURIComponent(id)}`;

/** Webflow says the site (or workspace) doesn't have this: 403, or 404 for betas. */
export function isUnavailable(e: unknown): boolean {
	return e instanceof WebflowApiError && (e.status === 403 || e.status === 404);
}

/** The scope a 403 says the token lacks, when that's why Webflow refused. */
export function missingScope(e: unknown): string | null {
	if (!(e instanceof WebflowApiError) || e.status !== 403) return null;
	if (e.code !== 'missing_scopes' && !/missing scope/i.test(e.message)) return null;
	return e.message.match(/missing scopes?:?\s*([a-z_]+:[a-z]+)/i)?.[1] ?? '';
}

/** Which Enterprise configuration the site has, read from Webflow and stored on the site. */
export async function readEnterprise(
	db: Db,
	siteId: string,
	client: WebflowClient,
	webflowSiteId: string,
	previous: SiteEnterprise | null = null,
	workspaceId: string | null = null
): Promise<SiteEnterprise> {
	const wf = site(webflowSiteId);
	const before = previous ?? NOT_ENTERPRISE;
	let result: SiteEnterprise;
	try {
		// Every token can read redirects (sites:read), so this tells Enterprise sites apart.
		await client.request('GET', `${wf}/redirects`, { priority: 'background' });
	} catch (e) {
		if (!isUnavailable(e)) throw e;
		result = { ...NOT_ENTERPRISE };
		await store(db, siteId, result);
		return result;
	}
	const missingScopes: string[] = [];
	const probe = async <T>(
		read: () => Promise<T>,
		missing: T,
		known: T,
		scope?: string
	): Promise<T> => {
		try {
			return await read();
		} catch (e) {
			const lacks = missingScope(e);
			if (lacks !== null && scope) missingScopes.push(lacks || scope);
			if (isUnavailable(e) || (e instanceof WebflowApiError && e.status === 400)) return missing;
			return known;
		}
	};
	const readable = (path: string, scope: string, known: boolean | undefined, beta = false) =>
		probe(
			() =>
				client
					.request('GET', path, { priority: 'background', query: { limit: 1 }, beta })
					.then(() => true),
			false,
			known ?? false,
			scope
		);
	const beta = { beta: true, priority: 'background' as const };
	const [robotsText, llms, sitemap, plan] = [
		await probe(
			() => client.request('GET', `${wf}/robots_txt/content`, beta).then(() => true),
			false,
			before.robotsText
		),
		await probe(
			() => client.request('GET', `${wf}/llms_txt`, beta).then(() => true),
			false,
			before.llms
		),
		await probe(
			() =>
				client
					.request('GET', `${wf}/sitemap/pages`, { ...beta, query: { limit: 1 } })
					.then(() => true),
			false,
			before.sitemap
		),
		await probe(
			() =>
				client
					.request<{ name?: string }>('GET', `${wf}/plan`, { priority: 'background' })
					.then((p) => p.name ?? null),
			null,
			before.plan
		)
	];
	// The Webflow team: the site's activity log and members, and the workspace's members and
	// audit log (which only a workspace token can read).
	const ws = workspaceId ? `/workspaces/${encodeURIComponent(workspaceId)}` : null;
	const activity = await readable(`${wf}/activity_logs`, 'site_activity:read', before.activity);
	const members = await readable(`${wf}/members`, 'site_access:read', before.members);
	const workspaceMembers = ws
		? await readable(`${ws}/members`, 'workspace_members:read', before.workspaceMembers)
		: false;
	// Not a scope a site token can be given, so a refusal isn't reported as missing.
	const auditLog = ws ? await readable(`${ws}/audit_logs`, '', before.auditLog) : false;
	// Page branching (beta): workspaces without it answer 403 or 404.
	const branches = await readable(`${wf}/branches`, 'branches:read', before.branches, true);
	result = {
		enterprise: true,
		robotsText,
		llms,
		sitemap,
		plan,
		activity,
		members,
		workspaceMembers,
		auditLog,
		branches,
		missingScopes: [...new Set(missingScopes.filter(Boolean))],
		v: ENTERPRISE_PROBES
	};
	await store(db, siteId, result);
	return result;
}

async function store(db: Db, siteId: string, value: SiteEnterprise) {
	await db
		.update(schema.sites)
		.set({ enterpriseCache: value, enterpriseAt: new Date() })
		.where(eq(schema.sites.id, siteId));
}

/** The site's Enterprise configuration, re-read when the copy is old, from before, or `fresh`. */
export async function siteEnterprise(
	db: Db,
	s: Pick<schema.Site, 'id' | 'webflowSiteId' | 'enterpriseCache' | 'enterpriseAt'> &
		Partial<Pick<schema.Site, 'workspaceId'>>,
	client: () => Promise<WebflowClient>,
	options: { fresh?: boolean } = {}
): Promise<SiteEnterprise> {
	const age = s.enterpriseAt ? Date.now() - s.enterpriseAt.getTime() : Infinity;
	const current = s.enterpriseCache && (s.enterpriseCache.v ?? 0) >= ENTERPRISE_PROBES;
	if (current && !options.fresh && age < ENTERPRISE_MAX_AGE_MS) return s.enterpriseCache!;
	try {
		return await readEnterprise(
			db,
			s.id,
			await client(),
			s.webflowSiteId,
			s.enterpriseCache,
			s.workspaceId ?? null
		);
	} catch (e) {
		if (s.enterpriseCache) return s.enterpriseCache;
		throw e;
	}
}

// --- Redirects -------------------------------------------------------------------------------

interface RedirectList {
	redirects?: Partial<Redirect>[];
	pagination?: { limit: number; offset: number; total: number };
}

const toRedirect = (r: Partial<Redirect>): Redirect | null =>
	r.id && typeof r.fromUrl === 'string' && typeof r.toUrl === 'string'
		? { id: r.id, fromUrl: r.fromUrl, toUrl: r.toUrl }
		: null;

/** Every redirect on the site. Webflow sends them all at once; more pages are asked for if not. */
export async function listRedirects(client: WebflowClient, webflowSiteId: string) {
	const out: Redirect[] = [];
	const seen = new Set<string>();
	for (let page = 0; page < 50; page++) {
		const res = await client.request<RedirectList>('GET', `${site(webflowSiteId)}/redirects`, {
			query: page ? { offset: out.length, limit: 100 } : {}
		});
		let added = 0;
		for (const r of (res.redirects ?? []).map(toRedirect)) {
			if (r && !seen.has(r.id)) {
				seen.add(r.id);
				out.push(r);
				added++;
			}
		}
		const total = res.pagination?.total ?? out.length;
		if (!added || out.length >= total) break;
	}
	return out;
}

export async function createRedirect(
	client: WebflowClient,
	webflowSiteId: string,
	r: { fromUrl: string; toUrl: string },
	priority: 'interactive' | 'background' = 'interactive'
) {
	const res = await client.request<Partial<Redirect>>('POST', `${site(webflowSiteId)}/redirects`, {
		body: r,
		priority
	});
	return toRedirect(res) ?? { id: res.id ?? '', ...r };
}

export async function updateRedirect(
	client: WebflowClient,
	webflowSiteId: string,
	id: string,
	r: { fromUrl: string; toUrl: string }
) {
	const res = await client.request<Partial<Redirect>>(
		'PATCH',
		`${site(webflowSiteId)}/redirects/${encodeURIComponent(id)}`,
		{ body: r }
	);
	return toRedirect(res) ?? { id, ...r };
}

export async function deleteRedirect(client: WebflowClient, webflowSiteId: string, id: string) {
	await client.request('DELETE', `${site(webflowSiteId)}/redirects/${encodeURIComponent(id)}`);
}

// --- robots.txt and llms.txt ----------------------------------------------------------------

/** robots.txt as text (beta), the field under Site settings > SEO > Indexing. */
export async function readRobotsText(client: WebflowClient, webflowSiteId: string) {
	const res = await client.request<{ content?: string }>(
		'GET',
		`${site(webflowSiteId)}/robots_txt/content`,
		{ beta: true }
	);
	return res.content ?? '';
}

export async function writeRobotsText(client: WebflowClient, webflowSiteId: string, text: string) {
	const res = text
		? await client.request<{ content?: string }>(
				'PUT',
				`${site(webflowSiteId)}/robots_txt/content`,
				{ beta: true, body: { content: text } }
			)
		: await client.request<{ content?: string }>(
				'DELETE',
				`${site(webflowSiteId)}/robots_txt/content`,
				{ beta: true }
			);
	return res?.content ?? text;
}

/** robots.txt as rules per crawler (sites without the text endpoints). */
export async function readRobotsRules(
	client: WebflowClient,
	webflowSiteId: string
): Promise<RobotsRules> {
	const res = await client.request<Partial<RobotsRules>>(
		'GET',
		`${site(webflowSiteId)}/robots_txt`
	);
	return {
		rules: (res.rules ?? []).map((r) => ({
			userAgent: r.userAgent,
			allows: r.allows ?? [],
			disallows: r.disallows ?? []
		})),
		...(res.sitemap ? { sitemap: res.sitemap } : {})
	};
}

export async function writeRobotsRules(
	client: WebflowClient,
	webflowSiteId: string,
	rules: RobotsRules
) {
	await client.request('PUT', `${site(webflowSiteId)}/robots_txt`, { body: rules });
}

export async function readLlms(client: WebflowClient, webflowSiteId: string) {
	const res = await client.request<{ content?: string }>('GET', `${site(webflowSiteId)}/llms_txt`, {
		beta: true
	});
	return res.content ?? '';
}

export async function writeLlms(client: WebflowClient, webflowSiteId: string, text: string) {
	if (!text) {
		await client.request('DELETE', `${site(webflowSiteId)}/llms_txt`, { beta: true });
		return '';
	}
	const res = await client.request<{ content?: string }>(
		'PATCH',
		`${site(webflowSiteId)}/llms_txt`,
		{ beta: true, body: { fileData: text } }
	);
	return res.content ?? text;
}

// --- Well-known files ----------------------------------------------------------------------------

export async function putWellKnown(
	client: WebflowClient,
	webflowSiteId: string,
	file: { name: string; data: string; contentType: 'application/json' | 'text/plain' }
) {
	await client.request('PUT', `${site(webflowSiteId)}/well_known`, {
		body: { fileName: file.name, fileData: file.data, contentType: file.contentType }
	});
}

export async function deleteWellKnown(
	client: WebflowClient,
	webflowSiteId: string,
	names: string[]
) {
	await client.request('DELETE', `${site(webflowSiteId)}/well_known`, {
		body: { fileNames: names }
	});
}

// --- Sitemap settings (beta) -------------------------------------------------------------------

export interface SitemapEntry {
	id: string;
	name: string;
	slug: string;
	included: boolean;
}

async function allPages<T>(
	read: (offset: number) => Promise<{ list: T[]; total: number }>,
	max = 2000
): Promise<T[]> {
	const out: T[] = [];
	for (let offset = 0; offset < max;) {
		const { list, total } = await read(offset);
		out.push(...list);
		offset += list.length;
		if (!list.length || offset >= total) break;
	}
	return out;
}

/** Every static page that can be in the sitemap, with its setting (in a language, if given). */
export async function pageSitemap(
	client: WebflowClient,
	webflowSiteId: string,
	localeId: string | null
): Promise<SitemapEntry[]> {
	return allPages(async (offset) => {
		const res = await client.request<{
			pages?: { id: string; title?: string; slug?: string; includeInSitemap?: boolean }[];
			pagination?: { total: number };
		}>('GET', `${site(webflowSiteId)}/sitemap/pages`, {
			beta: true,
			query: { limit: 100, offset, localeId }
		});
		const list = (res.pages ?? []).map((p) => ({
			id: p.id,
			name: p.title ?? p.slug ?? p.id,
			slug: p.slug ?? '',
			included: p.includeInSitemap !== false
		}));
		return { list, total: res.pagination?.total ?? list.length };
	});
}

export async function setPageSitemap(
	client: WebflowClient,
	webflowSiteId: string,
	localeId: string | null,
	pages: { id: string; included: boolean }[]
) {
	for (let i = 0; i < pages.length; i += 100) {
		await client.request('PATCH', `${site(webflowSiteId)}/sitemap/pages`, {
			beta: true,
			query: { localeId },
			body: {
				pages: pages.slice(i, i + 100).map((p) => ({ id: p.id, includeInSitemap: p.included }))
			}
		});
	}
}

/** Every item of a collection with its sitemap setting (in a CMS language, if given). */
export async function itemSitemap(
	client: WebflowClient,
	collectionId: string,
	cmsLocaleId: string | null
): Promise<SitemapEntry[]> {
	return allPages(async (offset) => {
		const res = await client.request<{
			items?: { id: string; name?: string; slug?: string; includeInSitemap?: boolean }[];
			pagination?: { total: number };
		}>('GET', `/sitemap/collections/${encodeURIComponent(collectionId)}/items`, {
			beta: true,
			query: { limit: 100, offset, cmsLocaleId }
		});
		const list = (res.items ?? []).map((i) => ({
			id: i.id,
			name: i.name ?? i.slug ?? i.id,
			slug: i.slug ?? '',
			included: i.includeInSitemap !== false
		}));
		return { list, total: res.pagination?.total ?? list.length };
	}, 10_000);
}

export async function setItemSitemap(
	client: WebflowClient,
	collectionId: string,
	cmsLocaleId: string | null,
	items: { id: string; included: boolean }[]
) {
	for (let i = 0; i < items.length; i += 100) {
		await client.request(
			'PATCH',
			`/sitemap/collections/${encodeURIComponent(collectionId)}/items`,
			{
				beta: true,
				body: {
					items: items.slice(i, i + 100).map((x) => ({
						id: x.id,
						includeInSitemap: x.included,
						...(cmsLocaleId ? { cmsLocaleId } : {})
					}))
				}
			}
		);
	}
}

// --- The site -------------------------------------------------------------------------------

export async function renameSite(client: WebflowClient, webflowSiteId: string, name: string) {
	return client.request<{ displayName?: string }>('PATCH', site(webflowSiteId), {
		body: { name }
	});
}
