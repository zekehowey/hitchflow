// The optional Webflow app in the mock: Webflow's OAuth screens (authorize, exchange a code for a
// token, revoke) and the custom code endpoints only an app's token may call. Scripts are
// registered per app and site; a site or page then gets a list of them, which a PUT replaces.
// The authorize page is a plain form, so browser tests can approve or deny it like a person.
import type { MockPage } from './pages.ts';

type Json = (status: number, body: unknown, headers?: Record<string, string>) => Response;
type Fail = (
	status: number,
	code: string,
	message: string,
	headers?: Record<string, string>,
	details?: unknown[]
) => Response;

/** A Data Client app registered in Webflow. `scopes` are the ones ticked in its settings. */
export interface MockApp {
	clientId: string;
	clientSecret: string;
	displayName: string;
	scopes: string[];
}

/** Who approves the app on the mock's authorize page. */
export const MOCK_APP_USER = {
	id: '6407f0b1a6d5cba5bd2a0001',
	email: 'dana@acme.test',
	firstName: 'Dana',
	lastName: 'Designer'
};

interface Grant {
	scopes: string[];
	siteIds: string[];
	rateLimit?: number;
	app?: { id: string; clientId: string; displayName: string };
	user?: typeof MOCK_APP_USER;
}

interface Registered {
	id: string;
	displayName: string;
	version: string;
	canCopy: boolean;
	hostedLocation: string;
	integrityHash: string | null;
	createdOn: string;
	lastUpdated: string;
}

interface Applied {
	id: string;
	version: string;
	location: 'header' | 'footer';
	attributes?: Record<string, string>;
}

interface Block {
	scripts: Applied[];
	createdOn: string;
	lastUpdated: string;
}

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SRI = /^sha(?:256|384|512)-[A-Za-z0-9+/]+={0,2}$/;
const escapeHtml = (s: string) =>
	s.replace(
		/[&<>"']/g,
		(c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!
	);
const scriptId = (displayName: string) =>
	displayName
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '');
const asText = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v));
const random = () => crypto.randomUUID().replace(/-/g, '');

async function bodyOf(request: Request): Promise<Record<string, string>> {
	const type = request.headers.get('content-type') ?? '';
	if (type.includes('application/json')) {
		const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
		return Object.fromEntries(Object.entries(body).map(([k, v]) => [k, asText(v)]));
	}
	const text = await request.text();
	return Object.fromEntries(new URLSearchParams(text));
}

export function customCodeOps(
	json: Json,
	fail: Fail,
	options: {
		apps: MockApp[];
		sites: { id: string; displayName: string; workspaceId?: string }[];
		pages: Map<string, MockPage>;
		tokens: Record<string, Grant>;
		now: () => number;
	}
) {
	const { apps, sites, pages, tokens, now } = options;
	const codes = new Map<
		string,
		{ clientId: string; redirectUri: string; scopes: string[]; siteIds: string[]; expires: number }
	>();
	const registered = new Map<string, Registered[]>();
	const siteCode = new Map<string, Block>();
	const pageCode = new Map<string, Block>();
	const key = (clientId: string, id: string) => `${clientId}|${id}`;
	const iso = () => new Date(now()).toISOString();

	function redirect(to: string, params: Record<string, string | null>) {
		const url = new URL(to);
		for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, v);
		return new Response(null, { status: 302, headers: { location: url.toString() } });
	}

	function page(title: string, body: string, status = 200) {
		return new Response(
			`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
				'<meta name="viewport" content="width=device-width,initial-scale=1">' +
				'<style>body{font:15px system-ui;max-width:32rem;margin:2rem auto;padding:0 1rem}' +
				'label{display:block;margin:.4rem 0}button{margin:.8rem .5rem 0 0;padding:.4rem .9rem}</style>' +
				`</head><body>${body}</body></html>`,
			{ status, headers: { 'content-type': 'text/html; charset=utf-8' } }
		);
	}

	/** Webflow's OAuth endpoints, which take no bearer token. */
	async function oauth(request: Request, url: URL): Promise<Response | null> {
		if (url.pathname === '/oauth/authorize' && request.method === 'GET') {
			const q = url.searchParams;
			const app = apps.find((a) => a.clientId === q.get('client_id'));
			if (!app) return page('Webflow', '<p>Unknown app (client_id).</p>', 400);
			if (q.get('response_type') !== 'code') {
				return page('Webflow', '<p>response_type must be code.</p>', 400);
			}
			const redirectUri = q.get('redirect_uri') ?? '';
			if (!/^https?:\/\//.test(redirectUri)) {
				return page('Webflow', '<p>redirect_uri is missing.</p>', 400);
			}
			const scopes = (q.get('scope') ?? '').split(/[ +]/).filter(Boolean);
			const extra = scopes.filter((s) => !app.scopes.includes(s));
			if (extra.length) {
				return page(
					'Webflow',
					`<p>This app asks for scopes it doesn't have in its settings: ${escapeHtml(extra.join(', '))}.</p>`,
					400
				);
			}
			const hidden = (name: string, value: string) =>
				`<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
			return page(
				`Authorize ${app.displayName}`,
				`<h1>Authorize ${escapeHtml(app.displayName)}</h1>
<p>Signed in as ${escapeHtml(MOCK_APP_USER.email)}. The app asks for: ${escapeHtml(scopes.join(', '))}.</p>
<form method="post" action="/oauth/authorize">
${hidden('client_id', app.clientId)}${hidden('redirect_uri', redirectUri)}${hidden('scope', scopes.join(' '))}${hidden('state', q.get('state') ?? '')}
<fieldset><legend>Sites the app can reach</legend>
${sites.map((s) => `<label><input type="checkbox" name="site" value="${escapeHtml(s.id)}" checked> ${escapeHtml(s.displayName)}</label>`).join('\n')}
</fieldset>
<button name="decision" value="allow">Authorize app</button><button name="decision" value="deny">Cancel</button>
</form>`
			);
		}
		if (url.pathname === '/oauth/authorize' && request.method === 'POST') {
			const form = new URLSearchParams(await request.text());
			const redirectUri = form.get('redirect_uri') ?? '';
			const state = form.get('state') || null;
			if (form.get('decision') !== 'allow') {
				return redirect(redirectUri, {
					error: 'access_denied',
					error_description: 'The user denied the request',
					state
				});
			}
			const code = random();
			codes.set(code, {
				clientId: form.get('client_id') ?? '',
				redirectUri,
				scopes: (form.get('scope') ?? '').split(' ').filter(Boolean),
				siteIds: form.getAll('site'),
				expires: now() + 15 * 60_000
			});
			return redirect(redirectUri, { code, state });
		}
		if (url.pathname === '/oauth/access_token' && request.method === 'POST') {
			const body = await bodyOf(request);
			const app = apps.find(
				(a) => a.clientId === body.client_id && a.clientSecret === body.client_secret
			);
			if (!app) return json(401, { error: 'invalid_client', error_description: 'Bad client' });
			const grant = codes.get(body.code ?? '');
			codes.delete(body.code ?? '');
			if (
				!grant ||
				grant.clientId !== app.clientId ||
				grant.expires < now() ||
				(body.redirect_uri && body.redirect_uri !== grant.redirectUri)
			) {
				return json(400, {
					error: 'invalid_grant',
					error_description: 'The code is invalid or expired'
				});
			}
			const token = `mock-app-token-${random()}`;
			tokens[token] = {
				scopes: grant.scopes,
				siteIds: grant.siteIds,
				rateLimit: 120,
				app: {
					id: `app_${app.clientId.slice(0, 8)}`,
					clientId: app.clientId,
					displayName: app.displayName
				},
				user: MOCK_APP_USER
			};
			return json(200, {
				access_token: token,
				token_type: 'bearer',
				scope: grant.scopes.join(' ')
			});
		}
		if (url.pathname === '/oauth/revoke_authorization' && request.method === 'POST') {
			const body = await bodyOf(request);
			const app = apps.find(
				(a) => a.clientId === body.client_id && a.clientSecret === body.client_secret
			);
			if (!app) return json(401, { error: 'invalid_client' });
			const grant = tokens[body.access_token ?? ''];
			if (!grant || grant.app?.clientId !== app.clientId) {
				return json(400, { error: 'invalid_token' });
			}
			delete tokens[body.access_token];
			return json(200, { did_revoke: true });
		}
		return null;
	}

	function blockJson(b: Block | undefined) {
		return b
			? { scripts: b.scripts, createdOn: b.createdOn, lastUpdated: b.lastUpdated }
			: { scripts: [] };
	}

	function setBlock(store: Map<string, Block>, k: string, scripts: Applied[]) {
		const before = store.get(k);
		if (!scripts.length) {
			store.delete(k);
			return { scripts: [], lastUpdated: iso(), createdOn: before?.createdOn ?? iso() };
		}
		const block = { scripts, createdOn: before?.createdOn ?? iso(), lastUpdated: iso() };
		store.set(k, block);
		return block;
	}

	/** The custom code endpoints, for a request that already passed the token check. */
	async function handle(
		request: Request,
		url: URL,
		token: string,
		grant: Grant,
		headers: Record<string, string>
	): Promise<Response | null> {
		const path = url.pathname.replace(/^\/v2/, '');
		if (path === '/token/authorized_by' && request.method === 'GET') {
			if (!grant.app || !grant.user) {
				return fail(403, 'forbidden', 'Only OAuth app tokens can call this endpoint', headers);
			}
			if (!grant.scopes.includes('authorized_user:read')) {
				return fail(
					403,
					'missing_scopes',
					'OAuthForbidden: missing scope authorized_user:read',
					headers
				);
			}
			return json(200, grant.user, headers);
		}
		const site = path.match(
			/^\/sites\/([^/]+)\/(registered_scripts(?:\/inline|\/hosted)?|custom_code(?:\/blocks)?)$/
		);
		const onPage = path.match(/^\/pages\/([^/]+)\/custom_code$/);
		if (!site && !onPage) return null;
		if (!grant.app) {
			return fail(
				403,
				'forbidden',
				'Access to this endpoint requires a bearer token obtained from an OAuth Code Grant Flow',
				headers
			);
		}
		const write = request.method !== 'GET';
		const need = write ? 'custom_code:write' : 'custom_code:read';
		if (
			!grant.scopes.includes(need) &&
			!(need.endsWith(':read') && grant.scopes.includes('custom_code:write'))
		) {
			return fail(403, 'missing_scopes', `OAuthForbidden: missing scope ${need}`, headers);
		}
		let siteId: string;
		let pageId: string | null = null;
		if (site) siteId = decodeURIComponent(site[1]);
		else {
			const p = pages.get(decodeURIComponent(onPage![1]));
			if (!p || !grant.siteIds.includes(p.siteId)) {
				return fail(404, 'resource_not_found', 'Page not found', headers);
			}
			siteId = p.siteId;
			pageId = p.id;
		}
		if (!grant.siteIds.includes(siteId)) {
			return fail(
				404,
				'resource_not_found',
				'Requested resource not found: The site cannot be found',
				headers
			);
		}
		const appKey = key(grant.app.clientId, siteId);
		const scripts = registered.get(appKey) ?? [];
		void token;

		if (site?.[2] === 'registered_scripts' && request.method === 'GET') {
			return json(
				200,
				{
					registeredScripts: scripts,
					pagination: { limit: 100, offset: 0, total: scripts.length }
				},
				headers
			);
		}
		if (
			(site?.[2] === 'registered_scripts/inline' || site?.[2] === 'registered_scripts/hosted') &&
			request.method === 'POST'
		) {
			const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
			const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
			const version = typeof body.version === 'string' ? body.version : '';
			const invalid = (message: string) => fail(400, 'validation_error', message, headers);
			if (!/^[A-Za-z0-9 ]{1,50}$/.test(displayName)) {
				return invalid('displayName must be between 1 and 50 alphanumeric characters');
			}
			if (!SEMVER.test(version)) return invalid('version must be a Semantic Version string');
			const id = scriptId(displayName);
			if (scripts.some((s) => s.id === id && s.version === version)) {
				return fail(
					409,
					'duplicate_value',
					`Script ${id} version ${version} already exists`,
					headers
				);
			}
			let hostedLocation: string;
			let integrityHash: string | null = null;
			if (site[2] === 'registered_scripts/inline') {
				const source = typeof body.sourceCode === 'string' ? body.sourceCode : '';
				if (!source.trim()) return invalid('sourceCode is required');
				if (source.length > 2000) return invalid('Inline scripts are limited to 2000 characters');
				hostedLocation = `https://cdn.prod.website-files.com/${siteId}/scripts/${id}-${version}.js`;
			} else {
				hostedLocation = typeof body.hostedLocation === 'string' ? body.hostedLocation : '';
				integrityHash = typeof body.integrityHash === 'string' ? body.integrityHash : '';
				if (!/^https?:\/\/[^\s]+$/.test(hostedLocation))
					return invalid('hostedLocation must be a URL');
				if (!SRI.test(integrityHash))
					return invalid('integrityHash must be a Sub-Resource Integrity hash');
			}
			const script: Registered = {
				id,
				displayName,
				version,
				canCopy: body.canCopy === true,
				hostedLocation,
				integrityHash,
				createdOn: iso(),
				lastUpdated: iso()
			};
			registered.set(appKey, [...scripts, script]);
			return json(201, script, headers);
		}
		if (site?.[2] === 'custom_code/blocks' && request.method === 'GET') {
			const blocks: Record<string, unknown>[] = [];
			const own = siteCode.get(appKey);
			if (own) blocks.push({ siteId, pageId: null, type: 'site', ...blockJson(own) });
			for (const [k, b] of pageCode) {
				const [client, id] = k.split('|');
				if (client !== grant.app.clientId || pages.get(id)?.siteId !== siteId) continue;
				blocks.push({ siteId, pageId: id, type: 'page', ...blockJson(b) });
			}
			const offset = Number(url.searchParams.get('offset') ?? 0);
			const limit = Math.min(100, Number(url.searchParams.get('limit') ?? 100));
			return json(
				200,
				{
					blocks: blocks.slice(offset, offset + limit),
					pagination: { limit, offset, total: blocks.length }
				},
				headers
			);
		}

		// GET, PUT or DELETE the scripts on the site or a page.
		const store = pageId ? pageCode : siteCode;
		const k = pageId ? key(grant.app.clientId, pageId) : appKey;
		if (request.method === 'GET') return json(200, blockJson(store.get(k)), headers);
		if (request.method === 'DELETE') {
			store.delete(k);
			return new Response(null, { status: 204, headers });
		}
		if (request.method === 'PUT') {
			const body = (await request.json().catch(() => ({}))) as { scripts?: unknown };
			if (!Array.isArray(body.scripts)) {
				return fail(400, 'validation_error', 'scripts must be an array', headers);
			}
			const list: Applied[] = [];
			for (const raw of body.scripts as Record<string, unknown>[]) {
				const id = asText(raw?.id);
				const version = asText(raw?.version);
				const location = raw?.location ?? 'header';
				if (!scripts.some((s) => s.id === id && s.version === version)) {
					return fail(
						400,
						'validation_error',
						`Script ${id} version ${version} is not registered to this site`,
						headers,
						[{ param: 'scripts', description: 'Unknown script' }]
					);
				}
				if (location !== 'header' && location !== 'footer') {
					return fail(400, 'validation_error', 'location must be header or footer', headers);
				}
				const attributes =
					raw.attributes && typeof raw.attributes === 'object'
						? Object.fromEntries(
								Object.entries(raw.attributes as Record<string, unknown>).map(([a, v]) => [
									a,
									String(v)
								])
							)
						: undefined;
				list.push({ id, version, location, ...(attributes ? { attributes } : {}) });
			}
			return json(200, setBlock(store, k, list), headers);
		}
		return fail(405, 'method_not_allowed', 'Method not allowed', headers);
	}

	return { oauth, handle, registered, siteCode, pageCode };
}
