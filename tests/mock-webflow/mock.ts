// A mock of the Webflow Data API v2, driven by the pinned OpenAPI spec.
//
// Every endpoint in the spec answers with a response synthesised from its schema (using the
// spec's example values where it has them). On top of that, the mock enforces bearer tokens,
// per-token rate limits with Webflow's headers and 429 + Retry-After, and holds real state for
// the endpoints Hitchflow depends on. Tests pass `mock.fetch` to the Webflow client;
// tests/mock-webflow/server.ts serves it over HTTP for local development.
import {
	buildMockComponents,
	buildMockPages,
	componentJson,
	componentProperties,
	localizedNodes,
	pageJson,
	seedStaticTranslations,
	updateNodes,
	type MockPage
} from './pages.ts';
import { buildMockForms, formJson, submissionJson } from './forms.ts';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { cmsOps, localizedItem, type MockCollection, type MockLocale } from './cms.ts';
import { settingsOps } from './settings.ts';
import { analyticsOps, type MockAnalytics } from './analytics.ts';
import { shopOps } from './shop.ts';
import { enterpriseOps, type MockEnterprise } from './enterprise.ts';
import { branchOps } from './branches.ts';
import { customCodeOps, type MockApp } from './custom-code.ts';
import { teamOps } from './team.ts';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Schema = Record<string, unknown>;

const FIXTURE = path.resolve(import.meta.dirname, '../fixtures/webflow-openapi-v2.json.gz');
let specCache: Schema | undefined;

export function loadSpec(): Schema {
	return (specCache ??= JSON.parse(zlib.gunzipSync(fs.readFileSync(FIXTURE)).toString()));
}

function deref(spec: Schema, schema: Schema | undefined): Schema {
	let s = schema ?? {};
	for (let i = 0; i < 20 && typeof s.$ref === 'string'; i++) {
		const parts = (s.$ref as string).replace(/^#\//, '').split('/');
		s = parts.reduce<Schema>((node, key) => node[key] as Schema, spec);
	}
	return s;
}

/** Builds a plausible value for a schema, preferring the spec's own examples. */
export function sampleFromSchema(spec: Schema, schema: Schema | undefined, depth = 0): Json {
	const s = deref(spec, schema);
	if ('example' in s) return s.example as Json;
	if (depth > 8) return null;
	const pick = (s.oneOf ?? s.anyOf) as Schema[] | undefined;
	if (pick?.length)
		return sampleFromSchema(
			spec,
			pick.find((x) => deref(spec, x).type !== 'null') ?? pick[0],
			depth + 1
		);
	if (Array.isArray(s.allOf)) {
		return Object.assign(
			{},
			...(s.allOf as Schema[]).map((x) => sampleFromSchema(spec, x, depth + 1))
		);
	}
	if (Array.isArray(s.enum)) return s.enum[0] as Json;
	const type = Array.isArray(s.type)
		? (s.type as string[]).find((t) => t !== 'null')
		: (s.type as string | undefined);
	if (type === 'object' || s.properties) {
		const out: Record<string, Json> = {};
		for (const [k, v] of Object.entries((s.properties as Record<string, Schema>) ?? {})) {
			out[k] = sampleFromSchema(spec, v, depth + 1);
		}
		return out;
	}
	if (type === 'array') return [sampleFromSchema(spec, s.items as Schema, depth + 1)];
	if (type === 'integer' || type === 'number') return (s.minimum as number) ?? 1;
	if (type === 'boolean') return false;
	if (type === 'string') {
		if (s.format === 'date-time' || s.format === 'date-string') return '2026-01-01T00:00:00.000Z';
		if (s.format === 'objectid') return '6407f0b1a6d5cba5bd2a1e83';
		if (s.format === 'uri') return 'https://example.com';
		if (s.format === 'email') return 'person@example.com';
		return 'string';
	}
	return null;
}

interface Route {
	method: string;
	template: string;
	pattern: RegExp;
	params: string[];
	operation: Schema;
}

function buildRoutes(spec: Schema): Route[] {
	const routes: Route[] = [];
	for (const [template, ops] of Object.entries(
		spec.paths as Record<string, Record<string, Schema>>
	)) {
		const params: string[] = [];
		const pattern = new RegExp(
			'^' + template.replace(/\{([^}]+)\}/g, (_, name) => (params.push(name), '([^/]+)')) + '$'
		);
		for (const [method, operation] of Object.entries(ops)) {
			if (['get', 'post', 'put', 'patch', 'delete'].includes(method)) {
				routes.push({ method: method.toUpperCase(), template, pattern, params, operation });
			}
		}
	}
	// Literal segments beat parameters: /sites/{site_id}/custom_domains before /sites/{site_id}.
	return routes.sort(
		(a, b) =>
			b.template.replace(/\{[^}]+\}/g, '').length - a.template.replace(/\{[^}]+\}/g, '').length
	);
}

export interface MockSite {
	id: string;
	displayName: string;
	shortName?: string;
	workspaceId?: string;
	previewUrl?: string;
	/** Localization; sites without it answer null, as Webflow does. */
	locales?: { primary: MockLocale; secondary: MockLocale[] } | null;
	/** Webflow Ecommerce; sites without it answer 409 ecommerce_not_enabled. */
	shop?: { currency: string } | null;
	/** Analyze, AEO and Optimize; sites without a product answer 403 for it, as Webflow does. */
	analytics?: MockAnalytics | null;
	/** Enterprise site configuration; sites without it answer 403 for those endpoints. */
	enterprise?: MockEnterprise | null;
}

export interface MockToken {
	scopes: string[];
	/** Webflow only lets some tokens create webhooks; false answers 403 like it does. */
	webhooks?: boolean;
	siteIds: string[];
	/** Requests per minute, as reported in X-RateLimit-Limit. */
	rateLimit?: number;
	/** Set for tokens issued to a Webflow app (OAuth), which alone may manage custom code. */
	app?: { id: string; clientId: string; displayName: string };
	/** The Webflow user who authorized the app. */
	user?: { id: string; email: string; firstName: string; lastName: string };
}

export interface MockOptions {
	tokens?: Record<string, MockToken>;
	/** Webflow apps people can authorize at /oauth/authorize (custom code). */
	apps?: MockApp[];
	sites?: MockSite[];
	/** CMS state, e.g. from buildMockCms(). Collections belong to a site by `siteId`. */
	cms?: MockCollection[];
	/** Sends webhook deliveries (defaults to global fetch; tests can capture them instead). */
	deliver?: (url: string, init: RequestInit) => Promise<unknown>;
	now?: () => number;
	/** How long each analytics request takes, so a dashboard's overlapping requests collide. */
	analyticsDelayMs?: number;
	/** How long page branch tasks take to finish; 0 finishes them at once. */
	branchTaskMs?: number;
}

export function createMockWebflow(options: MockOptions = {}) {
	const spec = loadSpec();
	const routes = buildRoutes(spec);
	const now = options.now ?? Date.now;
	const tokens = options.tokens ?? {};
	const sites = new Map((options.sites ?? []).map((s) => [s.id, s]));
	const collections = new Map((options.cms ?? []).map((c) => [c.id, c]));
	/** Uploaded assets: created by POST /sites/{id}/assets, filled by the "S3" upload. */
	const assets = new Map<
		string,
		{
			siteId: string;
			fileName: string;
			fileHash: string;
			bytes?: Uint8Array<ArrayBuffer>;
			contentType?: string;
			/** Library fixtures are hosted elsewhere and have no bytes here. */
			hostedUrl?: string;
			size?: number;
			displayName?: string;
			altText?: string | null;
			folderId?: string | null;
			createdOn?: string;
		}
	>();
	let assetCounter = 0;
	const assetFolders = new Map<
		string,
		{
			id: string;
			siteId: string;
			displayName: string;
			parentFolder: string | null;
			createdOn: string;
		}
	>();
	for (const site of options.sites ?? []) {
		const short = site.id.slice(-6);
		const photos = `${short}fold0000000000photos`.slice(0, 24);
		const logos = `${short}fold00000000000logos`.slice(0, 24);
		assetFolders.set(photos, {
			id: photos,
			siteId: site.id,
			displayName: 'Photos',
			parentFolder: null,
			createdOn: '2026-01-01T00:00:00.000Z'
		});
		assetFolders.set(logos, {
			id: logos,
			siteId: site.id,
			displayName: 'Logos',
			parentFolder: null,
			createdOn: '2026-01-01T00:00:00.000Z'
		});
		for (let i = 0; i < 12; i++) {
			const name = `library-photo-${i + 1}.jpg`;
			assets.set(`f${short}${String(i).padStart(17, '0')}`, {
				siteId: site.id,
				fileName: name,
				fileHash: '0'.repeat(32),
				contentType: 'image/jpeg',
				hostedUrl: `https://picsum.photos/seed/library${i}/800/600`,
				size: 120_000 + i * 1000,
				displayName: name,
				altText: null,
				folderId: i < 6 ? photos : null,
				createdOn: new Date(Date.UTC(2026, 0, 1 + i)).toISOString()
			});
		}
	}
	const assetJson = (id: string, origin: string) => {
		const a = assets.get(id)!;
		return {
			id,
			contentType: a.contentType ?? 'application/octet-stream',
			size: a.size ?? a.bytes?.length ?? 0,
			siteId: a.siteId,
			hostedUrl: a.hostedUrl ?? `${origin}/mock-assets/${id}/${encodeURIComponent(a.fileName)}`,
			originalFileName: a.fileName,
			displayName: a.displayName ?? a.fileName,
			altText: a.altText ?? null,
			folderId: a.folderId ?? null,
			createdOn: a.createdOn ?? '2026-01-01T00:00:00.000Z',
			lastUpdated: a.createdOn ?? '2026-01-01T00:00:00.000Z',
			variants: []
		};
	};
	let webhookSerial = 0;
	const webhooks = new Map<
		string,
		{
			id: string;
			siteId: string;
			triggerType: string;
			url: string;
			secretKey: string;
			createdOn?: string;
		}
	>();
	const deliveries: { url: string; triggerType: string; itemId: string }[] = [];
	const lastPublish = new Map<string, number>();
	const formStore = buildMockForms(options.sites ?? [], now);
	const pages = buildMockPages(
		(options.sites ?? []).map((s) => ({
			id: s.id,
			shortName: s.shortName ?? 'site',
			displayName: s.displayName ?? 'Site'
		})),
		options.cms ?? [],
		now
	);
	const components = buildMockComponents(options.sites ?? []);
	for (const site of options.sites ?? []) {
		if (site.locales) seedStaticTranslations(pages, components, site.id, site.locales);
	}
	/**
	 * A request's `localeId` for a site's pages and components: null for none or the primary, the
	 * id for a secondary locale, or an error message. `write`: the request changes static content,
	 * which Webflow allows only in secondary locales.
	 */
	const pageLocale = (
		siteId: string,
		url: URL,
		write = false
	): string | null | { error: string } => {
		const localeId = url.searchParams.get('localeId');
		if (!localeId) return write ? { error: 'localeId is required' } : null;
		const locales = sites.get(siteId)?.locales;
		if (locales?.primary.id === localeId) {
			return write ? { error: 'Static content can only be updated in secondary locales' } : null;
		}
		if (!locales?.secondary.some((l) => l.id === localeId)) {
			return { error: `Locale ${localeId} is not on this site` };
		}
		return localeId;
	};
	/** Webflow's own comment threads (left in the Designer), per site. */
	type MockComment = {
		id: string;
		commentId: string;
		siteId: string;
		pageId: string;
		url: string;
		breakpoint: string;
		content: string;
		isResolved: boolean;
		author: { userId: string; email: string; name: string };
		createdOn: string;
		lastUpdated: string;
	};
	const commentThreads = new Map<string, MockComment & { replies: MockComment[] }>();
	for (const site of options.sites ?? []) {
		const at = new Date(now() - 2 * 86400_000).toISOString();
		const base = {
			siteId: site.id,
			breakpoint: 'main',
			isResolved: false,
			createdOn: at,
			lastUpdated: at
		};
		const designer = { userId: 'wf-user-1', email: 'designer@example.com', name: 'Dee Designer' };
		const client = { userId: 'wf-user-2', email: 'client@example.com', name: 'Cal Client' };
		const t1 = `${site.id.slice(-6)}c0001`;
		const t2 = `${site.id.slice(-6)}c0002`;
		commentThreads.set(t1, {
			...base,
			id: t1,
			commentId: `${t1}-r0`,
			pageId: 'page-home',
			url: `https://${site.shortName}.webflow.io/`,
			content: 'The hero image feels too dark on mobile.',
			author: client,
			replies: [
				{
					...base,
					id: t1,
					commentId: `${t1}-r1`,
					pageId: 'page-home',
					url: `https://${site.shortName}.webflow.io/`,
					content: 'Agreed, I will lighten it.',
					author: designer
				}
			]
		});
		commentThreads.set(t2, {
			...base,
			id: t2,
			commentId: `${t2}-r0`,
			pageId: 'page-about',
			url: `https://${site.shortName}.webflow.io/about`,
			content: 'Can we add the team photo here?',
			author: client,
			replies: []
		});
	}
	const threadJson = ({ replies: _r, ...t }: MockComment & { replies: MockComment[] }) => ({
		...t,
		localeId: null,
		itemId: null,
		mentionedUsers: []
	});
	const publishes: { siteId: string; customDomains: string[]; subdomain: boolean; at: number }[] =
		[];
	const domainsOf = (siteId: string) => {
		const short = sites.get(siteId)?.shortName ?? 'site';
		return [
			{
				id: `d1${siteId.slice(-6)}`,
				url: `www.${short}.test`,
				lastPublished: null as string | null
			},
			{ id: `d2${siteId.slice(-6)}`, url: `${short}.test`, lastPublished: null as string | null }
		];
	};

	async function hmac(secret: string, message: string) {
		const key = await crypto.subtle.importKey(
			'raw',
			new TextEncoder().encode(secret),
			{ name: 'HMAC', hash: 'SHA-256' },
			false,
			['sign']
		);
		const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
		return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
	}

	/** Tells registered webhooks about anything, signed the way Webflow signs them. */
	function notifyPayload(siteId: string, triggerType: string, payload: Record<string, unknown>) {
		const send = options.deliver ?? ((url: string, init: RequestInit) => fetch(url, init));
		for (const hook of webhooks.values()) {
			if (hook.siteId !== siteId || hook.triggerType !== triggerType) continue;
			const body = JSON.stringify({ triggerType, payload });
			const timestamp = String(now());
			deliveries.push({
				url: hook.url,
				triggerType,
				itemId: typeof payload.id === 'string' ? payload.id : ''
			});
			void hmac(hook.secretKey, `${timestamp}:${body}`).then((signature) =>
				send(hook.url, {
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						'x-webflow-timestamp': timestamp,
						'x-webflow-signature': signature
					},
					body
				}).catch(() => {})
			);
		}
	}

	/** Tells registered webhooks about item changes, signed the way Webflow signs them. */
	function notify(
		siteId: string,
		triggerType: string,
		collectionId: string,
		items: { id: string }[]
	) {
		const send = options.deliver ?? ((url: string, init: RequestInit) => fetch(url, init));
		for (const hook of webhooks.values()) {
			if (hook.siteId !== siteId || hook.triggerType !== triggerType) continue;
			for (const item of items) {
				const body = JSON.stringify({ triggerType, payload: { ...item, siteId, collectionId } });
				const timestamp = String(now());
				deliveries.push({ url: hook.url, triggerType, itemId: item.id });
				void hmac(hook.secretKey, `${timestamp}:${body}`).then((signature) =>
					send(hook.url, {
						method: 'POST',
						headers: {
							'content-type': 'application/json',
							'x-webflow-timestamp': timestamp,
							'x-webflow-signature': signature
						},
						body
					}).catch(() => {})
				);
			}
		}
	}
	const usage = new Map<string, { windowStart: number; count: number }>();
	const log: { method: string; path: string; status: number }[] = [];

	const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
		new Response(status === 204 ? null : JSON.stringify(body), {
			status,
			headers: { 'content-type': 'application/json', ...headers }
		});
	const error = (
		status: number,
		code: string,
		message: string,
		headers?: Record<string, string>,
		details: unknown[] = []
	) => json(status, { code, message, externalReference: null, details }, headers);

	const settings = settingsOps(json, error);
	const shop = shopOps(json, error, options.sites ?? [], collections, notifyPayload, now);
	const analytics = analyticsOps(
		json,
		error,
		options.sites ?? [],
		pages,
		now,
		options.analyticsDelayMs ?? 0
	);
	const enterprise = enterpriseOps(json, error, options.sites ?? [], pages, collections);
	const team = teamOps(json, error, options.sites ?? []);
	const customCode = customCodeOps(json, error, {
		apps: options.apps ?? [],
		sites: options.sites ?? [],
		pages,
		tokens,
		now
	});
	const branches = branchOps(
		json,
		error,
		options.sites ?? [],
		pages,
		now,
		options.branchTaskMs ?? 1200
	);

	const sampleResponse = (route: Route | undefined) => {
		if (!route) return null;
		const responses = route.operation.responses as Record<string, Schema>;
		const code = Object.keys(responses).find((c) => c.startsWith('2')) ?? '200';
		const content = (deref(spec, responses[code]).content as Record<string, Schema> | undefined)?.[
			'application/json'
		];
		return content ? sampleFromSchema(spec, content.schema as Schema) : null;
	};
	const siteTemplate = sampleResponse(
		routes.find((r) => r.method === 'GET' && r.template === '/sites/{site_id}')
	) as Record<string, Json>;
	const siteJson = (site: MockSite) => ({
		...siteTemplate,
		customDomains: [],
		...site,
		locales: site.locales ?? null
	});

	const summary = (c: MockCollection) => ({
		id: c.id,
		displayName: c.displayName,
		singularName: c.singularName,
		slug: c.slug,
		createdOn: c.createdOn,
		lastUpdated: c.lastUpdated
	});
	const isLive = (i: MockCollection['items'][number]) => !!i.lastPublished && !i.isArchived;

	async function handleCms(
		request: Request,
		url: URL,
		template: string,
		params: Record<string, string>,
		grant: MockToken,
		headers: Record<string, string>
	): Promise<Response | null> {
		if (template === '/sites/{site_id}/forms' && request.method === 'GET') {
			const list = [...formStore.forms.values()]
				.filter((f) => f.siteId === params.site_id)
				.map(formJson);
			return json(
				200,
				{ forms: list, pagination: { limit: 100, offset: 0, total: list.length } },
				headers
			);
		}
		if (template === '/forms/{form_id}' && request.method === 'GET') {
			const form = formStore.forms.get(params.form_id);
			if (!form || !grant.siteIds.includes(form.siteId)) {
				return error(404, 'resource_not_found', 'Form not found', headers);
			}
			return json(200, formJson(form), headers);
		}
		if (template === '/sites/{site_id}/forms/{form_id}/submissions' && request.method === 'GET') {
			const offset = Number(url.searchParams.get('offset') ?? 0);
			const limit = Math.min(100, Number(url.searchParams.get('limit') ?? 100));
			const list = [...formStore.submissions.values()]
				.filter((x) => x.siteId === params.site_id && x.formId === params.form_id)
				.sort((a, b) => b.dateSubmitted.localeCompare(a.dateSubmitted))
				.map(submissionJson);
			return json(
				200,
				{
					formSubmissions: list.slice(offset, offset + limit),
					pagination: { limit, offset, total: list.length }
				},
				headers
			);
		}
		if (template === '/sites/{site_id}/form_submissions/{form_submission_id}') {
			const sub = formStore.submissions.get(params.form_submission_id);
			if (!sub || sub.siteId !== params.site_id) {
				return error(404, 'resource_not_found', 'Form submission not found', headers);
			}
			if (request.method === 'DELETE') {
				formStore.submissions.delete(sub.id);
				return new Response(null, { status: 204, headers });
			}
			if (request.method === 'PATCH') {
				const body = (await request.json()) as { formSubmissionData?: Record<string, unknown> };
				const form = formStore.forms.get(sub.formId)!;
				const hidden = new Set(
					Object.values(form.fields)
						.filter((f) => !f.userVisible)
						.map((f) => f.displayName)
				);
				for (const [key, value] of Object.entries(body.formSubmissionData ?? {})) {
					if (!hidden.has(key)) {
						return error(400, 'validation_error', `${key} is not a hidden field`, headers);
					}
					sub.formResponse[key] = value;
				}
			}
			return json(200, submissionJson(sub), headers);
		}
		if (template === '/sites/{site_id}/pages' && request.method === 'GET') {
			const list = [...pages.values()]
				.filter((p) => p.siteId === params.site_id)
				.map((p) => pageJson(p));
			const offset = Number(url.searchParams.get('offset') ?? 0);
			const limit = Number(url.searchParams.get('limit') ?? 100);
			return json(
				200,
				{
					pages: list.slice(offset, offset + limit),
					pagination: { limit, offset, total: list.length }
				},
				headers
			);
		}
		if (template.startsWith('/pages/{page_id}')) {
			const page = pages.get(params.page_id);
			if (!page || !grant.siteIds.includes(page.siteId)) {
				return error(404, 'resource_not_found', 'Page not found', headers);
			}
			const writesContent = template === '/pages/{page_id}/dom' && request.method === 'POST';
			const loc = pageLocale(page.siteId, url, writesContent);
			if (loc && typeof loc === 'object') return error(400, 'validation_error', loc.error, headers);
			if (template === '/pages/{page_id}' && request.method === 'PUT') {
				const body = (await request.json()) as Partial<MockPage>;
				const at = new Date(now()).toISOString();
				if (loc) {
					const own = (page.locales[loc] ??= { nodes: {} });
					if (typeof body.title === 'string') own.title = body.title;
					if (typeof body.slug === 'string' && page.publishedPath !== '/' && !page.collectionId) {
						own.slug = body.slug;
					}
					if (body.seo) own.seo = { ...(own.seo ?? page.seo), ...body.seo };
					if (body.openGraph) {
						own.openGraph = { ...(own.openGraph ?? page.openGraph), ...body.openGraph };
					}
					own.lastUpdated = at;
					return json(200, pageJson(page, loc), headers);
				}
				if (typeof body.title === 'string') page.title = body.title;
				if (typeof body.slug === 'string' && page.publishedPath !== '/' && !page.collectionId) {
					page.slug = body.slug;
					page.publishedPath = page.publishedPath.replace(/[^/]*$/, body.slug);
				}
				if (body.seo) page.seo = { ...page.seo, ...body.seo };
				if (body.openGraph) page.openGraph = { ...page.openGraph, ...body.openGraph };
				page.lastUpdated = at;
				return json(200, pageJson(page), headers);
			}
			if (template === '/pages/{page_id}/dom' && request.method === 'GET') {
				const all = localizedNodes(page, loc);
				const offset = Number(url.searchParams.get('offset') ?? 0);
				const limit = Number(url.searchParams.get('limit') ?? 100);
				return json(
					200,
					{
						pageId: page.id,
						branchId: null,
						nodes: all.slice(offset, offset + limit),
						pagination: { limit, offset, total: all.length },
						lastUpdated: (loc && page.locales[loc]?.lastUpdated) || page.lastUpdated
					},
					headers
				);
			}
			if (writesContent && typeof loc === 'string') {
				const body = (await request.json()) as { nodes?: Record<string, unknown>[] };
				if (!Array.isArray(body.nodes) || body.nodes.length > 1000) {
					return error(400, 'validation_error', 'nodes must be an array of up to 1000', headers);
				}
				const problem = updateNodes(page, loc, body.nodes, new Date(now()).toISOString());
				if (problem) return error(400, 'validation_error', problem, headers);
				return json(200, {}, headers);
			}
			if (template === '/pages/{page_id}' && request.method === 'GET') {
				return json(200, pageJson(page, loc), headers);
			}
		}
		if (template.startsWith('/sites/{site_id}/components')) {
			if (template === '/sites/{site_id}/components' && request.method === 'GET') {
				const list = [...components.values()]
					.filter((c) => c.siteId === params.site_id)
					.map(componentJson);
				const offset = Number(url.searchParams.get('offset') ?? 0);
				const limit = Number(url.searchParams.get('limit') ?? 100);
				return json(
					200,
					{
						components: list.slice(offset, offset + limit),
						pagination: { limit, offset, total: list.length }
					},
					headers
				);
			}
			const component = components.get(params.component_id);
			if (!component || component.siteId !== params.site_id) {
				return error(404, 'resource_not_found', 'Component not found', headers);
			}
			const writes = request.method === 'POST';
			const loc = pageLocale(component.siteId, url, writes);
			if (loc && typeof loc === 'object') return error(400, 'validation_error', loc.error, headers);
			if (template.endsWith('/dom') && request.method === 'GET') {
				const all = localizedNodes(component, loc);
				const offset = Number(url.searchParams.get('offset') ?? 0);
				const limit = Number(url.searchParams.get('limit') ?? 100);
				return json(
					200,
					{
						componentId: component.id,
						nodes: all.slice(offset, offset + limit),
						pagination: { limit, offset, total: all.length }
					},
					headers
				);
			}
			if (template.endsWith('/dom') && writes && typeof loc === 'string') {
				const body = (await request.json()) as { nodes?: Record<string, unknown>[] };
				if (!Array.isArray(body.nodes) || body.nodes.length > 1000) {
					return error(400, 'validation_error', 'nodes must be an array of up to 1000', headers);
				}
				const problem = updateNodes(component, loc, body.nodes, new Date(now()).toISOString());
				if (problem) return error(400, 'validation_error', problem, headers);
				return json(200, {}, headers);
			}
			if (template.endsWith('/properties') && request.method === 'GET') {
				return json(
					200,
					{
						componentId: component.id,
						name: component.name,
						properties: componentProperties(component, loc)
					},
					headers
				);
			}
			if (template.endsWith('/properties') && writes && typeof loc === 'string') {
				const body = (await request.json()) as {
					properties?: { propertyId: string; text: string }[];
				};
				const own = (component.locales[loc] ??= { nodes: {} });
				own.properties ??= {};
				for (const p of body.properties ?? []) {
					const prop = component.properties.find((x) => x.propertyId === p.propertyId);
					if (!prop) {
						return error(400, 'validation_error', `Property ${p.propertyId} not found`, headers);
					}
					own.properties[p.propertyId] = /rich/i.test(prop.type)
						? { html: p.text, text: p.text.replace(/<[^>]*>/g, '') }
						: { html: null, text: p.text };
				}
				return json(
					200,
					{ componentId: component.id, properties: componentProperties(component, loc) },
					headers
				);
			}
		}
		if (template.startsWith('/sites/{site_id}/comments')) {
			const forSite = [...commentThreads.values()].filter((t) => t.siteId === params.site_id);
			if (template === '/sites/{site_id}/comments' && request.method === 'GET') {
				const list = forSite.map(threadJson);
				return json(
					200,
					{ comments: list, pagination: { limit: 100, offset: 0, total: list.length } },
					headers
				);
			}
			const thread = commentThreads.get(params.comment_thread_id);
			if (!thread || thread.siteId !== params.site_id) {
				return error(404, 'resource_not_found', 'Comment thread not found', headers);
			}
			if (template === '/sites/{site_id}/comments/{comment_thread_id}') {
				if (request.method === 'PATCH') {
					const body = (await request.json()) as { resolved?: boolean };
					thread.isResolved = !!body.resolved;
					thread.lastUpdated = new Date(now()).toISOString();
				}
				return json(200, threadJson(thread), headers);
			}
			if (template === '/sites/{site_id}/comments/{comment_thread_id}/replies') {
				if (request.method === 'POST') {
					const body = (await request.json()) as { content?: string };
					const at = new Date(now()).toISOString();
					const { replies: _existing, ...threadFields } = thread;
					const reply: MockComment = {
						...threadFields,
						commentId: `${thread.id}-r${thread.replies.length + 1}`,
						content: String(body.content ?? ''),
						author: { userId: 'wf-api', email: 'api@webflow.test', name: 'API' },
						createdOn: at,
						lastUpdated: at
					};
					thread.replies.push(reply);
					thread.lastUpdated = at;
					const out = reply;
					return json(
						200,
						{
							...out,
							author: { id: 'wf-api', email: 'api@webflow.test', name: 'API' },
							mentionedUsers: []
						},
						headers
					);
				}
				const replies = thread.replies.map(({ author, ...r }) => ({
					...r,
					author: { id: author.userId, email: author.email, name: author.name },
					mentionedUsers: []
				}));
				return json(
					200,
					{ comments: replies, pagination: { limit: 100, offset: 0, total: replies.length } },
					headers
				);
			}
		}
		if (template === '/sites/{site_id}/custom_domains' && request.method === 'GET') {
			return json(200, { customDomains: domainsOf(params.site_id) }, headers);
		}
		if (template === '/sites/{site_id}/publish' && request.method === 'POST') {
			const t = now();
			const last = lastPublish.get(params.site_id) ?? 0;
			if (t - last < 60_000) {
				return error(429, 'too_many_requests', 'Site publishes are limited to one per minute', {
					...headers,
					'retry-after': String(Math.ceil((last + 60_000 - t) / 1000))
				});
			}
			const body = (await request.json()) as {
				customDomains?: string[];
				publishToWebflowSubdomain?: boolean;
			};
			lastPublish.set(params.site_id, t);
			publishes.push({
				siteId: params.site_id,
				customDomains: body.customDomains ?? [],
				subdomain: !!body.publishToWebflowSubdomain,
				at: t
			});
			// Items queued for the next publish go live.
			for (const c of collections.values()) {
				if (c.siteId !== params.site_id) continue;
				for (const item of c.items) {
					if (!item.isArchived && !item.isDraft) item.lastPublished = new Date(t).toISOString();
				}
			}
			const domains = domainsOf(params.site_id).filter((d) =>
				(body.customDomains ?? []).includes(d.id)
			);
			return json(
				202,
				{ customDomains: domains, publishToWebflowSubdomain: !!body.publishToWebflowSubdomain },
				headers
			);
		}
		if (template === '/sites/{site_id}/webhooks' && request.method === 'POST') {
			if (grant.webhooks === false) {
				return error(
					403,
					'not_authorized',
					'OAuthForbidden: requires a Data Client App token',
					headers
				);
			}
			const body = (await request.json()) as { triggerType?: string; url?: string };
			if (!body.triggerType || !body.url) {
				return error(400, 'validation_error', 'triggerType and url are required', headers);
			}
			// Unique across deletes and restarts, like Webflow's ids (the app keeps them in D1).
			const id = `w${(Date.now().toString(16) + String(++webhookSerial).padStart(6, '0')).padStart(23, '0')}`;
			const hook = {
				id,
				siteId: params.site_id,
				triggerType: body.triggerType,
				url: body.url,
				secretKey: `whsec_${id}`,
				createdOn: new Date().toISOString()
			};
			webhooks.set(id, hook);
			return json(200, hook, headers);
		}
		if (template === '/sites/{site_id}/webhooks' && request.method === 'GET') {
			const list = [...webhooks.values()].filter((h) => h.siteId === params.site_id);
			return json(200, { webhooks: list.map(({ secretKey: _s, ...h }) => h) }, headers);
		}
		if (template === '/webhooks/{webhook_id}' && request.method === 'DELETE') {
			if (!webhooks.delete(params.webhook_id)) {
				return error(404, 'resource_not_found', 'Webhook not found', headers);
			}
			return new Response(null, { status: 204, headers });
		}
		if (template === '/sites/{site_id}/assets' && request.method === 'GET') {
			const offset = Number(url.searchParams.get('offset') ?? 0);
			const limit = Math.min(100, Number(url.searchParams.get('limit') ?? 100));
			// Newest first; uploads count once their bytes arrived.
			const all = [...assets.entries()]
				.filter(([, a]) => a.siteId === params.site_id && (a.bytes || a.hostedUrl))
				.map(([id]) => assetJson(id, url.origin))
				.sort((x, y) => y.createdOn.localeCompare(x.createdOn));
			return json(
				200,
				{
					assets: all.slice(offset, offset + limit),
					pagination: { limit, offset, total: all.length }
				},
				headers
			);
		}
		if (template === '/sites/{site_id}/asset_folders' && request.method === 'GET') {
			const list = [...assetFolders.values()]
				.filter((f) => f.siteId === params.site_id)
				.map((f) => ({
					...f,
					assets: [...assets.entries()]
						.filter(([, a]) => a.folderId === f.id && (a.bytes || a.hostedUrl))
						.map(([id]) => id),
					lastUpdated: f.createdOn
				}));
			return json(
				200,
				{ assetFolders: list, pagination: { limit: 100, offset: 0, total: list.length } },
				headers
			);
		}
		if (template === '/sites/{site_id}/asset_folders' && request.method === 'POST') {
			const body = (await request.json()) as { displayName?: string; parentFolder?: string };
			if (!body.displayName)
				return error(400, 'validation_error', 'displayName is required', headers);
			const id = `fold${String(++assetCounter).padStart(20, '0')}`;
			const folder = {
				id,
				siteId: params.site_id,
				displayName: body.displayName,
				parentFolder: body.parentFolder ?? null,
				createdOn: new Date(now()).toISOString()
			};
			assetFolders.set(id, folder);
			return json(200, { ...folder, assets: [], lastUpdated: folder.createdOn }, headers);
		}
		if (template === '/assets/{asset_id}') {
			const a = assets.get(params.asset_id);
			if (!a || !grant.siteIds.includes(a.siteId)) {
				return error(404, 'resource_not_found', 'Asset not found', headers);
			}
			if (request.method === 'DELETE') {
				assets.delete(params.asset_id);
				return new Response(null, { status: 204, headers });
			}
			if (request.method === 'PATCH') {
				const body = (await request.json()) as { displayName?: string; altText?: string };
				if (typeof body.displayName === 'string') a.displayName = body.displayName;
				if (typeof body.altText === 'string') a.altText = body.altText;
			}
			return json(200, assetJson(params.asset_id, url.origin), headers);
		}
		if (template === '/sites/{site_id}/assets' && request.method === 'POST') {
			const body = (await request.json()) as {
				fileName?: string;
				fileHash?: string;
				parentFolder?: string;
			};
			if (!body.fileName || !/^[a-f0-9]{32}$/.test(body.fileHash ?? '')) {
				return error(400, 'validation_error', 'fileName and an MD5 fileHash are required', headers);
			}
			const id = `a${String(++assetCounter).padStart(23, '0')}`;
			assets.set(id, {
				siteId: params.site_id,
				fileName: body.fileName,
				fileHash: body.fileHash!,
				folderId: body.parentFolder ?? null,
				createdOn: new Date(now()).toISOString()
			});
			const hostedUrl = `${url.origin}/mock-assets/${id}/${encodeURIComponent(body.fileName)}`;
			return json(
				200,
				{
					id,
					contentType: 'application/octet-stream',
					parentFolder: null,
					uploadUrl: `${url.origin}/s3-upload/${id}`,
					uploadDetails: {
						acl: 'public-read',
						bucket: 'mock-bucket',
						key: `${params.site_id}/${id}_${body.fileName}`,
						Policy: 'mock-policy',
						'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
						'X-Amz-Credential': 'mock',
						'X-Amz-Date': '20260101T000000Z',
						'X-Amz-Signature': 'mock',
						success_action_status: '201',
						'content-type': 'application/octet-stream',
						'Cache-Control': 'max-age=31536000, must-revalidate'
					},
					assetUrl: hostedUrl,
					hostedUrl,
					originalFileName: body.fileName,
					createdOn: new Date().toISOString(),
					lastUpdated: new Date().toISOString()
				},
				headers
			);
		}
		if (template === '/sites/{site_id}/collections' && request.method === 'GET') {
			const list = [...collections.values()].filter((c) => c.siteId === params.site_id);
			return json(200, { collections: list.map(summary) }, headers);
		}
		if (!template.startsWith('/collections/{collection_id}')) return null;
		const c = collections.get(params.collection_id);
		if (!c || !grant.siteIds.includes(c.siteId)) {
			return error(404, 'resource_not_found', 'Requested resource not found: Collection', headers);
		}
		const body = ['POST', 'PATCH', 'DELETE'].includes(request.method)
			? ((await request.json().catch(() => ({}))) as Record<string, unknown>)
			: {};
		const ids = (body.itemIds ?? (body.items as { id: string }[] | undefined)?.map((i) => i.id)) as
			string[] | undefined;
		const route = `${request.method} ${template.replace('/collections/{collection_id}', '')}`;
		// Localization: which secondary locale a request is about ('' for the primary).
		const localeOf = (id: unknown): string | Response => {
			if (typeof id !== 'string' || !id || id === c.cmsLocaleId) return '';
			if (c.locales?.includes(id)) return id;
			return error(400, 'validation_error', `Unknown cmsLocaleId ${id}`, headers);
		};
		if (request.method === 'GET') {
			const loc = localeOf(url.searchParams.get('cmsLocaleId'));
			if (loc instanceof Response) return loc;
			if (loc && (route === 'GET /items' || route === 'GET /items/{item_id}')) {
				if (route === 'GET /items/{item_id}') {
					const item = c.items.find((i) => i.id === params.item_id);
					return item
						? json(200, localizedItem(c, item, loc), headers)
						: error(404, 'resource_not_found', 'Requested resource not found: Item', headers);
				}
				const offset = Number(url.searchParams.get('offset') ?? 0);
				const limit = Math.min(100, Number(url.searchParams.get('limit') ?? 100));
				const page = cmsOps.list(c, offset, limit);
				return json(
					200,
					{ ...page, items: page.items.map((i) => localizedItem(c, i, loc)) },
					headers
				);
			}
		}
		if (route === 'PATCH /items') {
			const entries = (body.items ?? []) as { id: string; cmsLocaleId?: string }[];
			const locales = new Set(entries.map((e) => localeOf(e.cmsLocaleId)));
			for (const loc of locales) if (loc instanceof Response) return loc;
			const loc = [...locales][0] as string | undefined;
			if (loc && locales.size === 1) {
				try {
					const items = cmsOps.updateLocale(c, loc, entries as never);
					notify(c.siteId, 'collection_item_changed', c.id, items);
					return json(200, { items }, headers);
				} catch (e) {
					return error(404, 'resource_not_found', String((e as Error).message), headers);
				}
			}
		}
		if (route === 'POST /items/publish' && Array.isArray(body.items)) {
			const entries = body.items as { id: string; cmsLocaleIds?: string[] }[];
			for (const e of entries) {
				for (const loc of e.cmsLocaleIds ?? []) {
					const ok = localeOf(loc);
					if (ok instanceof Response) return ok;
				}
			}
			const published = cmsOps.publishLocales(c, entries);
			return json(202, { publishedItemIds: published, errors: [] }, headers);
		}
		try {
			switch (route) {
				case 'GET ':
					return json(200, { ...summary(c), fields: c.fields }, headers);
				case 'GET /items':
				case 'GET /items/live': {
					const offset = Number(url.searchParams.get('offset') ?? 0);
					const limit = Math.min(100, Number(url.searchParams.get('limit') ?? 100));
					const source = route.endsWith('live') ? { ...c, items: c.items.filter(isLive) } : c;
					return json(200, cmsOps.list(source, offset, limit), headers);
				}
				case 'GET /items/{item_id}':
				case 'GET /items/{item_id}/live': {
					const item = c.items.find(
						(i) => i.id === params.item_id && (!route.endsWith('live') || isLive(i))
					);
					return item
						? json(200, item, headers)
						: error(404, 'resource_not_found', 'Requested resource not found: Item', headers);
				}
				case 'PATCH /items': {
					const items = cmsOps.update(c, body.items as never);
					notify(c.siteId, 'collection_item_changed', c.id, items);
					return json(200, { items }, headers);
				}
				case 'PATCH /items/live': {
					const items = cmsOps.update(c, body.items as never);
					cmsOps.publish(
						c,
						items.map((i) => i.id)
					);
					return json(200, { items }, headers);
				}
				case 'POST /items/insert':
				case 'POST /items': {
					const entries = (body.items as never) ?? [body];
					const items = cmsOps.insert(c, entries);
					notify(c.siteId, 'collection_item_created', c.id, items);
					return json(202, entries === body.items ? { items } : items[0], headers);
				}
				case 'POST /items/live': {
					const entries = (body.items as never) ?? [body];
					const items = cmsOps.insert(c, entries);
					cmsOps.publish(
						c,
						items.map((i) => i.id)
					);
					return json(202, entries === body.items ? { items } : items[0], headers);
				}
				case 'POST /items/publish': {
					const published = cmsOps.publish(c, ids ?? []);
					notify(
						c.siteId,
						'collection_item_published',
						c.id,
						published.map((id) => ({ id }))
					);
					return json(202, { publishedItemIds: published, errors: [] }, headers);
				}
				case 'DELETE /items':
					cmsOps.remove(c, ids ?? []);
					notify(
						c.siteId,
						'collection_item_deleted',
						c.id,
						(ids ?? []).map((id) => ({ id }))
					);
					return new Response(null, { status: 204, headers });
				case 'DELETE /items/live':
					cmsOps.unpublish(c, ids ?? []);
					notify(
						c.siteId,
						'collection_item_unpublished',
						c.id,
						(ids ?? []).map((id) => ({ id }))
					);
					return new Response(null, { status: 204, headers });
			}
		} catch (e) {
			const status = (e as { status?: number }).status ?? 400;
			return error(
				status,
				status === 404 ? 'resource_not_found' : 'validation_error',
				String((e as Error).message),
				headers
			);
		}
		return null;
	}

	/** Stands in for Webflow's S3 bucket and CDN. */
	async function handleStorage(request: Request, url: URL): Promise<Response | null> {
		const upload = url.pathname.match(/^\/s3-upload\/([^/]+)$/);
		if (upload && request.method === 'POST') {
			const asset = assets.get(upload[1]);
			if (!asset) return new Response('NoSuchUpload', { status: 404 });
			const form = await request.formData();
			const file = form.get('file');
			if (!(file instanceof Blob)) return new Response('Missing file', { status: 400 });
			asset.bytes = new Uint8Array(await file.arrayBuffer());
			asset.contentType = file.type || 'application/octet-stream';
			return new Response(null, { status: 201 });
		}
		const hosted = url.pathname.match(/^\/mock-assets\/([^/]+)\//);
		if (hosted && request.method === 'GET') {
			const asset = assets.get(hosted[1]);
			if (!asset?.bytes) return new Response('Not found', { status: 404 });
			return new Response(asset.bytes, {
				headers: { 'content-type': asset.contentType ?? 'application/octet-stream' }
			});
		}
		return null;
	}

	async function handle(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const storage = (await handleStorage(request, url)) ?? (await settings.storage(request, url));
		if (storage) return storage;
		// A visitor submitting a form on the published site (no token).
		// Test helper, not Webflow: a visitor checks out (an order, a webhook, a notification).
		const checkout = url.pathname.match(/^\/mock\/shop\/([^/]+)\/orders$/);
		if (checkout && request.method === 'POST') {
			const order = shop.placeOrder(decodeURIComponent(checkout[1]));
			return order
				? json(201, order)
				: error(409, 'ecommerce_not_enabled', 'Ecommerce is not enabled for this site');
		}
		const visitor = url.pathname.match(/^\/site\/forms\/([^/]+)$/);
		if (visitor && request.method === 'POST') {
			const name = decodeURIComponent(visitor[1]);
			const siteId = (options.sites ?? [])[0]?.id;
			const form = [...formStore.forms.values()].find(
				(f) => f.siteId === siteId && f.displayName.toLowerCase() === name.toLowerCase()
			);
			if (!form) return error(404, 'resource_not_found', 'Form not found');
			const type = request.headers.get('content-type') ?? '';
			const response: Record<string, unknown> = type.includes('application/json')
				? ((await request.json()) as Record<string, unknown>)
				: Object.fromEntries(
						[...(await request.formData()).entries()].map(([k, v]) => [
							k,
							typeof v === 'string' ? v : v.name
						])
					);
			const sub = formStore.add(form, response);
			notifyPayload(form.siteId, 'form_submission', {
				name: form.displayName,
				siteId: form.siteId,
				data: response,
				submittedAt: sub.dateSubmitted,
				id: sub.id,
				formId: form.id,
				formElementId: `el-${form.id}`,
				pageId: form.pageId
			});
			const back = request.headers.get('referer');
			return back
				? new Response(null, { status: 303, headers: { location: back } })
				: json(200, { ok: true, id: sub.id });
		}
		// Webflow's OAuth screens and token exchange (no bearer token).
		const oauth = await customCode.oauth(request, url);
		if (oauth) return oauth;
		const path = url.pathname.replace(/^\/v2/, '');
		const token = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
		const grant = tokens[token];
		if (!grant) return error(401, 'not_authorized', 'Request not authorized');

		const limit = grant.rateLimit ?? 60;
		const t = now();
		const u = usage.get(token) ?? { windowStart: t, count: 0 };
		if (t - u.windowStart >= 60_000) Object.assign(u, { windowStart: t, count: 0 });
		u.count++;
		usage.set(token, u);
		const rateHeaders = {
			'x-ratelimit-limit': String(limit),
			'x-ratelimit-remaining': String(Math.max(0, limit - u.count))
		};
		if (u.count > limit) {
			const retry = Math.ceil((u.windowStart + 60_000 - t) / 1000);
			return error(429, 'too_many_requests', 'Too Many Requests', {
				...rateHeaders,
				'retry-after': String(retry)
			});
		}

		// Beta endpoints (not in the v2 spec): JSON-LD schema markup on pages.
		const beta = url.pathname.match(/^\/beta\/pages\/([^/]+)\/schema-markup$/);
		if (beta) {
			const page = pages.get(decodeURIComponent(beta[1]));
			if (!page || !grant.siteIds.includes(page.siteId)) {
				return error(404, 'resource_not_found', 'Page not found', rateHeaders);
			}
			const scopes = grant.scopes.map((s) => s.toLowerCase());
			if (request.method === 'PUT') {
				if (!scopes.includes('pages:write')) {
					return error(
						403,
						'missing_scopes',
						'OAuthForbidden: missing scope pages:write',
						rateHeaders
					);
				}
				const body = (await request.json()) as { jsonLdSchema?: unknown };
				let value: unknown = body.jsonLdSchema ?? null;
				if (typeof value === 'string') {
					try {
						value = JSON.parse(value.replace(/^\s*<script[^>]*>|<\/script>\s*$/g, '')) as unknown;
					} catch {
						return error(400, 'validation_error', 'jsonLdSchema is not valid JSON', rateHeaders);
					}
				}
				if (value !== null && (typeof value !== 'object' || Array.isArray(value))) {
					return error(400, 'validation_error', 'jsonLdSchema must be an object', rateHeaders);
				}
				page.jsonLdSchema = value as Record<string, unknown> | null;
			} else if (request.method !== 'GET') {
				return error(405, 'method_not_allowed', 'Method not allowed', rateHeaders);
			}
			return json(
				200,
				{
					id: page.id,
					siteId: page.siteId,
					localeId: null,
					effectiveLocaleId: page.jsonLdSchema ? 'primary' : null,
					publishedPath: page.publishedPath,
					lastUpdated: page.lastUpdated,
					jsonLdSchema: page.jsonLdSchema,
					rawJsonLdSchema: page.jsonLdSchema ? JSON.stringify(page.jsonLdSchema) : null,
					isInherited: false
				},
				rateHeaders
			);
		}

		// Custom code and who authorized the app: OAuth app tokens only.
		const scripts = await customCode.handle(request, url, token, grant, rateHeaders);
		if (scripts) return scripts;
		// Beta: page branches.
		const branching = await branches.beta(request, url, grant, rateHeaders);
		if (branching) return branching;
		// Beta: AEO recommendations.
		const recommendations = await analytics.beta(request, url, grant, token, rateHeaders);
		if (recommendations) return recommendations;
		// Beta: llms.txt, robots.txt text and sitemap settings.
		const enterpriseBeta = await enterprise.beta(request, url, grant, rateHeaders);
		if (enterpriseBeta) return enterpriseBeta;

		const route = routes.find((r) => r.method === request.method && r.pattern.test(path));
		if (!route)
			return error(404, 'route_not_found', `No route for ${request.method} ${path}`, rateHeaders);
		const match = path.match(route.pattern)!;
		const params = Object.fromEntries(
			route.params.map((p, i) => [p, decodeURIComponent(match[i + 1])])
		);

		// Scope check, read from the operation's description ("Required scope | `cms:read`").
		const description = route.operation.description;
		const required = (typeof description === 'string' ? description : '')
			.match(/[Rr]equired scope[^`]*`([^`]+)`/)?.[1]
			?.toLowerCase();
		const scopes = grant.scopes.map((s) => s.toLowerCase());
		const writeImplies =
			required?.endsWith(':read') && scopes.includes(required.replace(':read', ':write'));
		if (required && !scopes.includes(required) && !writeImplies) {
			return error(403, 'missing_scopes', `OAuthForbidden: missing scope ${required}`, rateHeaders);
		}
		if (params.site_id && !grant.siteIds.includes(params.site_id)) {
			return error(
				404,
				'resource_not_found',
				'Requested resource not found: The site cannot be found',
				rateHeaders
			);
		}

		// Stateful endpoints.
		if (route.template === '/token/introspect') {
			return json(
				200,
				{
					authorization: {
						id: 'auth_' + token.slice(0, 6),
						createdOn: '2026-01-01T00:00:00.000Z',
						lastUsed: new Date(t).toISOString(),
						grantType: grant.app ? 'authorization_code' : 'client_credentials',
						rateLimit: limit,
						scope: grant.scopes.join(','),
						authorizedTo: { siteIds: grant.siteIds, workspaceIds: [], userIds: [] }
					},
					...(grant.app
						? {
								application: {
									id: grant.app.id,
									displayName: grant.app.displayName,
									description: 'A Webflow app for the mock',
									homepage: 'https://example.com'
								}
							}
						: {})
				},
				rateHeaders
			);
		}
		if (route.template === '/sites' && request.method === 'GET') {
			return json(
				200,
				{ sites: grant.siteIds.flatMap((id) => (sites.has(id) ? [siteJson(sites.get(id)!)] : [])) },
				rateHeaders
			);
		}
		if (route.template === '/sites/{site_id}' && request.method === 'GET') {
			const site = sites.get(params.site_id);
			return site
				? json(200, siteJson(site), rateHeaders)
				: error(404, 'resource_not_found', 'Site not found', rateHeaders);
		}

		const workspaceId = params.workspace_id ?? params.workspace_id_or_slug;
		if (
			workspaceId &&
			!grant.siteIds.some((id) => sites.get(id)?.workspaceId === workspaceId) &&
			workspaceId !== 'acme'
		) {
			return error(403, 'forbidden', 'This token cannot access this workspace', rateHeaders);
		}
		const people = await team.handle(request, url, route.template, params, rateHeaders);
		if (people) return people;
		const config = await enterprise.handle(request, url, route.template, params, rateHeaders);
		if (config) return config;
		if (route.template === '/sites/{site_id}' && request.method === 'PATCH') {
			return json(200, siteJson(sites.get(params.site_id)!), rateHeaders);
		}

		const report = await analytics.handle(
			request,
			url,
			route.template,
			params,
			grant,
			token,
			rateHeaders
		);
		if (report) return report;
		const ecom = await shop.handle(request, url, route.template, params, grant, rateHeaders);
		if (ecom) return ecom;
		const cms = await handleCms(request, url, route.template, params, grant, rateHeaders);
		if (cms) return cms;
		const setting = await settings.handle(request, url, route.template, params, rateHeaders);
		if (setting) return setting;

		// Everything else: a response synthesised from the spec.
		const responses = route.operation.responses as Record<string, Schema>;
		const code = Object.keys(responses).find((c) => c.startsWith('2')) ?? '200';
		if (code === '204') return new Response(null, { status: 204, headers: rateHeaders });
		return json(Number(code), sampleResponse(route), rateHeaders);
	}

	return {
		log,
		sites,
		shop,
		enterprise,
		team,
		branches,
		customCode,
		collections,
		assets,
		webhooks,
		deliveries,
		publishes,
		async fetch(input: RequestInfo | URL, init?: RequestInit) {
			const request = input instanceof Request ? input : new Request(input, init);
			const response = await handle(request);
			log.push({
				method: request.method,
				path: new URL(request.url).pathname,
				status: response.status
			});
			return response;
		}
	};
}

export type MockWebflow = ReturnType<typeof createMockWebflow>;
