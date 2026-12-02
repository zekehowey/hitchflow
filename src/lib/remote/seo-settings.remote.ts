// SEO settings on Enterprise sites: 301 redirects, robots.txt, llms.txt, well-known files and
// which pages and CMS items are in the sitemap. Text files are saved against what the person
// started from, so a change someone made in the meantime (here or in Webflow) is shown to them
// instead of being overwritten.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, asc, eq } from 'drizzle-orm';
import * as v from 'valibot';
import { schema } from '#lib/server/db/index.js';
import { requireSite } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { publish } from '#lib/server/realtime.js';
import { topics } from '#lib/realtime/protocol.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { WebflowApiError } from '#lib/server/webflow/client.js';
import { webflowSaid } from '#lib/server/cms/guard.js';
import { siteLocales } from '#lib/server/locales.js';
import {
	createRedirect,
	deleteRedirect,
	deleteWellKnown,
	itemSitemap,
	listRedirects,
	pageSitemap,
	putWellKnown,
	readLlms,
	readRobotsRules,
	readRobotsText,
	setItemSitemap,
	setPageSitemap,
	siteEnterprise,
	updateRedirect,
	writeLlms,
	writeRobotsRules,
	writeRobotsText
} from '#lib/server/enterprise/webflow.js';
import {
	MAX_LLMS_BYTES,
	MAX_ROBOTS_BYTES,
	MAX_URL,
	formatRobots,
	fromProblem,
	parseRedirectList,
	parseRobots,
	tidyPath,
	toProblem,
	wellKnownDataProblem,
	wellKnownNameProblem,
	type Redirect
} from '#lib/enterprise.js';
import type { Access } from '#lib/permissions/policy.js';

const db = () => getRequestEvent().locals.db;
const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const WebflowId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}$/));
const Url = v.pipe(v.string(), v.trim(), v.maxLength(MAX_URL));
const MAX_IMPORT = 200;

type Right = 'redirects' | 'indexing';
const WHAT: Record<Right, string> = {
	redirects: 'redirects',
	indexing: 'robots.txt, llms.txt, well-known files and the sitemap'
};

/** The site, its client and its Enterprise parts, for someone whose role allows `need`. */
async function requireSeo(siteId: string, right: Right, need: Exclude<Access, 'none'>) {
	const access = await requireSite(siteId);
	const has = access.policy.enterprise[right];
	if (has === 'none' || (need === 'edit' && has !== 'edit')) {
		error(
			403,
			need === 'edit'
				? `Your role on this site can't change ${WHAT[right]}.`
				: `Your role on this site doesn't include ${WHAT[right]}.`
		);
	}
	const client = await clientForSite(access.site);
	const features = await siteEnterprise(db(), access.site, async () => client).catch(
		() => access.site.enterpriseCache
	);
	if (!features?.enterprise) {
		error(404, "This site isn't on a Webflow Enterprise plan, so these settings aren't available.");
	}
	return { ...access, client, features, wf: access.site.webflowSiteId };
}

/** A Webflow failure as an error for the screen. */
function explain(e: unknown, what: string, scope: string): never {
	if (e instanceof WebflowApiError) {
		if (e.isAuthError) error(400, "Webflow rejected this site's token. Reconnect the site.");
		if (e.status === 403 && /scope/i.test(`${e.code} ${e.message}`)) {
			error(403, `This site's Webflow token can't ${what}. Reconnect it with ${scope}.`);
		}
		if (e.status === 429) error(429, 'Webflow is busy for this site. Try again in a moment.');
		error(e.status >= 500 ? 502 : 400, webflowSaid(e));
	}
	throw e;
}

const changed = (siteId: string, by: string) => publish(`site:${siteId}`, [topics.seo(siteId)], by);

/** The address people see the site at: its first custom domain, else the webflow.io one. */
function siteAddress(s: { shortName: string | null; domainsCache: { url: string }[] | null }) {
	const domain = s.domainsCache?.[0]?.url;
	if (domain) return `https://${domain.replace(/^https?:\/\//, '').replace(/\/$/, '')}`;
	return s.shortName ? `https://${s.shortName}.webflow.io` : null;
}

// ------------------------------------------------------------------ overview

/** What the SEO settings page can show this person, and with which rights. */
export const seoOverview = query(Id, async (siteId) => {
	const access = await requireSite(siteId);
	const rights = access.policy.enterprise;
	if (rights.redirects === 'none' && rights.indexing === 'none') {
		error(403, "Your role on this site doesn't include its SEO settings.");
	}
	const features = await siteEnterprise(db(), access.site, () => clientForSite(access.site)).catch(
		() => access.site.enterpriseCache
	);
	const locales =
		features?.sitemap && rights.indexing !== 'none'
			? await siteLocales(db(), access.site, () => clientForSite(access.site)).catch(
					() => access.site.localesCache ?? []
				)
			: [];
	const collections =
		features?.sitemap && rights.indexing !== 'none'
			? await db()
					.select({
						id: schema.wfCollections.id,
						name: schema.wfCollections.displayName,
						slug: schema.wfCollections.slug
					})
					.from(schema.wfCollections)
					.where(eq(schema.wfCollections.siteId, siteId))
					.orderBy(asc(schema.wfCollections.displayName))
			: [];
	return {
		enterprise: !!features?.enterprise,
		robotsText: !!features?.robotsText,
		llms: !!features?.llms,
		sitemap: !!features?.sitemap,
		rights: { redirects: rights.redirects, indexing: rights.indexing },
		canPublish: access.policy.publishSite,
		address: siteAddress(access.site),
		locales: locales
			.filter((l) => l.enabled)
			.map((l) => ({
				id: l.id,
				cmsLocaleId: l.cmsLocaleId,
				tag: l.tag,
				name: l.displayName,
				primary: l.primary
			})),
		collections
	};
});

// ------------------------------------------------------------------ redirects

export const redirects = query(Id, async (siteId) => {
	const { client, wf } = await requireSeo(siteId, 'redirects', 'view');
	try {
		const list = await listRedirects(client, wf);
		return { redirects: list.sort((a, b) => a.fromUrl.localeCompare(b.fromUrl)), at: Date.now() };
	} catch (e) {
		explain(e, 'read redirects', 'sites:read');
	}
});

const RedirectInput = v.object({ fromUrl: Url, toUrl: Url });

/** Why a redirect can't be added next to the others, or null. */
function redirectProblem(r: { fromUrl: string; toUrl: string }, others: Redirect[]): string | null {
	const problem = fromProblem(r.fromUrl) ?? toProblem(r.toUrl);
	if (problem) return problem;
	if (tidyPath(r.fromUrl) === tidyPath(r.toUrl)) return 'A redirect can’t point to itself.';
	const same = others.find((o) => tidyPath(o.fromUrl) === tidyPath(r.fromUrl));
	if (same) return `${same.fromUrl} already redirects to ${same.toUrl}.`;
	const back = others.find(
		(o) => tidyPath(o.fromUrl) === tidyPath(r.toUrl) && tidyPath(o.toUrl) === tidyPath(r.fromUrl)
	);
	if (back)
		return `${back.fromUrl} redirects back to ${back.toUrl}, so visitors would go round in circles.`;
	return null;
}

export const addRedirect = command(
	v.object({ siteId: Id, ...RedirectInput.entries }),
	async ({ siteId, fromUrl, toUrl }) => {
		const { client, wf, user } = await requireSeo(siteId, 'redirects', 'edit');
		const r = { fromUrl: tidyPath(fromUrl), toUrl: toUrl.trim() };
		try {
			const problem = redirectProblem(r, await listRedirects(client, wf));
			if (problem) error(400, problem);
			const created = await createRedirect(client, wf, r);
			await audit(db(), {
				actorUserId: user.id,
				action: 'redirect.create',
				siteId,
				target: created.id,
				data: r
			});
			await changed(siteId, user.id);
			void redirects(siteId).refresh();
			return created;
		} catch (e) {
			if (e instanceof WebflowApiError) explain(e, 'change redirects', 'sites:write');
			throw e;
		}
	}
);

/**
 * Changes a redirect from what the person saw (`base`). If someone changed or removed it in the
 * meantime, their version comes back instead, unless `force`.
 */
export const editRedirect = command(
	v.object({
		siteId: Id,
		id: WebflowId,
		...RedirectInput.entries,
		base: RedirectInput,
		force: v.optional(v.boolean(), false)
	}),
	async ({ siteId, id, fromUrl, toUrl, base, force }) => {
		const { client, wf, user } = await requireSeo(siteId, 'redirects', 'edit');
		const next = { fromUrl: tidyPath(fromUrl), toUrl: toUrl.trim() };
		try {
			const list = await listRedirects(client, wf);
			const current = list.find((r) => r.id === id);
			if (!current) return { gone: true as const };
			if (!force && (current.fromUrl !== base.fromUrl || current.toUrl !== base.toUrl)) {
				return { conflict: current };
			}
			const problem = redirectProblem(
				next,
				list.filter((r) => r.id !== id)
			);
			if (problem) error(400, problem);
			const saved = await updateRedirect(client, wf, id, next);
			await audit(db(), {
				actorUserId: user.id,
				action: 'redirect.update',
				siteId,
				target: id,
				data: { before: { fromUrl: current.fromUrl, toUrl: current.toUrl }, after: next }
			});
			await changed(siteId, user.id);
			void redirects(siteId).refresh();
			return { saved };
		} catch (e) {
			if (e instanceof WebflowApiError) explain(e, 'change redirects', 'sites:write');
			throw e;
		}
	}
);

export const removeRedirects = command(
	v.object({
		siteId: Id,
		redirects: v.pipe(
			v.array(v.object({ id: WebflowId, ...RedirectInput.entries })),
			v.minLength(1),
			v.maxLength(500)
		)
	}),
	async ({ siteId, redirects: chosen }) => {
		const { client, wf, user } = await requireSeo(siteId, 'redirects', 'edit');
		let removed = 0;
		const changedMeanwhile: string[] = [];
		try {
			const list = await listRedirects(client, wf);
			for (const r of chosen) {
				const current = list.find((x) => x.id === r.id);
				if (!current) continue;
				// Changed since the person chose it: leave it for them to look at again.
				if (current.fromUrl !== r.fromUrl || current.toUrl !== r.toUrl) {
					changedMeanwhile.push(current.fromUrl);
					continue;
				}
				await deleteRedirect(client, wf, r.id);
				removed++;
			}
		} catch (e) {
			if (!removed && e instanceof WebflowApiError) explain(e, 'change redirects', 'sites:write');
			if (!removed) throw e;
		} finally {
			if (removed) {
				await audit(db(), {
					actorUserId: user.id,
					action: 'redirect.delete',
					siteId,
					data: { count: removed, from: chosen.slice(0, 20).map((r) => r.fromUrl) }
				});
				await changed(siteId, user.id);
				void redirects(siteId).refresh();
			}
		}
		return { removed, changedMeanwhile };
	}
);

/** Adds redirects from a list (one "old new" per line, or a two-column CSV). */
export const importRedirects = command(
	v.object({ siteId: Id, text: v.pipe(v.string(), v.maxLength(200_000)) }),
	async ({ siteId, text }) => {
		const { client, wf, user } = await requireSeo(siteId, 'redirects', 'edit');
		const parsed = parseRedirectList(text);
		if (!parsed.redirects.length && !parsed.problems.length) error(400, 'The list is empty.');
		if (parsed.redirects.length > MAX_IMPORT) {
			error(400, `Add at most ${MAX_IMPORT} redirects at a time.`);
		}
		let list: Redirect[];
		try {
			list = await listRedirects(client, wf);
		} catch (e) {
			explain(e, 'read redirects', 'sites:read');
		}
		const skipped: { fromUrl: string; problem: string }[] = [];
		let added = 0;
		let failed: string | null = null;
		for (const r of parsed.redirects) {
			const problem = redirectProblem(r, list);
			if (problem) {
				skipped.push({ fromUrl: r.fromUrl, problem });
				continue;
			}
			try {
				// Background: a long list waits for the token's rate limit instead of failing.
				list.push(await createRedirect(client, wf, r, 'background'));
				added++;
			} catch (e) {
				failed = e instanceof WebflowApiError ? webflowSaid(e) : 'Webflow didn’t answer.';
				break;
			}
		}
		if (added) {
			await audit(db(), {
				actorUserId: user.id,
				action: 'redirect.import',
				siteId,
				data: { count: added }
			});
			await changed(siteId, user.id);
			void redirects(siteId).refresh();
		}
		return {
			added,
			skipped,
			problems: parsed.problems,
			failed,
			notTried: failed ? parsed.redirects.length - added - skipped.length : 0
		};
	}
);

// ------------------------------------------------------------------ robots.txt and llms.txt

export const robotsTxt = query(Id, async (siteId) => {
	const { client, wf, features } = await requireSeo(siteId, 'indexing', 'view');
	try {
		if (features.robotsText) {
			return { text: await readRobotsText(client, wf), mode: 'text' as const, at: Date.now() };
		}
		return {
			text: formatRobots(await readRobotsRules(client, wf)),
			mode: 'rules' as const,
			at: Date.now()
		};
	} catch (e) {
		explain(e, 'read robots.txt', 'site_config:read');
	}
});

const Text = (max: number) =>
	v.pipe(
		v.string(),
		v.check((t) => new TextEncoder().encode(t).length <= max, 'This file is too long.')
	);

/** Line endings as Webflow keeps them don't count as a change. */
const same = (a: string, b: string) =>
	a.replace(/\r\n/g, '\n').trimEnd() === b.replace(/\r\n/g, '\n').trimEnd();

export const saveRobotsTxt = command(
	v.object({
		siteId: Id,
		text: Text(MAX_ROBOTS_BYTES),
		base: Text(MAX_ROBOTS_BYTES),
		force: v.optional(v.boolean(), false)
	}),
	async ({ siteId, text, base, force }) => {
		const { client, wf, features, user } = await requireSeo(siteId, 'indexing', 'edit');
		try {
			const current = features.robotsText
				? await readRobotsText(client, wf)
				: formatRobots(await readRobotsRules(client, wf));
			if (!force && !same(current, base)) return { conflict: current };
			let saved: string;
			let dropped: string[] = [];
			if (features.robotsText) saved = await writeRobotsText(client, wf, text);
			else {
				const parsed = parseRobots(text);
				dropped = parsed.dropped;
				await writeRobotsRules(client, wf, { rules: parsed.rules, sitemap: parsed.sitemap });
				saved = formatRobots(parsed);
			}
			await audit(db(), {
				actorUserId: user.id,
				action: 'robots.update',
				siteId,
				data: { bytes: text.length }
			});
			await changed(siteId, user.id);
			void robotsTxt(siteId).refresh();
			return { saved, dropped };
		} catch (e) {
			explain(e, 'change robots.txt', 'site_config:write');
		}
	}
);

export const llmsTxt = query(Id, async (siteId) => {
	const { client, wf, features } = await requireSeo(siteId, 'indexing', 'view');
	if (!features.llms) error(404, 'This site doesn’t have llms.txt in Webflow yet.');
	try {
		return { text: await readLlms(client, wf), at: Date.now() };
	} catch (e) {
		explain(e, 'read llms.txt', 'site_config:read');
	}
});

export const saveLlmsTxt = command(
	v.object({
		siteId: Id,
		text: Text(MAX_LLMS_BYTES),
		base: Text(MAX_LLMS_BYTES),
		force: v.optional(v.boolean(), false)
	}),
	async ({ siteId, text, base, force }) => {
		const { client, wf, features, user } = await requireSeo(siteId, 'indexing', 'edit');
		if (!features.llms) error(404, 'This site doesn’t have llms.txt in Webflow yet.');
		try {
			const current = await readLlms(client, wf);
			if (!force && !same(current, base)) return { conflict: current };
			const saved = await writeLlms(client, wf, text.trim() ? text : '');
			await audit(db(), {
				actorUserId: user.id,
				action: 'llms.update',
				siteId,
				data: { bytes: text.length }
			});
			await changed(siteId, user.id);
			void llmsTxt(siteId).refresh();
			return { saved };
		} catch (e) {
			explain(e, 'change llms.txt', 'site_config:write');
		}
	}
);

interface WebflowPageRow {
	id: string;
	title?: string;
	slug?: string;
	publishedPath?: string;
	collectionId?: string | null;
	draft?: boolean;
	archived?: boolean;
	seo?: { title?: string | null; description?: string | null };
}

/** A first llms.txt from the site's pages: its name, then each page with its description. */
export const draftLlmsTxt = query(Id, async (siteId) => {
	const { client, wf, site } = await requireSeo(siteId, 'indexing', 'edit');
	let pages: WebflowPageRow[] = [];
	try {
		for (let offset = 0; offset < 1000; offset += 100) {
			const res = await client.request<{
				pages?: WebflowPageRow[];
				pagination?: { total: number };
			}>('GET', `/sites/${encodeURIComponent(wf)}/pages`, { query: { limit: 100, offset } });
			pages.push(...(res.pages ?? []));
			if ((res.pages ?? []).length < 100 || pages.length >= (res.pagination?.total ?? 0)) break;
		}
	} catch (e) {
		explain(e, 'read the site’s pages', 'pages:read');
	}
	pages = pages.filter(
		(p) =>
			!p.draft &&
			!p.archived &&
			!p.collectionId &&
			!['401', '404', 'search'].includes(p.slug ?? '') &&
			p.publishedPath
	);
	const address = siteAddress(site) ?? '';
	const home = pages.find((p) => p.publishedPath === '/');
	const line = (p: WebflowPageRow) => {
		const desc = p.seo?.description?.replace(/\s+/g, ' ').trim();
		return `- [${p.title ?? p.slug}](${address}${p.publishedPath})${desc ? `: ${desc}` : ''}`;
	};
	const rest = pages
		.filter((p) => p !== home)
		.sort((a, b) => (a.publishedPath ?? '').localeCompare(b.publishedPath ?? ''));
	const summary = home?.seo?.description?.replace(/\s+/g, ' ').trim();
	return [
		`# ${site.name}`,
		'',
		...(summary ? [`> ${summary}`, ''] : []),
		'## Pages',
		'',
		...(home ? [line(home)] : []),
		...rest.map(line),
		''
	].join('\n');
});

// ------------------------------------------------------------------ well-known files

export const wellKnownFiles = query(Id, async (siteId) => {
	await requireSeo(siteId, 'indexing', 'view');
	const rows = await db()
		.select({
			name: schema.wellKnownFiles.name,
			contentType: schema.wellKnownFiles.contentType,
			data: schema.wellKnownFiles.data,
			updatedAt: schema.wellKnownFiles.updatedAt,
			by: schema.users.name
		})
		.from(schema.wellKnownFiles)
		.leftJoin(schema.users, eq(schema.users.id, schema.wellKnownFiles.updatedBy))
		.where(eq(schema.wellKnownFiles.siteId, siteId))
		.orderBy(asc(schema.wellKnownFiles.name));
	return rows.map((r) => ({ ...r, updatedAt: r.updatedAt.getTime() }));
});

const FileName = v.pipe(
	v.string(),
	v.trim(),
	v.check((n) => !wellKnownNameProblem(n), 'That isn’t a file name Webflow allows.')
);

/**
 * Sets a well-known file. `base` is when the person opened a file Hitchflow knows (null for a new
 * one); if someone saved it since, theirs comes back instead, unless `force`.
 */
export const saveWellKnownFile = command(
	v.object({
		siteId: Id,
		name: FileName,
		contentType: v.picklist(['application/json', 'text/plain']),
		data: v.pipe(v.string(), v.maxLength(110_000)),
		base: v.nullable(v.number()),
		force: v.optional(v.boolean(), false)
	}),
	async ({ siteId, name, contentType, data, base, force }) => {
		const { client, wf, user } = await requireSeo(siteId, 'indexing', 'edit');
		const problem = wellKnownDataProblem(data, contentType);
		if (problem) error(400, problem);
		const where = and(
			eq(schema.wellKnownFiles.siteId, siteId),
			eq(schema.wellKnownFiles.name, name)
		);
		const existing = await db().select().from(schema.wellKnownFiles).where(where).get();
		if (!force && existing && existing.updatedAt.getTime() !== base) {
			return {
				conflict: {
					data: existing.data,
					contentType: existing.contentType,
					updatedAt: existing.updatedAt.getTime()
				}
			};
		}
		try {
			await putWellKnown(client, wf, { name, data, contentType });
		} catch (e) {
			explain(e, 'change well-known files', 'site_config:write');
		}
		const updatedAt = new Date();
		await db()
			.insert(schema.wellKnownFiles)
			.values({ siteId, name, contentType, data, updatedBy: user.id, updatedAt })
			.onConflictDoUpdate({
				target: [schema.wellKnownFiles.siteId, schema.wellKnownFiles.name],
				set: { contentType, data, updatedBy: user.id, updatedAt }
			});
		await audit(db(), {
			actorUserId: user.id,
			action: 'well_known.set',
			siteId,
			target: name,
			data: { bytes: data.length, contentType }
		});
		await changed(siteId, user.id);
		void wellKnownFiles(siteId).refresh();
		return { saved: updatedAt.getTime() };
	}
);

/** Removes a well-known file, one set here or (by name) one set elsewhere. */
export const removeWellKnownFile = command(
	v.object({ siteId: Id, name: FileName }),
	async ({ siteId, name }) => {
		const { client, wf, user } = await requireSeo(siteId, 'indexing', 'edit');
		try {
			await deleteWellKnown(client, wf, [name]);
		} catch (e) {
			explain(e, 'change well-known files', 'site_config:write');
		}
		await db()
			.delete(schema.wellKnownFiles)
			.where(and(eq(schema.wellKnownFiles.siteId, siteId), eq(schema.wellKnownFiles.name, name)));
		await audit(db(), {
			actorUserId: user.id,
			action: 'well_known.delete',
			siteId,
			target: name
		});
		await changed(siteId, user.id);
		void wellKnownFiles(siteId).refresh();
	}
);

// ------------------------------------------------------------------ sitemap

const SitemapTarget = v.object({
	siteId: Id,
	/** Static pages, or one collection's items. */
	collectionId: v.nullable(WebflowId),
	/** A language other than the primary: the site locale id for pages, the CMS one for items. */
	localeId: v.nullable(WebflowId)
});

async function requireSitemap(siteId: string, need: 'view' | 'edit') {
	const access = await requireSeo(siteId, 'indexing', need);
	if (!access.features.sitemap) {
		error(404, 'This site isn’t in Webflow’s sitemap settings beta.');
	}
	return access;
}

function sitemapExplain(e: unknown, collectionId: string | null, write: boolean): never {
	const scope = collectionId
		? write
			? 'cms:write'
			: 'cms:read'
		: write
			? 'pages:write'
			: 'pages:read';
	explain(e, write ? 'change the sitemap' : 'read the sitemap', scope);
}

export const sitemapEntries = query(SitemapTarget, async ({ siteId, collectionId, localeId }) => {
	const { client, wf } = await requireSitemap(siteId, 'view');
	if (collectionId) await ownCollection(siteId, collectionId);
	try {
		const entries = collectionId
			? await itemSitemap(client, collectionId, localeId)
			: await pageSitemap(client, wf, localeId);
		return { entries, at: Date.now() };
	} catch (e) {
		sitemapExplain(e, collectionId, false);
	}
});

async function ownCollection(siteId: string, collectionId: string) {
	const row = await db()
		.select({ id: schema.wfCollections.id })
		.from(schema.wfCollections)
		.where(and(eq(schema.wfCollections.siteId, siteId), eq(schema.wfCollections.id, collectionId)))
		.get();
	if (!row) error(404, 'Collection not found on this site.');
}

export const setSitemapEntries = command(
	v.object({
		...SitemapTarget.entries,
		entries: v.pipe(
			v.array(v.object({ id: WebflowId, included: v.boolean() })),
			v.minLength(1),
			v.maxLength(2000)
		)
	}),
	async ({ siteId, collectionId, localeId, entries }) => {
		const { client, wf, user } = await requireSitemap(siteId, 'edit');
		if (collectionId) await ownCollection(siteId, collectionId);
		try {
			if (collectionId) await setItemSitemap(client, collectionId, localeId, entries);
			else await setPageSitemap(client, wf, localeId, entries);
		} catch (e) {
			sitemapExplain(e, collectionId, true);
		}
		await audit(db(), {
			actorUserId: user.id,
			action: 'sitemap.update',
			siteId,
			target: collectionId ?? 'pages',
			data: {
				included: entries.filter((x) => x.included).length,
				excluded: entries.filter((x) => !x.included).length,
				localeId
			}
		});
		await changed(siteId, user.id);
		void sitemapEntries({ siteId, collectionId, localeId }).refresh();
	}
);
