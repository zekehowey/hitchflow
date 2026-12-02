// Static pages: titles, slugs, SEO and Open Graph, JSON-LD schema markup, and (read-only) page text.
// Read live from Webflow; every edit checks the values it started from against Webflow's current
// page, so two people editing the same page can't silently overwrite each other.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import * as v from 'valibot';
import { requireSite } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { publish } from '#lib/server/realtime.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { WebflowApiError, type WebflowClient } from '#lib/server/webflow/client.js';
import { topics } from '#lib/realtime/protocol.js';

const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const PageId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}$/));

interface WebflowPage {
	id: string;
	title?: string;
	slug?: string;
	parentId?: string | null;
	collectionId?: string | null;
	lastUpdated?: string;
	archived?: boolean;
	draft?: boolean;
	publishedPath?: string | null;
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
function view(p: WebflowPage) {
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
export type PageView = ReturnType<typeof view>;

async function requirePages(siteId: string) {
	const access = await requireSite(siteId);
	if (!access.policy.modules.pages) error(403, 'Your role does not include Pages & SEO.');
	return { ...access, client: await clientForSite(access.site) };
}

function explain(e: unknown): never {
	if (e instanceof WebflowApiError) {
		if (e.isAuthError) error(400, "Webflow rejected this site's token. Reconnect the site.");
		if (e.isForbidden) {
			error(403, "This site's Webflow token can't edit pages. Reconnect it with pages:write.");
		}
		if (e.status === 404) error(404, 'That page is gone from Webflow.');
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

async function fetchPage(client: WebflowClient, pageId: string) {
	try {
		return await client.request<WebflowPage>('GET', `/pages/${encodeURIComponent(pageId)}`);
	} catch (e) {
		explain(e);
	}
}

export const listPages = query(Id, async (siteId) => {
	const { site, client } = await requirePages(siteId);
	const all: WebflowPage[] = [];
	try {
		for (let offset = 0; offset < 2000; offset += 100) {
			const page = await client.request<{ pages?: WebflowPage[] }>(
				'GET',
				`/sites/${encodeURIComponent(site.webflowSiteId)}/pages`,
				{ query: { limit: 100, offset } }
			);
			all.push(...(page.pages ?? []));
			if ((page.pages?.length ?? 0) < 100) break;
		}
	} catch (e) {
		if (e instanceof WebflowApiError && e.isForbidden) {
			return { available: false as const, pages: [], domain: null };
		}
		explain(e);
	}
	return {
		available: true as const,
		pages: all.map(view).sort((a, b) => a.path.localeCompare(b.path)),
		domain: site.domainsCache?.[0]?.url ?? (site.shortName ? `${site.shortName}.webflow.io` : null)
	};
});

export const getPage = query(
	v.object({ siteId: Id, pageId: PageId }),
	async ({ siteId, pageId }) => {
		const { client, site } = await requirePages(siteId);
		const page = view(await fetchPage(client, pageId));
		// Page text and schema markup are extras: a page still opens if either is unavailable.
		const [text, schema] = await Promise.all([
			client
				.request<{ nodes?: { id: string; type: string; text?: { text?: string | null } }[] }>(
					'GET',
					`/pages/${encodeURIComponent(pageId)}/dom`,
					{ query: { limit: 100 } }
				)
				.then((d) =>
					(d.nodes ?? [])
						.filter((n) => n.type === 'text' && n.text?.text?.trim())
						.map((n) => ({ id: n.id, text: n.text!.text! }))
				)
				.catch(() => null),
			client
				.request<{ jsonLdSchema?: Record<string, unknown> | null }>(
					'GET',
					`/pages/${encodeURIComponent(pageId)}/schema-markup`,
					{ beta: true }
				)
				.then((r) => ({ available: true, json: r.jsonLdSchema ?? null }))
				.catch(() => ({ available: false, json: null }))
		]);
		return {
			page,
			text,
			schema: {
				available: schema.available,
				text: schema.json ? JSON.stringify(schema.json, null, 2) : ''
			},
			domain:
				site.domainsCache?.[0]?.url ?? (site.shortName ? `${site.shortName}.webflow.io` : null)
		};
	}
);

const Slug = v.pipe(
	v.string(),
	v.trim(),
	v.maxLength(256),
	v.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and hyphens.')
);
const Text = (max: number) => v.pipe(v.string(), v.maxLength(max));
const Changes = v.object({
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
type Changes = v.InferOutput<typeof Changes>;
type Field = keyof Changes;

/** Webflow's page update body for the changed fields. */
function body(changes: Changes, current: PageView) {
	const out: Record<string, unknown> = {};
	if (changes.title !== undefined) out.title = changes.title;
	if (changes.slug !== undefined) out.slug = changes.slug;
	if (changes.seoTitle !== undefined || changes.seoDescription !== undefined) {
		out.seo = {
			title: changes.seoTitle ?? current.seoTitle,
			description: changes.seoDescription ?? current.seoDescription
		};
	}
	const og: (keyof Changes)[] = [
		'ogTitle',
		'ogTitleCopied',
		'ogDescription',
		'ogDescriptionCopied'
	];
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

/** Applies changes to one page if nobody changed the same fields since `base` was read. */
async function applyChanges(
	client: WebflowClient,
	pageId: string,
	changes: Changes,
	base: Partial<Record<Field, unknown>>
) {
	const current = view(await fetchPage(client, pageId));
	const fields = Object.keys(changes) as Field[];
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
			body: update
		});
		return { ok: true as const, page: view({ ...saved, id: saved.id ?? pageId }) };
	} catch (e) {
		explain(e);
	}
}

const Base = v.record(v.string(), v.unknown());

export const updatePage = command(
	v.object({ siteId: Id, pageId: PageId, changes: Changes, base: Base }),
	async ({ siteId, pageId, changes, base }) => {
		const { client, user } = await requirePages(siteId);
		const result = await applyChanges(client, pageId, changes, base);
		if (result.ok) {
			await audit(getRequestEvent().locals.db, {
				actorUserId: user.id,
				action: 'page.update',
				siteId,
				target: pageId,
				data: { page: result.page.title, fields: Object.keys(changes) }
			});
			await publish(`site:${siteId}`, [topics.pages(siteId)], user.id);
			void getPage({ siteId, pageId }).refresh();
			void listPages(siteId).refresh();
		}
		return result;
	}
);

/** The bulk SEO table: several pages at once, each checked on its own. */
export const updatePages = command(
	v.object({
		siteId: Id,
		edits: v.pipe(
			v.array(v.object({ pageId: PageId, changes: Changes, base: Base })),
			v.minLength(1),
			v.maxLength(100)
		)
	}),
	async ({ siteId, edits }) => {
		const { client, user } = await requirePages(siteId);
		const results: { pageId: string; ok: boolean; conflicts?: Field[]; error?: string }[] = [];
		for (const edit of edits) {
			try {
				const r = await applyChanges(client, edit.pageId, edit.changes, edit.base);
				results.push(
					r.ok
						? { pageId: edit.pageId, ok: true }
						: { pageId: edit.pageId, ok: false, conflicts: r.conflicts }
				);
			} catch (e) {
				const message =
					e && typeof e === 'object' && 'body' in e
						? String((e as { body?: { message?: string } }).body?.message ?? 'Failed.')
						: 'Failed.';
				results.push({ pageId: edit.pageId, ok: false, error: message });
			}
		}
		const saved = results.filter((r) => r.ok).length;
		if (saved) {
			await audit(getRequestEvent().locals.db, {
				actorUserId: user.id,
				action: 'page.bulk_update',
				siteId,
				data: { pages: saved }
			});
			await publish(`site:${siteId}`, [topics.pages(siteId)], user.id);
		}
		void listPages(siteId).refresh();
		return { results };
	}
);

/** JSON-LD schema markup (Webflow beta API). An empty value clears it. */
export const updateSchemaMarkup = command(
	v.object({ siteId: Id, pageId: PageId, jsonLd: v.pipe(v.string(), v.maxLength(60_000)) }),
	async ({ siteId, pageId, jsonLd }) => {
		const { client, user } = await requirePages(siteId);
		let value: Record<string, unknown> | null = null;
		if (jsonLd.trim()) {
			let parsed: unknown;
			try {
				parsed = JSON.parse(jsonLd.replace(/^\s*<script[^>]*>|<\/script>\s*$/gi, ''));
			} catch {
				error(400, "That isn't valid JSON. Check for a missing comma or quote.");
			}
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
				error(
					400,
					'Schema markup must be one JSON object, e.g. { "@context": "https://schema.org", … }.'
				);
			}
			value = parsed as Record<string, unknown>;
		}
		try {
			await client.request('PUT', `/pages/${encodeURIComponent(pageId)}/schema-markup`, {
				beta: true,
				body: { jsonLdSchema: value }
			});
		} catch (e) {
			explain(e);
		}
		await audit(getRequestEvent().locals.db, {
			actorUserId: user.id,
			action: 'page.schema',
			siteId,
			target: pageId
		});
		await publish(`site:${siteId}`, [topics.pages(siteId)], user.id);
		void getPage({ siteId, pageId }).refresh();
	}
);
