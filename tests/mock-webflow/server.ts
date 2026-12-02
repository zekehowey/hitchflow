// Serves the mock Webflow API over HTTP for local development:
//   node tests/mock-webflow/server.ts
// then set WEBFLOW_API_BASE=http://localhost:8791/v2 in .dev.vars and connect a site with the
// token "mock-token-full-access-0000000000" (or "mock-token-read-only-00000000000"). The first
// site has Authors, Categories and 120 Blog Posts covering every common field type; the second
// has Team Members and Case Studies. The first site is in English, French and German, with a
// few posts translated, has Analyze, AEO and Optimize data, and is on Enterprise (redirects,
// robots.txt, llms.txt, well-known files, sitemap settings). State lives in memory until the
// server restarts.
// A small sample website is served at http://localhost:8791/site/ for trying reviews (set
// REVIEW_ALLOW_PRIVATE=true in .dev.vars so the review proxy may open localhost).
import http from 'node:http';
import { buildMockCms, localizeMockCms } from './cms.ts';
import { createMockWebflow } from './mock.ts';
import { privateSite, sampleSite } from './site.ts';

const port = Number(process.env.PORT ?? 8791);
// Simulated network latency per request, e.g. MOCK_LATENCY_MS=300 to watch loading states.
const latency = Number(process.env.MOCK_LATENCY_MS ?? 0);
const cms = buildMockCms(['6407f0b1a6d5cba5bd2a1e83', '6407f0b1a6d5cba5bd2a1e84']);
const mock = createMockWebflow({
	cms,
	// Webflow answers one analytics request per token at a time; this makes them overlap.
	analyticsDelayMs: Number(process.env.MOCK_ANALYTICS_DELAY_MS ?? 120),
	// Page branch tasks (creating, updating, merging…) finish after this long.
	branchTaskMs: Number(process.env.MOCK_BRANCH_TASK_MS ?? 1500),
	sites: [
		{
			id: '6407f0b1a6d5cba5bd2a1e83',
			displayName: 'Acme Marketing Site',
			shortName: 'acme-marketing',
			workspaceId: 'ws1',
			// English, with French and German (MOCK_LOCALES=0 for a site without Localization).
			locales:
				process.env.MOCK_LOCALES === '0' ? null : localizeMockCms(cms, '6407f0b1a6d5cba5bd2a1e83'),
			// Analyze, AEO (with recommendations) and Optimize; MOCK_ANALYTICS=0 turns them off and
			// MOCK_BRAND=0 leaves the organization name unset, as AEO visibility needs it.
			analytics:
				process.env.MOCK_ANALYTICS === '0'
					? null
					: {
							analyze: true,
							aeo: true,
							optimize: true,
							recommendations: true,
							brand: process.env.MOCK_BRAND === '0' ? null : 'Acme'
						},
			// An Enterprise site: redirects, robots.txt, llms.txt, well-known files and sitemap
			// settings. MOCK_ENTERPRISE=0 makes it an ordinary site.
			enterprise:
				process.env.MOCK_ENTERPRISE === '0'
					? null
					: { sitemap: true, llms: true, robotsContent: true }
		},
		{
			id: '6407f0b1a6d5cba5bd2a1e84',
			displayName: 'Globex Blog',
			shortName: 'globex-blog',
			workspaceId: 'ws1',
			// The shop lives here, so Acme's CMS fixtures stay as they are. MOCK_SHOP=0 turns it off.
			shop: process.env.MOCK_SHOP === '0' ? null : { currency: 'USD' }
		}
	],
	// A Webflow app to authorize at http://localhost:8791/oauth/authorize, for custom code. Its
	// client id and secret go in Hitchflow's Sites page.
	apps: [
		{
			clientId: 'mock-client-id-0000000000000001',
			clientSecret: 'mock-client-secret-00000000000001',
			displayName: 'Acme Site Tools',
			scopes: [
				'sites:read',
				'pages:read',
				'custom_code:read',
				'custom_code:write',
				'authorized_user:read'
			]
		}
	],
	tokens: {
		'mock-token-full-access-0000000000': {
			scopes: [
				'sites:read',
				'sites:write',
				'cms:read',
				'cms:write',
				'pages:read',
				'pages:write',
				'components:read',
				'components:write',
				'assets:read',
				'assets:write',
				'forms:read',
				'forms:write',
				'custom_code:read',
				'custom_code:write',
				'comments:read',
				'comments:write',
				'ecommerce:read',
				'ecommerce:write',
				'recommendations:read',
				'site_config:read',
				'site_config:write',
				'site_activity:read',
				'site_access:read',
				'site_access:write',
				'workspace_members:read',
				'workspace_activity:read',
				'branches:read',
				'branches:create',
				'branches:update',
				'branches:merge',
				'branches:publish',
				'branches:delete'
			],
			siteIds: ['6407f0b1a6d5cba5bd2a1e83', '6407f0b1a6d5cba5bd2a1e84'],
			rateLimit: 120
		},
		'mock-token-read-only-00000000000': {
			scopes: ['sites:read', 'cms:read'],
			siteIds: ['6407f0b1a6d5cba5bd2a1e84'],
			rateLimit: 60
		}
	}
});

http
	.createServer((req, res) => void respond(req, res))
	.listen(port, () => console.log(`mock Webflow API on http://localhost:${port}/v2`));

async function respond(req: http.IncomingMessage, res: http.ServerResponse) {
	{
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(chunk as Buffer);
		const body = chunks.length ? Buffer.concat(chunks) : undefined;
		if (latency) await new Promise((r) => setTimeout(r, latency));
		// A sample published site at /site/, for the review tool.
		const url = new URL(req.url ?? '/', 'http://localhost');
		const response =
			testControl(req.method ?? 'GET', url) ??
			privateSite(req.method ?? 'GET', url, req.headers.cookie ?? '', body) ??
			// Form posts on the sample site go to the mock (it records them and fires webhooks).
			(new URL(req.url ?? '/', 'http://localhost').pathname.startsWith('/site/forms/')
				? null
				: sampleSite(
						new URL(req.url ?? '/', 'http://localhost').pathname,
						mock.collections.values(),
						new URL(req.url ?? '/', 'http://localhost').searchParams
					)) ??
			(await mock.fetch(`http://localhost:${port}${req.url}`, {
				method: req.method,
				headers: req.headers as Record<string, string>,
				body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body
			}));
		res.writeHead(response.status, Object.fromEntries(response.headers));
		res.end(Buffer.from(await response.arrayBuffer()));
		console.log(`${req.method} ${req.url} -> ${response.status}`);
	}
}

/**
 * For browser tests, things that happen in Webflow's Designer: POST /__test/branches/touch-main
 * ?site=<id>&conflict=<name> makes main change after the site's branches were made (with a
 * conflicting style when a name is given).
 */
function testControl(method: string, url: URL): Response | null {
	if (method !== 'POST' || url.pathname !== '/__test/branches/touch-main') return null;
	const site = url.searchParams.get('site') ?? '';
	const conflict = url.searchParams.get('conflict');
	mock.branches.touchMain(site, conflict ? { name: conflict, type: 'style' } : undefined);
	return new Response(null, { status: 204 });
}
