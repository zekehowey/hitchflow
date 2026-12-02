import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import * as schema from '../lib/server/db/schema';
import { bareHost, isPrivateHost, verifyCanvasToken } from '../lib/server/review/tokens';
import { agentScript } from '../lib/review/agent';
import { readCappedText } from '../lib/server/body';

/**
 * GET /_r/<token>/<host>/<path>: a page or asset of a review project's site, for the review
 * canvas iframe. The signed token (in the path, never a cookie) names the project; only that
 * project's hosts are fetched. Pages are rewritten so links stay inside the proxy, framing and
 * cookies are stripped, and the review agent is injected.
 */
const PREFIX = '/_r/';
const MAX_BYTES = 15 * 1024 * 1024;
const KEEP_HEADERS = [
	'content-type',
	'content-language',
	'content-disposition',
	'content-range',
	'accept-ranges',
	'last-modified',
	'etag',
	'date',
	'vary'
];

const projectHosts = new Map<string, { hosts: string[]; protocol: string; at: number }>();

async function hostsFor(env: Env, projectId: string) {
	const cached = projectHosts.get(projectId);
	if (cached && Date.now() - cached.at < 60_000) return cached;
	const db = drizzle(env.DB, { schema });
	const project = await db
		.select({
			hosts: schema.reviewProjects.hosts,
			baseUrl: schema.reviewProjects.baseUrl,
			archivedAt: schema.reviewProjects.archivedAt
		})
		.from(schema.reviewProjects)
		.where(eq(schema.reviewProjects.id, projectId))
		.get();
	// Archived, or a review of files (nothing to proxy).
	if (!project || project.archivedAt || !project.hosts.length) return null;
	const entry = {
		hosts: project.hosts,
		protocol: new URL(project.baseUrl).protocol,
		at: Date.now()
	};
	projectHosts.set(projectId, entry);
	return entry;
}

const linkState = new Map<string, { ok: boolean; at: number }>();

/** A guest's share link still works (not revoked or expired): checked at most once a minute. */
async function linkOk(env: Env, linkId: string) {
	const cached = linkState.get(linkId);
	if (cached && Date.now() - cached.at < 60_000) return cached.ok;
	const link = await drizzle(env.DB, { schema })
		.select({ revokedAt: schema.reviewLinks.revokedAt, expiresAt: schema.reviewLinks.expiresAt })
		.from(schema.reviewLinks)
		.where(eq(schema.reviewLinks.id, linkId))
		.get();
	const ok =
		!!link && !link.revokedAt && (!link.expiresAt || link.expiresAt.getTime() > Date.now());
	linkState.set(linkId, { ok, at: Date.now() });
	return ok;
}

const allowPrivate = (env: Env) =>
	(env as unknown as { REVIEW_ALLOW_PRIVATE?: string }).REVIEW_ALLOW_PRIVATE === 'true';

export async function handleReviewProxy(request: Request, env: Env): Promise<Response> {
	// The framed page has an opaque origin, so its own requests back to the site (through this
	// proxy) are cross-origin: answer preflights and allow reading, without credentials.
	if (request.method === 'OPTIONS') {
		return new Response(null, {
			status: 204,
			headers: {
				'access-control-allow-origin': '*',
				'access-control-allow-methods': 'GET, HEAD',
				'access-control-allow-headers':
					request.headers.get('access-control-request-headers') ?? '*',
				'access-control-max-age': '600'
			}
		});
	}
	if (request.method !== 'GET' && request.method !== 'HEAD') {
		return new Response('Review mode is read-only', { status: 405 });
	}
	const url = new URL(request.url);
	const rest = url.pathname.slice(PREFIX.length);
	const [token, host, ...pathParts] = rest.split('/');
	if (!token || !host) return new Response('Not found', { status: 404 });
	const claims = await verifyCanvasToken(token);
	if (!claims)
		return new Response('This review link has expired. Reload the review page.', { status: 403 });
	if (claims.l && !(await linkOk(env, claims.l))) {
		return new Response('This review link no longer works.', { status: 403 });
	}
	const project = await hostsFor(env, claims.p);
	if (!project) return new Response('Review project not found', { status: 404 });
	const allowed = (h: string) => project.hosts.some((x) => bareHost(x) === bareHost(h));
	if (!allowed(host) || (isPrivateHost(host) && !allowPrivate(env))) {
		return new Response('Host not allowed', { status: 403 });
	}
	const base = `${PREFIX}${token}/${host}`;
	const protocol = isPrivateHost(host) ? project.protocol : 'https:';
	const upstreamUrl = new URL(`${protocol}//${host}/${pathParts.join('/')}${url.search}`);

	const rewriteUrl = (value: string, pageUrl: URL): string => {
		const v = value.trim();
		if (!v || v.startsWith('#') || /^(data|blob|mailto|tel|javascript):/i.test(v)) return value;
		let target: URL;
		try {
			target = new URL(v, pageUrl);
		} catch {
			return value;
		}
		if ((target.protocol === 'https:' || target.protocol === 'http:') && allowed(target.host)) {
			return `${PREFIX}${token}/${target.host}${target.pathname}${target.search}${target.hash}`;
		}
		return target.href; // CDNs, fonts and other hosts load directly
	};
	const rewriteSrcset = (value: string, pageUrl: URL) =>
		value
			.split(',')
			.map((part) => {
				const [u, ...more] = part.trim().split(/\s+/);
				return [rewriteUrl(u, pageUrl), ...more].join(' ');
			})
			.join(', ');
	const rewriteCss = (css: string, pageUrl: URL) =>
		css.replace(
			/url\(\s*(['"]?)([^'")]+)\1\s*\)/g,
			(_m, q: string, u: string) => `url(${q}${rewriteUrl(u, pageUrl)}${q})`
		);

	let upstream: Response;
	try {
		upstream = await fetch(upstreamUrl, {
			method: request.method,
			redirect: 'manual',
			headers: {
				'user-agent': request.headers.get('user-agent') ?? 'Mozilla/5.0',
				accept: request.headers.get('accept') ?? '*/*',
				'accept-language': request.headers.get('accept-language') ?? 'en'
			}
		});
	} catch {
		return new Response('The site could not be reached.', { status: 502 });
	}

	// Only headers that describe the content: anything else the site sends (cookies, Clear-Site-
	// Data, Refresh, reporting endpoints, policies) would act on the app's own origin.
	const headers = new Headers();
	for (const name of KEEP_HEADERS) {
		const value = upstream.headers.get(name);
		if (value) headers.set(name, value);
	}
	// The proxy shares the app's origin: even opened directly in a tab, the site's own scripts
	// must run in an opaque origin, with no access to the app's cookies, storage or functions.
	headers.set('content-security-policy', 'sandbox allow-scripts allow-popups');
	headers.set('access-control-allow-origin', '*');
	headers.set('x-robots-tag', 'noindex, nofollow');
	headers.set('referrer-policy', 'no-referrer');
	headers.set('cache-control', 'private, max-age=60');

	const location = upstream.headers.get('location');
	if (location && upstream.status >= 300 && upstream.status < 400) {
		headers.set('location', rewriteUrl(location, upstreamUrl));
		return new Response(null, { status: upstream.status, headers });
	}
	const length = Number(upstream.headers.get('content-length') ?? 0);
	if (length > MAX_BYTES) return new Response('Too large to review', { status: 413 });

	const type = upstream.headers.get('content-type') ?? '';
	if (type.includes('text/css')) {
		const css = await readCappedText(upstream, MAX_BYTES);
		if (css === null) return new Response('Too large to review', { status: 413 });
		return new Response(rewriteCss(css, upstreamUrl), {
			status: upstream.status,
			headers
		});
	}
	if (!type.includes('text/html')) {
		return new Response(upstream.body, { status: upstream.status, headers });
	}

	const r = (v: string) => rewriteUrl(v, upstreamUrl);
	const attr = (name: string, fn: (v: string) => string) => ({
		element(el: Element) {
			const value = el.getAttribute(name);
			if (value != null) el.setAttribute(name, fn(value));
		}
	});
	let injected = false;
	const inject = (el: Element) => {
		if (injected) return;
		injected = true;
		el.prepend(agentScript({ base, host, hosts: project.hosts, protocol }), { html: true });
	};
	const rewriter = new HTMLRewriter()
		.on('head', { element: inject })
		.on('body', { element: inject })
		.on('meta[http-equiv]', {
			element(el) {
				if (/content-security-policy|refresh/i.test(el.getAttribute('http-equiv') ?? ''))
					el.remove();
			}
		})
		.on('a[href], area[href], link[href]', attr('href', r))
		.on(
			'script[src], img[src], iframe[src], source[src], video[src], audio[src], embed[src]',
			attr('src', r)
		)
		.on(
			'img[srcset], source[srcset]',
			attr('srcset', (v) => rewriteSrcset(v, upstreamUrl))
		)
		.on('form[action]', attr('action', r))
		.on('video[poster]', attr('poster', r))
		.on(
			'[style]',
			attr('style', (v) => rewriteCss(v, upstreamUrl))
		)
		.on('script[integrity], link[integrity]', {
			element(el) {
				el.removeAttribute('integrity');
			}
		});
	return rewriter.transform(new Response(upstream.body, { status: upstream.status, headers }));
}
