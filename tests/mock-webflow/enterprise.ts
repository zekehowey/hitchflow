// Webflow Enterprise site configuration in the mock: 301 redirects, robots.txt (as rules, and as
// the beta raw text), llms.txt, well-known files, sitemap settings for pages and CMS items, the
// site plan and renaming the site. Sites without `enterprise` answer 403 for all of it, as
// Webflow does for sites outside an Enterprise workspace; the sitemap endpoints answer 404 for
// sites outside the sitemap beta.
import type { MockPage } from './pages.ts';
import type { MockCollection } from './cms.ts';

type Json = (status: number, body: unknown, headers?: Record<string, string>) => Response;
type Fail = (
	status: number,
	code: string,
	message: string,
	headers?: Record<string, string>
) => Response;

export interface MockEnterprise {
	/** In the sitemap indexing beta (the sitemap endpoints answer 404 otherwise). */
	sitemap?: boolean;
	/** llms.txt (beta). */
	llms?: boolean;
	/** The beta robots.txt text endpoints, besides the rules ones. */
	robotsContent?: boolean;
	/** The site's hosting plan. */
	plan?: { id: string; name: string } | null;
}

interface Redirect {
	id: string;
	fromUrl: string;
	toUrl: string;
}

interface RobotsRule {
	userAgent: string;
	allows: string[];
	disallows: string[];
}

const MAX_WELL_KNOWN = 30;
const MAX_WELL_KNOWN_BYTES = 100 * 1024;
const MAX_ROBOTS_BYTES = 512_000;
const UTILITY_SLUGS = new Set(['401', '404', 'search']);

export function parseRobots(text: string): { rules: RobotsRule[]; sitemap?: string } {
	const rules: RobotsRule[] = [];
	let sitemap: string | undefined;
	let current: RobotsRule[] = [];
	let lastWasAgent = false;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.replace(/#.*$/, '').trim();
		if (!line) continue;
		const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
		if (!m) continue;
		const key = m[1].toLowerCase();
		const value = m[2].trim();
		if (key === 'user-agent') {
			if (!lastWasAgent) current = [];
			const rule = { userAgent: value, allows: [], disallows: [] };
			rules.push(rule);
			current.push(rule);
			lastWasAgent = true;
			continue;
		}
		lastWasAgent = false;
		if (key === 'sitemap') sitemap = value;
		else if (key === 'allow') for (const r of current) r.allows.push(value);
		else if (key === 'disallow') for (const r of current) r.disallows.push(value);
	}
	return { rules, sitemap };
}

export function formatRobots(rules: RobotsRule[], sitemap?: string): string {
	const blocks = rules.map((r) =>
		[
			`User-agent: ${r.userAgent}`,
			...r.allows.map((a) => `Allow: ${a}`),
			...r.disallows.map((d) => `Disallow: ${d}`)
		].join('\n')
	);
	if (sitemap) blocks.push(`Sitemap: ${sitemap}`);
	return blocks.join('\n\n');
}

export function enterpriseOps(
	json: Json,
	fail: Fail,
	sites: {
		id: string;
		displayName: string;
		shortName?: string;
		enterprise?: MockEnterprise | null;
	}[],
	pages: Map<string, MockPage>,
	collections: Map<string, MockCollection>
) {
	const config = new Map(sites.map((s) => [s.id, s.enterprise ?? null]));
	const redirects = new Map<string, Redirect[]>();
	const robots = new Map<string, string>();
	const llms = new Map<string, string>();
	const wellKnown = new Map<string, Map<string, { data: string; contentType: string }>>();
	/** Sitemap settings that differ from the default (included), by `${id}:${locale ?? ''}`. */
	const sitemap = new Map<string, boolean>();
	let counter = 0;
	const newId = (siteId: string) =>
		`${siteId.slice(-6)}rd${String(++counter).padStart(16, '0')}`.slice(0, 24);

	for (const s of sites) {
		if (!s.enterprise) continue;
		redirects.set(s.id, [
			{ id: newId(s.id), fromUrl: '/old-about', toUrl: '/about' },
			{ id: newId(s.id), fromUrl: '/team', toUrl: '/about' },
			{ id: newId(s.id), fromUrl: '/blog/(.*)', toUrl: '/resources/blog/%1' }
		]);
		robots.set(
			s.id,
			'# Keep crawlers out of search results and drafts\nUser-agent: *\nDisallow: /search\nDisallow: /drafts/\n\nUser-agent: GPTBot\nDisallow: /pricing\n'
		);
		llms.set(
			s.id,
			`# ${s.displayName}\n\n> Websites teams and their clients love.\n\n## Pages\n\n- [Pricing](/pricing): plans for every team\n- [About](/about): who we are\n`
		);
		wellKnown.set(s.id, new Map());
	}

	const scoped = (grant: { scopes: string[] }, scope: string) => {
		const scopes = grant.scopes.map((x) => x.toLowerCase());
		return (
			scopes.includes(scope) ||
			(scope.endsWith(':read') && scopes.includes(scope.replace(':read', ':write')))
		);
	};
	const notEnterprise = (headers: Record<string, string>) =>
		fail(403, 'forbidden', 'This endpoint requires an Enterprise workspace.', headers);

	async function body<T>(request: Request): Promise<T | null> {
		try {
			return (await request.json()) as T;
		} catch {
			return null;
		}
	}

	function sitemapPages(siteId: string) {
		return [...pages.values()]
			.filter(
				(p) =>
					p.siteId === siteId &&
					!p.archived &&
					!p.collectionId &&
					!p.isBranch &&
					!UTILITY_SLUGS.has(p.slug)
			)
			.sort((a, b) => b.createdOn.localeCompare(a.createdOn) || b.id.localeCompare(a.id));
	}
	const pageJson = (p: MockPage, localeId: string | null) => ({
		id: p.id,
		title: p.title,
		slug: p.slug,
		...(localeId ? { localeId } : {}),
		includeInSitemap: sitemap.get(`${p.id}:${localeId ?? ''}`) ?? sitemap.get(`${p.id}:`) ?? true
	});

	/** v2 endpoints, routed by the spec (scopes are checked before this). */
	async function handle(
		request: Request,
		url: URL,
		template: string,
		params: Record<string, string>,
		headers: Record<string, string>
	): Promise<Response | null> {
		const siteId = params.site_id;
		const m = request.method;
		const ours =
			template.startsWith('/sites/{site_id}/redirects') ||
			template === '/sites/{site_id}/robots_txt' ||
			template === '/sites/{site_id}/well_known' ||
			template === '/sites/{site_id}/plan' ||
			(template === '/sites/{site_id}' && m === 'PATCH');
		if (!ours) return null;
		const site = sites.find((s) => s.id === siteId);
		if (!site) return fail(404, 'resource_not_found', 'Site not found', headers);
		if (!config.get(siteId)) return notEnterprise(headers);

		if (template === '/sites/{site_id}' && m === 'PATCH') {
			const b = await body<{ name?: unknown; parentFolderId?: unknown }>(request);
			if (b?.name !== undefined) {
				if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 255) {
					return fail(400, 'validation_error', 'name must be a non-empty string', headers);
				}
				site.displayName = b.name.trim();
			}
			return null; // The caller answers with the site as it is now.
		}

		if (template === '/sites/{site_id}/plan' && m === 'GET') {
			const plan = config.get(siteId)?.plan ?? {
				id: 'hosting-business-v4',
				name: 'Business Hosting'
			};
			return json(200, { ...plan, pricingInfo: 'https://webflow.com/pricing' }, headers);
		}

		if (template.startsWith('/sites/{site_id}/redirects')) {
			const list = redirects.get(siteId) ?? [];
			const check = (r: { fromUrl?: unknown; toUrl?: unknown }, skip?: string) => {
				if (typeof r.fromUrl !== 'string' || !r.fromUrl.startsWith('/')) {
					return 'fromUrl must be a path starting with /';
				}
				if (typeof r.toUrl !== 'string' || !/^(\/|https?:\/\/)/.test(r.toUrl)) {
					return 'toUrl must be a path starting with / or a full URL';
				}
				if (r.fromUrl === r.toUrl) return 'A redirect cannot point to itself';
				if (list.some((x) => x.id !== skip && x.fromUrl === r.fromUrl)) {
					return `A redirect from ${r.fromUrl} already exists`;
				}
				return null;
			};
			if (template === '/sites/{site_id}/redirects' && m === 'GET') {
				return json(
					200,
					{
						redirects: list,
						pagination: { limit: list.length, offset: 0, total: list.length }
					},
					headers
				);
			}
			if (template === '/sites/{site_id}/redirects' && m === 'POST') {
				const b = (await body<{ fromUrl?: unknown; toUrl?: unknown }>(request)) ?? {};
				const problem = check(b);
				if (problem) return fail(400, 'validation_error', problem, headers);
				const r = { id: newId(siteId), fromUrl: b.fromUrl as string, toUrl: b.toUrl as string };
				list.push(r);
				redirects.set(siteId, list);
				return json(200, r, headers);
			}
			const r = list.find((x) => x.id === params.redirect_id);
			if (!r) return fail(404, 'resource_not_found', 'Redirect not found', headers);
			if (m === 'PATCH') {
				const b = (await body<{ fromUrl?: unknown; toUrl?: unknown }>(request)) ?? {};
				const next = { fromUrl: b.fromUrl ?? r.fromUrl, toUrl: b.toUrl ?? r.toUrl };
				const problem = check(next, r.id);
				if (problem) return fail(400, 'validation_error', problem, headers);
				Object.assign(r, next);
				return json(200, r, headers);
			}
			if (m === 'DELETE') {
				const rest = list.filter((x) => x.id !== r.id);
				redirects.set(siteId, rest);
				return json(
					200,
					{ redirects: rest, pagination: { limit: rest.length, offset: 0, total: rest.length } },
					headers
				);
			}
		}

		if (template === '/sites/{site_id}/robots_txt') {
			const current = parseRobots(robots.get(siteId) ?? '');
			if (m === 'GET') return json(200, current, headers);
			const b = (await body<{ rules?: RobotsRule[]; sitemap?: string }>(request)) ?? {};
			const rules = Array.isArray(b.rules) ? b.rules : [];
			if (rules.some((r) => typeof r?.userAgent !== 'string' || !r.userAgent.trim())) {
				return fail(400, 'validation_error', 'Every rule needs a userAgent', headers);
			}
			const clean = (r: RobotsRule) => ({
				userAgent: r.userAgent.trim(),
				allows: (r.allows ?? []).filter((x) => typeof x === 'string'),
				disallows: (r.disallows ?? []).filter((x) => typeof x === 'string')
			});
			let next = current;
			if (m === 'PUT') next = { rules: rules.map(clean), sitemap: b.sitemap };
			else if (m === 'PATCH') {
				const out = [...current.rules];
				for (const r of rules.map(clean)) {
					const i = out.findIndex((x) => x.userAgent === r.userAgent);
					if (i >= 0) out[i] = r;
					else out.push(r);
				}
				next = { rules: out, sitemap: b.sitemap ?? current.sitemap };
			} else if (m === 'DELETE') {
				let out = [...current.rules];
				for (const r of rules.map(clean)) {
					if (!r.allows.length && !r.disallows.length) {
						out = out.filter((x) => x.userAgent !== r.userAgent);
						continue;
					}
					out = out.map((x) =>
						x.userAgent === r.userAgent
							? {
									...x,
									allows: x.allows.filter((a) => !r.allows.includes(a)),
									disallows: x.disallows.filter((d) => !r.disallows.includes(d))
								}
							: x
					);
				}
				next = { rules: out, sitemap: current.sitemap };
			}
			robots.set(siteId, formatRobots(next.rules, next.sitemap));
			return json(200, parseRobots(robots.get(siteId)!), headers);
		}

		if (template === '/sites/{site_id}/well_known') {
			const files = wellKnown.get(siteId) ?? new Map();
			wellKnown.set(siteId, files);
			if (m === 'PUT') {
				const b = await body<{ fileName?: unknown; fileData?: unknown; contentType?: unknown }>(
					request
				);
				if (typeof b?.fileName !== 'string' || typeof b.fileData !== 'string') {
					return fail(400, 'validation_error', 'fileName and fileData are required', headers);
				}
				let name = b.fileName;
				const ext = name.match(/\.([^.]+)$/)?.[1]?.toLowerCase();
				if (ext && !['txt', 'json', 'noext'].includes(ext) && !name.includes('.noext.')) {
					return fail(
						400,
						'validation_error',
						'Well-known files must end in .txt, .json or .noext, or have no extension',
						headers
					);
				}
				name = name.replace(/\.noext(\.[^.]+)?$/, '');
				if (new TextEncoder().encode(b.fileData).length >= MAX_WELL_KNOWN_BYTES) {
					return fail(400, 'validation_error', 'Each file must be smaller than 100kb', headers);
				}
				if (!files.has(name) && files.size >= MAX_WELL_KNOWN) {
					return fail(
						400,
						'validation_error',
						'A site can have at most 30 well-known files',
						headers
					);
				}
				const contentType = b.contentType === 'text/plain' ? 'text/plain' : 'application/json';
				files.set(name, { data: b.fileData, contentType });
				return json(201, {}, headers);
			}
			if (m === 'DELETE') {
				const b = await body<{ fileNames?: unknown }>(request);
				for (const n of Array.isArray(b?.fileNames) ? b.fileNames : []) {
					if (typeof n === 'string') files.delete(n);
				}
				return new Response(null, { status: 204, headers });
			}
		}
		return null;
	}

	/** Beta endpoints, which aren't in the v2 spec. */
	async function beta(
		request: Request,
		url: URL,
		grant: { siteIds: string[]; scopes: string[] },
		headers: Record<string, string>
	): Promise<Response | null> {
		const m = request.method;
		const siteMatch = url.pathname.match(
			/^\/beta\/sites\/([^/]+)\/(llms_txt|robots_txt\/content|sitemap\/pages)$/
		);
		const itemsMatch = url.pathname.match(/^\/beta\/sitemap\/collections\/([^/]+)\/items$/);
		if (!siteMatch && !itemsMatch) return null;

		let siteId: string;
		let collection: MockCollection | undefined;
		if (siteMatch) siteId = decodeURIComponent(siteMatch[1]);
		else {
			collection = collections.get(decodeURIComponent(itemsMatch![1]));
			if (!collection) return fail(404, 'resource_not_found', 'Collection not found', headers);
			siteId = collection.siteId;
		}
		if (!grant.siteIds.includes(siteId)) {
			return fail(404, 'resource_not_found', 'Site not found', headers);
		}
		const what = siteMatch?.[2] ?? 'items';
		const read = m === 'GET';
		const scope =
			what === 'sitemap/pages'
				? read
					? 'pages:read'
					: 'pages:write'
				: what === 'items'
					? read
						? 'cms:read'
						: 'cms:write'
					: read
						? 'site_config:read'
						: 'site_config:write';
		if (!scoped(grant, scope)) {
			return fail(403, 'missing_scopes', `OAuthForbidden: missing scope ${scope}`, headers);
		}
		const ent = config.get(siteId);
		if (!ent) return notEnterprise(headers);

		if (what === 'llms_txt') {
			if (!ent.llms) return fail(404, 'route_not_found', 'Not found', headers);
			if (m === 'GET') return json(200, { content: llms.get(siteId) ?? '' }, headers);
			if (m === 'PATCH') {
				const b = await body<{ fileData?: unknown }>(request);
				if (typeof b?.fileData !== 'string') {
					return fail(400, 'validation_error', 'fileData must be a string', headers);
				}
				llms.set(siteId, b.fileData);
				return json(200, { content: b.fileData }, headers);
			}
			if (m === 'DELETE') {
				llms.set(siteId, '');
				return new Response(null, { status: 204, headers });
			}
			return fail(405, 'method_not_allowed', 'Method not allowed', headers);
		}

		if (what === 'robots_txt/content') {
			if (!ent.robotsContent) return fail(404, 'route_not_found', 'Not found', headers);
			if (m === 'GET') return json(200, { content: robots.get(siteId) ?? '' }, headers);
			if (m === 'PUT') {
				const b = await body<{ content?: unknown }>(request);
				if (typeof b?.content !== 'string') {
					return fail(400, 'validation_error', 'content must be a string', headers);
				}
				if (new TextEncoder().encode(b.content).length > MAX_ROBOTS_BYTES) {
					return fail(400, 'validation_error', 'robots.txt can be at most 500 KiB', headers);
				}
				robots.set(siteId, b.content);
				return json(200, { content: b.content }, headers);
			}
			if (m === 'DELETE') {
				robots.set(siteId, '');
				return json(200, { content: '' }, headers);
			}
			return fail(405, 'method_not_allowed', 'Method not allowed', headers);
		}

		if (!ent.sitemap) {
			return fail(404, 'resource_not_found', 'Not in the sitemap indexing beta', headers);
		}
		const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 100) || 100, 1), 100);
		const offset = Math.max(Number(url.searchParams.get('offset') ?? 0) || 0, 0);

		if (what === 'sitemap/pages') {
			const localeId = url.searchParams.get('localeId');
			const all = sitemapPages(siteId);
			if (m === 'GET') {
				return json(
					200,
					{
						pages: all.slice(offset, offset + limit).map((p) => pageJson(p, localeId)),
						pagination: { limit, offset, total: all.length }
					},
					headers
				);
			}
			if (m === 'PATCH') {
				const b = await body<{ pages?: { id?: unknown; includeInSitemap?: unknown }[] }>(request);
				const list = Array.isArray(b?.pages) ? b.pages : [];
				if (!list.length || list.length > 100) {
					return fail(400, 'validation_error', 'Send 1 to 100 pages', headers);
				}
				const ids = new Set<string>();
				for (const p of list) {
					if (
						typeof p.id !== 'string' ||
						typeof p.includeInSitemap !== 'boolean' ||
						ids.has(p.id)
					) {
						return fail(
							400,
							'validation_error',
							'Each page needs a unique id and a boolean',
							headers
						);
					}
					ids.add(p.id);
					if (!all.some((x) => x.id === p.id)) {
						return fail(
							400,
							'validation_error',
							`Page ${p.id} doesn't support sitemap indexing`,
							headers
						);
					}
				}
				for (const p of list)
					sitemap.set(`${p.id as string}:${localeId ?? ''}`, p.includeInSitemap as boolean);
				return json(
					200,
					{
						pages: list.map((p) =>
							pageJson(
								all.find((x) => x.id === p.id)!,
								localeId
							)
						)
					},
					headers
				);
			}
			return fail(405, 'method_not_allowed', 'Method not allowed', headers);
		}

		// CMS items of one collection.
		const c = collection!;
		const locale = url.searchParams.get('cmsLocaleId');
		const items = c.items.filter((i) => !i.isArchived);
		const itemJson = (i: (typeof items)[number], loc: string | null) => ({
			id: i.id,
			slug: i.fieldData.slug,
			name: i.fieldData.name,
			includeInSitemap: sitemap.get(`${i.id}:${loc ?? ''}`) ?? true,
			...(loc ? { cmsLocaleId: loc } : {})
		});
		if (m === 'GET') {
			return json(
				200,
				{
					items: items.slice(offset, offset + limit).map((i) => itemJson(i, locale)),
					pagination: { limit, offset, total: items.length }
				},
				headers
			);
		}
		if (m === 'PATCH') {
			const b = await body<{
				items?: { id?: unknown; includeInSitemap?: unknown; cmsLocaleId?: unknown }[];
			}>(request);
			const list = Array.isArray(b?.items) ? b.items : [];
			if (!list.length || list.length > 100) {
				return fail(400, 'validation_error', 'Send 1 to 100 items', headers);
			}
			const seen = new Set<string>();
			for (const i of list) {
				if (typeof i.id !== 'string' || typeof i.includeInSitemap !== 'boolean' || seen.has(i.id)) {
					return fail(
						400,
						'validation_error',
						'Each item needs a unique id and a boolean',
						headers
					);
				}
				seen.add(i.id);
				if (!items.some((x) => x.id === i.id)) {
					return fail(404, 'resource_not_found', `Item ${i.id} not found`, headers);
				}
			}
			for (const i of list) {
				const loc = typeof i.cmsLocaleId === 'string' ? i.cmsLocaleId : null;
				sitemap.set(`${i.id as string}:${loc ?? ''}`, i.includeInSitemap as boolean);
			}
			return json(
				200,
				{
					items: list.map((i) =>
						itemJson(
							items.find((x) => x.id === i.id)!,
							typeof i.cmsLocaleId === 'string' ? i.cmsLocaleId : null
						)
					)
				},
				headers
			);
		}
		return fail(405, 'method_not_allowed', 'Method not allowed', headers);
	}

	return {
		handle,
		beta,
		/** Test helpers: what Webflow holds now. */
		redirects: (siteId: string) => redirects.get(siteId) ?? [],
		robots: (siteId: string) => robots.get(siteId) ?? '',
		llms: (siteId: string) => llms.get(siteId) ?? '',
		wellKnown: (siteId: string) =>
			wellKnown.get(siteId) ?? new Map<string, { data: string; contentType: string }>(),
		/** Someone changes a setting in Webflow while a person has it open. */
		setRobots: (siteId: string, text: string) => robots.set(siteId, text),
		setLlms: (siteId: string, text: string) => llms.set(siteId, text)
	};
}
