// What CMS reads and writes check first: the collection, the person's rule for it, their fields
// and items. Used by the CMS remote functions and by import and export.
import { getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import {
	canCms,
	canWriteLocale,
	collectionRule,
	fieldMode,
	grantsFor,
	mayRequest,
	richTextViolations,
	type CmsAction,
	type CollectionRule,
	type FieldMode,
	type Policy,
	type RequestKind
} from '#lib/permissions/policy.js';
import { itemScopeSql } from '#lib/server/permissions.js';
import { schema } from '#lib/server/db/index.js';
import { requireSite } from '#lib/server/guard.js';
import { findLocale, localeRefusal, type LocaleRef } from '#lib/server/locale-guard.js';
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

/** What a write changes, so it can be checked against the role that allows it. */
export interface WriteChange {
	/** Items changed (each must be one the role may change). */
	itemIds?: string[];
	/** Field values written (each field must be one the role may change). */
	fieldData?: Record<string, unknown>;
	/** Acting directly: not through a role whose changes need approval. */
	direct?: boolean;
	/** Changes go live: only through a role that changes items directly (approving, say). */
	live?: boolean;
	/** Whether the role's limit on items created applies (default: yes). */
	limits?: boolean;
}

/** An action, or asking for one (roles whose changes need approval). */
export type WriteNeed = CmsAction | CmsAction[] | { ask: RequestKind };

const fieldModes = (fields: CmsField[], rule: CollectionRule) =>
	Object.fromEntries(fields.map((f) => [f.slug, fieldMode(rule, f.slug)]));

/**
 * Loads what a write needs, after checking that one of the person's roles allows all of it: the
 * action (`need`) on the collection, in the language (the primary, or the secondary locale
 * `localeRef` names), on the items and fields `change` names. With several roles that change the
 * collection, the most permissive one that allows the whole change is used, and its rule (live,
 * draft or approval; rich text; item limits) applies, so rights of different roles never add up
 * to a change none of them allows.
 */
export async function writer(
	siteId: string,
	collectionId: string,
	need: WriteNeed,
	localeRef: LocaleRef = {},
	change: WriteChange = {}
) {
	const access = await requireSite(siteId);
	const { collection } = await visibleCollection(access.policy, siteId, collectionId);
	const ways = grantsFor(access.policy, collectionId);
	// The language written: only looked up when a role is limited to some, or one is named.
	const named = !!(localeRef.tag || localeRef.cmsLocaleId || localeRef.localeId);
	const { locales, locale } =
		named || ways.some((p) => p.locales !== 'all')
			? await findLocale(access.site, localeRef)
			: { locales: [], locale: null };
	// The item as stored, for rich text (formatting already there may stay): read here, never
	// taken from the browser, so a role can't claim formatting was there before. A translation
	// not copied here yet starts from the primary language's version, as it does in Webflow.
	const cmsLocaleId = locale && !locale.primary ? locale.cmsLocaleId : '';
	let stored: Promise<Record<string, unknown>> | undefined;
	const storedFields = () =>
		(stored ??= (async () => {
			const [id] = change.itemIds ?? [];
			if (change.itemIds?.length !== 1) return {};
			const read = (localeId: string) =>
				db()
					.select({ fieldData: t.fieldData })
					.from(t)
					.where(and(eq(t.collectionId, collectionId), eq(t.id, id), eq(t.localeId, localeId)))
					.get();
			const row = (await read(cmsLocaleId)) ?? (cmsLocaleId ? await read('') : undefined);
			return row?.fieldData ?? {};
		})());
	let created: number | undefined;
	const createdBy = async () =>
		(created ??=
			(
				await db()
					.select({ n: sql<number>`count(*)` })
					.from(t)
					.where(
						and(
							eq(t.collectionId, collectionId),
							eq(t.localeId, ''),
							eq(t.createdBy, access.user.id)
						)
					)
					.get()
			)?.n ?? 0);

	const refusal = async (policy: Policy): Promise<string | null> => {
		const rule = collectionRule(policy, collectionId);
		if (typeof need === 'object' && !Array.isArray(need)) {
			if (!mayRequest(policy, need.ask, collectionId)) {
				return `Your role can't ask to ${need.ask} items in ${collection.displayName}.`;
			}
		} else {
			const actions = typeof need === 'string' ? [need] : need;
			for (const action of actions) {
				const decision = canCms(policy, action, collectionId, collection.displayName);
				if (!decision.ok) return decision.reason;
			}
			if ((change.direct || change.live) && rule.writeMode === 'approval') {
				return `Your role can't change ${collection.displayName} directly (changes need approval).`;
			}
			if (change.live && rule.writeMode === 'draft') {
				return `Your role can only save drafts in ${collection.displayName}.`;
			}
			const limited = change.limits !== false && rule.writeMode !== 'approval';
			if (actions.includes('create') && limited && rule.maxItems !== null) {
				if ((await createdBy()) >= rule.maxItems) {
					return `Your role can create at most ${rule.maxItems} items in ${collection.displayName}.`;
				}
			}
		}
		if (!canWriteLocale(policy, locale?.tag ?? null)) return localeRefusal(policy, locales);
		if (change.fieldData) {
			const why =
				fieldsRefusal(collection.fields, fieldModes(collection.fields, rule), change.fieldData) ??
				richTextRefusal(collection.fields, rule, change.fieldData, await storedFields());
			if (why) return why;
		}
		if (change.itemIds?.length) {
			if (!(await allInScope(rule, access.user.id, collectionId, change.itemIds))) {
				return OUT_OF_SCOPE;
			}
		}
		return null;
	};

	let first: string | null = null;
	for (const policy of ways) {
		const why = await refusal(policy);
		if (why === null) {
			const rule = collectionRule(policy, collectionId);
			return {
				...access,
				/** The role the change goes through (`policy` stays the person's combined one). */
				way: policy,
				collection,
				rule,
				modes: fieldModes(collection.fields, rule),
				locale,
				// The secondary locale being written, if any: '' writes the primary.
				cmsLocaleId,
				client: await clientForSite(access.site)
			};
		}
		first ??= why;
	}
	error(403, first ?? 'Your role cannot change this collection.');
}

const OUT_OF_SCOPE =
	'Your role can only change some items in this collection, and this is not one of them.';

/** Whether every item is one the rule lets the person change. */
export async function allInScope(
	rule: CollectionRule,
	userId: string,
	collectionId: string,
	ids: string[]
) {
	const scope = itemScopeSql(rule, userId, 'edit');
	if (!scope) return true;
	const rows = await db()
		.select({ id: t.id })
		.from(t)
		.where(and(eq(t.collectionId, collectionId), eq(t.localeId, ''), inArray(t.id, ids), scope));
	return rows.length === new Set(ids).size;
}

/** Refuses items outside the person's item scope (e.g. someone else's, for "own items" roles). */
export async function requireInScope(
	rule: CollectionRule,
	userId: string,
	collectionId: string,
	ids: string[]
) {
	if (!(await allInScope(rule, userId, collectionId, ids))) error(403, OUT_OF_SCOPE);
}

/** Why a role may not write these fields, if it may not. */
function fieldsRefusal(
	fields: CmsField[],
	modes: Record<string, FieldMode>,
	data: Record<string, unknown>
): string | null {
	const editable = new Set(
		fields.filter((f) => f.isEditable && modes[f.slug] === 'edit').map((f) => f.slug)
	);
	const refused = Object.keys(data).filter((slug) => !editable.has(slug));
	if (!refused.length) return null;
	const names = refused.map((slug) => fields.find((f) => f.slug === slug)?.displayName ?? slug);
	return `Your role can't change ${names.join(', ')}.`;
}

/** Only fields the collection lets people edit and this person's role makes editable. */
export function checkFields(
	fields: CmsField[],
	modes: Record<string, FieldMode>,
	data: Record<string, unknown>
) {
	const why = fieldsRefusal(fields, modes, data);
	if (why) error(403, why);
}

/** Why rich text adds formatting the role does not allow (what was there may stay), if it does. */
function richTextRefusal(
	fields: CmsField[],
	rule: CollectionRule,
	data: Record<string, unknown>,
	base: Record<string, unknown>
): string | null {
	for (const field of fields.filter((f) => f.type === 'RichText' && f.slug in data)) {
		const html = (v: unknown) => (typeof v === 'string' ? v : '');
		const now = richTextViolations(html(data[field.slug]), rule.richText);
		const before = richTextViolations(html(base[field.slug]), rule.richText);
		for (const kind of ['headings', 'images', 'embeds'] as const) {
			if (now[kind] > before[kind]) return `Your role can't add ${kind} to ${field.displayName}.`;
		}
	}
	return null;
}

/** Refuses rich text that adds formatting the role does not allow (what was there may stay). */
export function checkRichText(
	fields: CmsField[],
	rule: CollectionRule,
	data: Record<string, unknown>,
	base: Record<string, unknown>
) {
	const why = richTextRefusal(fields, rule, data, base);
	if (why) error(403, why);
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
