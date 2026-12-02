// Translating static pages and components (Webflow Localization): a page's settings and text, and
// a component's text and default property values, in a secondary language. Read live from
// Webflow; saves check the values they started from against Webflow's current ones, like the
// page editor, so two translators can't silently overwrite each other.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import * as v from 'valibot';
import { requireSite, type SiteAccess } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { publish } from '#lib/server/realtime.js';
import { findLocale, requireLocale } from '#lib/server/locale-guard.js';
import { secondaryLocales } from '#lib/server/locales.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { WebflowApiError, type WebflowClient } from '#lib/server/webflow/client.js';
import {
	applyPageChanges,
	componentDomPath,
	componentPropertiesPath,
	explainPages,
	fetchPage,
	listComponents,
	PageChanges,
	pageDomPath,
	pageView,
	readComponentNodes,
	readComponentProperties,
	readPageNodes,
	writeNodes,
	type PageView,
	type WebflowComponent
} from '#lib/server/webflow/pages.js';
import { canWriteLocale, type Policy } from '#lib/permissions/policy.js';
import type { SiteLocale } from '#lib/locales.js';
import {
	contentStrings,
	nodeUpdates,
	propertyStrings,
	propertyUpdates,
	unsafeHtml,
	type ContentString
} from '#lib/static-content.js';
import { topics } from '#lib/realtime/protocol.js';

const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const NodeId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}$/));
const Tag = v.pipe(v.string(), v.regex(/^[A-Za-z0-9-]{1,35}$/));
const Key = v.pipe(v.string(), v.regex(/^[a-z]{1,2}:[A-Za-z0-9_:-]{1,200}$/));
const Strings = v.pipe(v.record(Key, v.pipe(v.string(), v.maxLength(20_000))));

async function requirePages(siteId: string) {
	const access = await requireSite(siteId);
	if (!access.policy.modules.pages) error(403, 'Your role does not include Pages & SEO.');
	return access;
}

/** A secondary language by tag, or a 404. */
async function secondary(site: SiteAccess['site'], tag: string) {
	const { locale, locales } = await findLocale(site, { tag });
	if (!locale || locale.primary) error(404, 'That language is not on this site.');
	return { locale, locales };
}

/** Whether a role may translate pages and components in a language (Viewers see them only). */
const mayTranslate = (policy: Policy, tag: string) =>
	policy.editPages && canWriteLocale(policy, tag);

/** As requirePages, for saving a translation: the role must change pages, in that language. */
async function requireTranslator(siteId: string, tag: string) {
	const access = await requirePages(siteId);
	if (!access.policy.editPages) error(403, 'Your role can see pages but not change them.');
	const locale = await requireLocale(access, { tag });
	if (!locale || locale.primary) error(404, 'That language is not on this site.');
	return { access, locale };
}

const describe = (policy: Policy, locale: SiteLocale) => ({
	tag: locale.tag,
	displayName: locale.displayName,
	subdirectory: locale.subdirectory,
	canEdit: mayTranslate(policy, locale.tag)
});

/** The settings a translation can change, from a page's view. */
const settingsOf = (p: PageView) => ({
	title: p.title,
	slug: p.slug,
	seoTitle: p.seoTitle,
	seoDescription: p.seoDescription,
	ogTitle: p.ogTitle,
	ogTitleCopied: p.ogTitleCopied,
	ogDescription: p.ogDescription,
	ogDescriptionCopied: p.ogDescriptionCopied
});

/** Pairs the original's strings with the translation's, by key. */
function pair(original: ContentString[], translated: ContentString[]) {
	const byKey = new Map(translated.map((s) => [s.key, s.value]));
	return original.map((s) => ({ ...s, original: s.value, value: byKey.get(s.key) ?? s.value }));
}

const componentNames = (
	client: WebflowClient,
	webflowSiteId: string
): Promise<Record<string, string>> =>
	listComponents(client, webflowSiteId)
		.then((list) => Object.fromEntries(list.map((c) => [c.id, c.name ?? 'Component'])))
		.catch(() => ({}));

function refuseUnsafe(strings: Record<string, string>) {
	for (const value of Object.values(strings)) {
		const why = unsafeHtml(value);
		if (why) error(400, why);
	}
}

/** Strings that changed in Webflow since `base` was read, among those being saved. */
function stringConflicts(
	current: Map<string, string>,
	changes: Record<string, string>,
	base: Record<string, string>,
	force: Set<string>
) {
	const conflicts: { key: string; theirs: string }[] = [];
	for (const [key, value] of Object.entries(changes)) {
		if (!current.has(key)) {
			error(409, 'Some of this text is no longer there in Webflow. Reload to see it as it is now.');
		}
		const now = current.get(key)!;
		if (!force.has(key) && key in base && base[key] !== now && value !== now) {
			conflicts.push({ key, theirs: now });
		}
	}
	return conflicts;
}

/** Pages and components to translate, for the Translations page. */
export const staticTargets = query(Id, async (siteId) => {
	const { site } = await requirePages(siteId);
	const client = await clientForSite(site);
	const [pages, components] = await Promise.all([
		(async () => {
			const all: PageView[] = [];
			for (let offset = 0; offset < 2000; offset += 100) {
				const page = await client.request<{ pages?: Parameters<typeof pageView>[0][] }>(
					'GET',
					`/sites/${encodeURIComponent(site.webflowSiteId)}/pages`,
					{ query: { limit: 100, offset } }
				);
				all.push(...(page.pages ?? []).map(pageView));
				if ((page.pages?.length ?? 0) < 100) break;
			}
			return all;
		})().catch((e) => {
			if (e instanceof WebflowApiError && e.isForbidden) return null;
			explainPages(e);
		}),
		listComponents(client, site.webflowSiteId).catch((e: unknown) => {
			if (e instanceof WebflowApiError && (e.isForbidden || e.status === 404)) return null;
			explainPages(e, 'component');
		})
	]);
	return {
		pages:
			pages
				?.filter((p) => !p.archived)
				.sort((a, b) => a.path.localeCompare(b.path))
				.map((p) => ({ id: p.id, title: p.title, path: p.path, kind: p.kind, draft: p.draft })) ??
			null,
		components:
			components
				?.filter((c) => !c.readonly)
				.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''))
				.map((c) => ({ id: c.id, name: c.name ?? 'Component', group: c.group ?? '' })) ?? null
	};
});

/** A page's settings and text in the primary language and in a secondary one. */
export const pageTranslation = query(
	v.object({ siteId: Id, pageId: NodeId, locale: Tag }),
	async ({ siteId, pageId, locale: tag }) => {
		const { policy, site } = await requirePages(siteId);
		const { locale, locales } = await secondary(site, tag);
		const client = await clientForSite(site);
		let primary, local, primaryNodes, localNodes;
		try {
			[primary, local, primaryNodes, localNodes] = await Promise.all([
				fetchPage(client, site.webflowSiteId, pageId),
				fetchPage(client, site.webflowSiteId, pageId, locale.id),
				readPageNodes(client, pageId),
				readPageNodes(client, pageId, locale.id)
			]);
		} catch (e) {
			explainPages(e);
		}
		const view = pageView(primary);
		const names = await componentNames(client, site.webflowSiteId);
		const canEdit = mayTranslate(policy, locale.tag);
		return {
			page: {
				id: view.id,
				title: view.title,
				path: view.path,
				kind: view.kind,
				slugLocked: view.slugLocked
			},
			settings: { original: settingsOf(view), translation: settingsOf(pageView(local)) },
			strings: pair(contentStrings(primaryNodes), contentStrings(localNodes)).map((s) => ({
				...s,
				component: s.componentId ? (names[s.componentId] ?? 'Component') : null
			})),
			language: describe(policy, locale),
			languages: secondaryLocales(locales).map((x) => describe(policy, x)),
			primaryLanguage: locales.find((x) => x.primary)?.displayName ?? 'Primary',
			domain:
				site.domainsCache?.[0]?.url ?? (site.shortName ? `${site.shortName}.webflow.io` : null),
			rights: {
				edit: canEdit,
				why: canEdit
					? null
					: policy.editPages
						? `Your role can't change content in ${locale.displayName}.`
						: 'Your role can see pages but not change them.'
			}
		};
	}
);

export const savePageTranslation = command(
	v.object({
		siteId: Id,
		pageId: NodeId,
		locale: Tag,
		settings: v.optional(PageChanges),
		settingsBase: v.optional(v.record(v.string(), v.unknown()), {}),
		strings: v.optional(Strings, {}),
		stringsBase: v.optional(v.record(v.string(), v.string()), {}),
		force: v.optional(v.array(v.string()), [])
	}),
	async (input) => {
		const { access, locale } = await requireTranslator(input.siteId, input.locale);
		refuseUnsafe(input.strings);
		const client = await clientForSite(access.site);
		const wf = access.site.webflowSiteId;
		await fetchPage(client, wf, input.pageId);
		const force = new Set(input.force);

		// Check the text first, so a conflict there leaves everything as it was.
		const changed = Object.keys(input.strings).length;
		let nodes;
		if (changed) {
			try {
				nodes = await readPageNodes(client, input.pageId, locale.id);
			} catch (e) {
				explainPages(e);
			}
			const current = new Map(contentStrings(nodes).map((s) => [s.key, s.value]));
			const conflicts = stringConflicts(current, input.strings, input.stringsBase, force);
			if (conflicts.length) return { ok: false as const, strings: conflicts, settings: [] };
		}
		let title: string | null = null;
		if (input.settings && Object.keys(input.settings).length) {
			const base = Object.fromEntries(
				Object.entries(input.settingsBase).filter(([k]) => !force.has(k))
			);
			const result = await applyPageChanges(
				client,
				wf,
				input.pageId,
				input.settings,
				base,
				locale.id
			);
			if (!result.ok) {
				return {
					ok: false as const,
					strings: [],
					settings: result.conflicts.map((field) => ({
						field,
						theirs: result.current[field]
					}))
				};
			}
			title = result.page.title;
		}
		if (changed && nodes) {
			try {
				await writeNodes(
					client,
					pageDomPath(input.pageId),
					locale.id,
					nodeUpdates(nodes, input.strings)
				);
			} catch (e) {
				explainPages(e);
			}
		}
		await audit(getRequestEvent().locals.db, {
			actorUserId: access.user.id,
			action: 'page.translation.update',
			siteId: input.siteId,
			target: input.pageId,
			data: {
				...(title ? { page: title } : {}),
				language: locale.tag,
				texts: changed,
				fields: Object.keys(input.settings ?? {})
			}
		});
		await publish(`site:${input.siteId}`, [topics.pages(input.siteId)], access.user.id);
		void pageTranslation({
			siteId: input.siteId,
			pageId: input.pageId,
			locale: input.locale
		}).refresh();
		return { ok: true as const };
	}
);

/** A component's text and default values in the primary language and in a secondary one. */
export const componentTranslation = query(
	v.object({ siteId: Id, componentId: NodeId, locale: Tag }),
	async ({ siteId, componentId, locale: tag }) => {
		const { policy, site } = await requirePages(siteId);
		const { locale, locales } = await secondary(site, tag);
		const client = await clientForSite(site);
		const wf = site.webflowSiteId;
		let nodes, localNodes, props, localProps, list;
		try {
			[nodes, localNodes, props, localProps, list] = await Promise.all([
				readComponentNodes(client, wf, componentId),
				readComponentNodes(client, wf, componentId, locale.id),
				readComponentProperties(client, wf, componentId),
				readComponentProperties(client, wf, componentId, locale.id),
				listComponents(client, wf).catch(() => [] as WebflowComponent[])
			]);
		} catch (e) {
			explainPages(e, 'component');
		}
		const names = Object.fromEntries(list.map((c) => [c.id, c.name ?? 'Component']));
		const canEdit = mayTranslate(policy, locale.tag);
		return {
			component: { id: componentId, name: names[componentId] ?? 'Component' },
			strings: [
				...pair(propertyStrings(props), propertyStrings(localProps)),
				...pair(contentStrings(nodes), contentStrings(localNodes))
			].map((s) => ({
				...s,
				component: s.componentId ? (names[s.componentId] ?? 'Component') : null
			})),
			language: describe(policy, locale),
			languages: secondaryLocales(locales).map((x) => describe(policy, x)),
			primaryLanguage: locales.find((x) => x.primary)?.displayName ?? 'Primary',
			rights: {
				edit: canEdit,
				why: canEdit
					? null
					: policy.editPages
						? `Your role can't change content in ${locale.displayName}.`
						: 'Your role can see pages but not change them.'
			}
		};
	}
);

export const saveComponentTranslation = command(
	v.object({
		siteId: Id,
		componentId: NodeId,
		locale: Tag,
		strings: Strings,
		stringsBase: v.optional(v.record(v.string(), v.string()), {}),
		force: v.optional(v.array(v.string()), [])
	}),
	async (input) => {
		const { access, locale } = await requireTranslator(input.siteId, input.locale);
		refuseUnsafe(input.strings);
		const client = await clientForSite(access.site);
		const wf = access.site.webflowSiteId;
		let nodes, props;
		try {
			[nodes, props] = await Promise.all([
				readComponentNodes(client, wf, input.componentId, locale.id),
				readComponentProperties(client, wf, input.componentId, locale.id)
			]);
		} catch (e) {
			explainPages(e, 'component');
		}
		const current = new Map(
			[...propertyStrings(props), ...contentStrings(nodes)].map((s) => [s.key, s.value])
		);
		const conflicts = stringConflicts(
			current,
			input.strings,
			input.stringsBase,
			new Set(input.force)
		);
		if (conflicts.length) return { ok: false as const, strings: conflicts };
		const properties = propertyUpdates(input.strings);
		const updates = nodeUpdates(nodes, input.strings);
		try {
			if (properties.length) {
				await client.request('POST', componentPropertiesPath(wf, input.componentId), {
					query: { localeId: locale.id },
					body: { properties }
				});
			}
			if (updates.length) {
				await writeNodes(client, componentDomPath(wf, input.componentId), locale.id, updates);
			}
		} catch (e) {
			explainPages(e, 'component');
		}
		await audit(getRequestEvent().locals.db, {
			actorUserId: access.user.id,
			action: 'component.translation.update',
			siteId: input.siteId,
			target: input.componentId,
			data: { language: locale.tag, texts: Object.keys(input.strings).length }
		});
		await publish(`site:${input.siteId}`, [topics.pages(input.siteId)], access.user.id);
		void componentTranslation({
			siteId: input.siteId,
			componentId: input.componentId,
			locale: input.locale
		}).refresh();
		return { ok: true as const };
	}
);
