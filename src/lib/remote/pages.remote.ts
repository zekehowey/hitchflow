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
import { WebflowApiError } from '#lib/server/webflow/client.js';
import { mayChangeLocale, requireLocale } from '#lib/server/locale-guard.js';
import {
	applyPageChanges,
	explainPages,
	fetchPage,
	PageChanges,
	pageView,
	type PageField,
	type WebflowPage
} from '#lib/server/webflow/pages.js';
import { topics } from '#lib/realtime/protocol.js';

const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const PageId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}$/));

const view = pageView;
const explain = (e: unknown): never => explainPages(e);
export type { PageView } from '#lib/server/webflow/pages.js';

async function requirePages(siteId: string) {
	const access = await requireSite(siteId);
	if (!access.policy.modules.pages) error(403, 'Your role does not include Pages & SEO.');
	return { ...access, client: await clientForSite(access.site) };
}

/**
 * As requirePages, for changes: the role must let the person change pages (Viewers see them only),
 * in the primary language, which a translator's role may not change.
 */
async function requirePageWriter(siteId: string) {
	const access = await requirePages(siteId);
	if (!access.policy.editPages) error(403, 'Your role can see pages but not change them.');
	await requireLocale(access);
	return access;
}

/** Whether the person may change pages in the primary language (see requirePageWriter). */
const mayChangePages = async (access: Awaited<ReturnType<typeof requirePages>>) =>
	access.policy.editPages && (await mayChangeLocale(access));

export const listPages = query(Id, async (siteId) => {
	const access = await requirePages(siteId);
	const { site, client } = access;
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
			return { available: false as const, pages: [], domain: null, canEdit: false };
		}
		explain(e);
	}
	return {
		available: true as const,
		// Branch copies are changed in Webflow and merged; their page is listed once, as itself.
		pages: all
			.filter((p) => !p.isBranch)
			.map(view)
			.sort((a, b) => a.path.localeCompare(b.path)),
		/** Whether the person's role covers the primary language (translators' may not). */
		canEdit: await mayChangePages(access),
		domain: site.domainsCache?.[0]?.url ?? (site.shortName ? `${site.shortName}.webflow.io` : null)
	};
});

export const getPage = query(
	v.object({ siteId: Id, pageId: PageId }),
	async ({ siteId, pageId }) => {
		const access = await requirePages(siteId);
		const { client, site } = access;
		const page = view(await fetchPage(client, site.webflowSiteId, pageId));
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
			canEdit: await mayChangePages(access),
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

const Changes = PageChanges;
type Field = PageField;
const applyChanges = applyPageChanges;

const Base = v.record(v.string(), v.unknown());

export const updatePage = command(
	v.object({ siteId: Id, pageId: PageId, changes: Changes, base: Base }),
	async ({ siteId, pageId, changes, base }) => {
		const { client, user, site } = await requirePageWriter(siteId);
		const result = await applyChanges(client, site.webflowSiteId, pageId, changes, base);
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
		const { client, user, site } = await requirePageWriter(siteId);
		const results: { pageId: string; ok: boolean; conflicts?: Field[]; error?: string }[] = [];
		for (const edit of edits) {
			try {
				const r = await applyChanges(
					client,
					site.webflowSiteId,
					edit.pageId,
					edit.changes,
					edit.base
				);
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
		const { client, user, site } = await requirePageWriter(siteId);
		await fetchPage(client, site.webflowSiteId, pageId);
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
			// Webflow writes this into a <script> tag on the page. Text that would end it early or
			// open an HTML comment there is refused rather than trusted to be escaped.
			if (/<\/script|<!--/i.test(JSON.stringify(parsed))) {
				error(400, 'Schema markup can\'t contain "</script" or "<!--".');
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
