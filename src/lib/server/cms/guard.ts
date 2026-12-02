// What CMS reads and writes check first: the collection, the person's rule for it, their fields
// and items. Used by the CMS remote functions and by import and export.
import { getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import {
	canCms,
	collectionRule,
	fieldMode,
	richTextViolations,
	type CmsAction,
	type CollectionRule,
	type FieldMode,
	type Policy
} from '#lib/permissions/policy.js';
import { itemScopeSql } from '#lib/server/permissions.js';
import { schema } from '#lib/server/db/index.js';
import { requireSite } from '#lib/server/guard.js';
import { requireLocale, type LocaleRef } from '#lib/server/locale-guard.js';
import { publish } from '#lib/server/realtime.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { WebflowApiError } from '#lib/server/webflow/client.js';
import { topics } from '#lib/realtime/protocol.js';
import type { CmsField, ItemStatus } from '#lib/cms/types.js';

const db = () => getRequestEvent().locals.db;
const t = schema.wfItems;

export const STATUSES = ['published', 'changes', 'draft', 'queued', 'archived'] as const;

// Mirrors itemStatus() in #lib/cms/types.
const savedSincePublish = sql`julianday(${t.lastUpdated}) > julianday(${t.lastPublished}) + 1.0 / 86400`;
export const statusWhere: Record<ItemStatus, SQL> = {
	archived: eq(t.isArchived, true),
	published: and(
		eq(t.isArchived, false),
		isNotNull(t.lastPublished),
		eq(t.isDraft, false),
		sql`not (${savedSincePublish})`
	)!,
	changes: and(eq(t.isArchived, false), isNotNull(t.lastPublished), eq(t.isDraft, true))!,
	draft: and(eq(t.isArchived, false), isNull(t.lastPublished), eq(t.isDraft, true))!,
	queued: and(
		eq(t.isArchived, false),
		eq(t.isDraft, false),
		or(isNull(t.lastPublished), savedSincePublish)
	)!
};

/** A collection the person may see, with their rule for it and the fields they may see. */
export async function visibleCollection(policy: Policy, siteId: string, collectionId: string) {
	const collection = await loadCollection(siteId, collectionId);
	const decision = canCms(policy, 'view', collectionId, collection.displayName);
	if (!decision.ok) error(404, 'Collection not found.');
	const rule = collectionRule(policy, collectionId);
	const modes: Record<string, FieldMode> = {};
	for (const f of collection.fields) modes[f.slug] = fieldMode(rule, f.slug);
	const fields = collection.fields.filter((f) => modes[f.slug] !== 'hidden');
	return { collection, rule, fields, modes };
}

/** Field data without the fields this person may not see. */
export function stripHidden(data: Record<string, unknown>, modes: Record<string, FieldMode>) {
	return Object.fromEntries(Object.entries(data).filter(([slug]) => modes[slug] !== 'hidden'));
}

export async function loadCollection(siteId: string, collectionId: string) {
	const collection = await db()
		.select()
		.from(schema.wfCollections)
		.where(and(eq(schema.wfCollections.id, collectionId), eq(schema.wfCollections.siteId, siteId)))
		.get();
	if (!collection) error(404, 'Collection not found.');
	return collection;
}

/** Turns a Webflow error into a message for the person who clicked. */
export function explain(e: unknown): never {
	if (e instanceof WebflowApiError) {
		if (e.isAuthError) error(400, "Webflow rejected this site's token. Reconnect the site.");
		if (e.isForbidden) {
			error(403, "This site's Webflow token can't write to the CMS. Reconnect it with cms:write.");
		}
		if (e.status === 429) error(429, 'Webflow is busy for this site. Try again in a moment.');
		error(e.status >= 500 ? 502 : 400, webflowSaid(e));
	}
	throw e;
}

/** What Webflow said about a rejected request, with its per-field details. */
export function webflowSaid(e: WebflowApiError): string {
	const details = (e.details ?? [])
		.map((d) =>
			d && typeof d === 'object'
				? [(d as { param?: string }).param, (d as { description?: string }).description]
						.filter(Boolean)
						.join(': ')
				: String(d)
		)
		.filter(Boolean);
	return `Webflow said: ${[e.message, ...details].join(' — ')}`;
}

/**
 * Loads what a write needs, after checking the person's role allows `need` on the collection and
 * in the language: the primary, or the secondary locale `cmsLocaleId` names.
 */
export async function writer(
	siteId: string,
	collectionId: string,
	need: CmsAction,
	localeRef: LocaleRef = {}
) {
	const access = await requireSite(siteId);
	const { collection, rule, modes } = await visibleCollection(access.policy, siteId, collectionId);
	const decision = canCms(access.policy, need, collectionId, collection.displayName);
	if (!decision.ok) error(403, decision.reason);
	const locale = await requireLocale(access, localeRef);
	// The secondary locale being written, if any: '' writes the primary.
	const cmsLocaleId = locale && !locale.primary ? locale.cmsLocaleId : '';
	return {
		...access,
		collection,
		rule,
		modes,
		locale,
		cmsLocaleId,
		client: await clientForSite(access.site)
	};
}

/** Refuses items outside the person's item scope (e.g. someone else's, for "own items" roles). */
export async function requireInScope(
	rule: CollectionRule,
	userId: string,
	collectionId: string,
	ids: string[]
) {
	const scope = itemScopeSql(rule, userId);
	if (!scope) return;
	const rows = await db()
		.select({ id: t.id })
		.from(t)
		.where(and(eq(t.collectionId, collectionId), eq(t.localeId, ''), inArray(t.id, ids), scope));
	if (rows.length !== new Set(ids).size) {
		error(
			403,
			'Your role can only change some items in this collection, and this is not one of them.'
		);
	}
}

/** Only fields the collection lets people edit and this person's role makes editable. */
export function checkFields(
	fields: CmsField[],
	modes: Record<string, FieldMode>,
	data: Record<string, unknown>
) {
	const editable = new Set(
		fields.filter((f) => f.isEditable && modes[f.slug] === 'edit').map((f) => f.slug)
	);
	const refused = Object.keys(data).filter((slug) => !editable.has(slug));
	if (refused.length) {
		const names = refused.map((slug) => fields.find((f) => f.slug === slug)?.displayName ?? slug);
		error(403, `Your role can't change ${names.join(', ')}.`);
	}
}

/** Refuses rich text that adds formatting the role does not allow (what was there may stay). */
export function checkRichText(
	fields: CmsField[],
	rule: CollectionRule,
	data: Record<string, unknown>,
	base: Record<string, unknown>
) {
	for (const field of fields.filter((f) => f.type === 'RichText' && f.slug in data)) {
		const html = (v: unknown) => (typeof v === 'string' ? v : '');
		const now = richTextViolations(html(data[field.slug]), rule.richText);
		const before = richTextViolations(html(base[field.slug]), rule.richText);
		for (const kind of ['headings', 'images', 'embeds'] as const) {
			if (now[kind] > before[kind]) {
				error(403, `Your role can't add ${kind} to ${field.displayName}.`);
			}
		}
	}
}

export async function announce(
	siteId: string,
	collectionId: string,
	itemIds: string[],
	by: string,
	counts = false
) {
	await publish(
		`site:${siteId}`,
		[
			...itemIds.map((id) => topics.item(siteId, collectionId, id)),
			...(counts ? [topics.cms(siteId)] : [])
		],
		by
	);
}
