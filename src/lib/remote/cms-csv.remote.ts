// CSV export and import for a CMS collection.
//
// Export: the items the person can see (honouring the list's filter and search) with the fields
// they can see, a page at a time so large collections never load at once.
// Import: the browser parses the file and maps its columns; rows come here in batches, are
// checked against the person's role exactly like edits in the editor, then written to Webflow
// in bulk (up to 100 items per request).
import { command, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, asc, eq, or, sql, type SQLWrapper } from 'drizzle-orm';
import * as v from 'valibot';
import { canCms, richTextViolations, type CollectionRule } from '#lib/permissions/policy.js';
import { itemScopeSql } from '#lib/server/permissions.js';
import { schema } from '#lib/server/db/index.js';
import { requireLocale } from '#lib/server/locale-guard.js';
import { requireSite } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { recordRevision } from '#lib/server/cms/history.js';
import { createItems, updateItems } from '#lib/server/cms/write.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { WebflowApiError } from '#lib/server/webflow/client.js';
import {
	STATUSES,
	announce,
	checkFields,
	explain,
	statusWhere,
	visibleCollection,
	webflowSaid
} from '#lib/server/cms/guard.js';
import {
	ID_COLUMN,
	planRows,
	rowKeys,
	type ExistingItem,
	type ImportColumn,
	type PlanContext,
	type RowPlan
} from '#lib/server/cms/import.js';
import { csvLine, readCell, safeCell } from '#lib/cms/csv.js';
import { cellOf, importable, splitList } from '#lib/cms/csv-values.js';
import { STATUS_LABELS, itemStatus, referencedCollection, type CmsField } from '#lib/cms/types.js';
import { slugify } from '#lib/cms/values.js';
import { listCollections } from './cms.remote.js';

const db = () => getRequestEvent().locals.db;
const t = schema.wfItems;
const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const EXPORT_PAGE = 500;

/** `column in (…)` for any number of values, as one bound parameter (D1 allows 100). */
const inList = (column: SQLWrapper, values: string[]) =>
	sql`${column} in (select value from json_each(${JSON.stringify(values)}))`;

/** id → slug for referenced items, in collections the person can see. */
async function referenceSlugs(
	siteId: string,
	fields: CmsField[],
	rows: { fieldData: Record<string, unknown> }[],
	canView: (collectionId: string) => boolean
) {
	const byCollection = new Map<string, Set<string>>();
	for (const field of fields) {
		const target = referencedCollection(field);
		if (!target || !canView(target)) continue;
		const ids = byCollection.get(target) ?? new Set<string>();
		for (const row of rows) {
			const value = row.fieldData[field.slug];
			for (const id of Array.isArray(value) ? value : [value]) {
				if (typeof id === 'string' && id) ids.add(id);
			}
		}
		byCollection.set(target, ids);
	}
	const slugs = new Map<string, string>();
	for (const [collectionId, ids] of byCollection) {
		if (!ids.size) continue;
		const found = await db()
			.select({ id: t.id, slug: t.slug })
			.from(t)
			.where(
				and(
					eq(t.siteId, siteId),
					eq(t.collectionId, collectionId),
					eq(t.localeId, ''),
					inList(t.id, [...ids])
				)
			);
		for (const r of found) slugs.set(r.id, r.slug);
	}
	return slugs;
}

const day = (iso: string | null | undefined) => iso ?? '';

export const exportItems = command(
	v.object({
		siteId: Id,
		collectionId: Id,
		search: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(200)), ''),
		status: v.optional(v.picklist(['all', ...STATUSES]), 'all'),
		page: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(1000)), 1)
	}),
	async ({ siteId, collectionId, search, status, page }) => {
		const { user, policy } = await requireSite(siteId);
		const { collection, rule, fields } = await visibleCollection(policy, siteId, collectionId);

		const where = [eq(t.collectionId, collectionId), eq(t.localeId, '')];
		const scope = itemScopeSql(rule, user.id);
		if (scope) where.push(scope);
		if (search) {
			const pattern = `%${search.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
			where.push(
				or(sql`${t.name} like ${pattern} escape '\\'`, sql`${t.slug} like ${pattern} escape '\\'`)!
			);
		}
		if (status !== 'all') where.push(statusWhere[status]);

		const [rows, count] = await Promise.all([
			db()
				.select({
					id: t.id,
					fieldData: t.fieldData,
					isDraft: t.isDraft,
					isArchived: t.isArchived,
					lastPublished: t.lastPublished,
					lastUpdated: t.lastUpdated,
					createdOn: t.createdOn
				})
				.from(t)
				.where(and(...where))
				.orderBy(asc(t.createdOn), asc(t.id))
				.limit(EXPORT_PAGE)
				.offset((page - 1) * EXPORT_PAGE),
			db()
				.select({ n: sql<number>`count(*)` })
				.from(t)
				.where(and(...where))
				.get()
		]);
		const total = count?.n ?? 0;
		const slugs = await referenceSlugs(siteId, fields, rows, (id) => canCms(policy, 'view', id).ok);
		const lines: string[] = [];
		if (page === 1) {
			lines.push(
				csvLine([
					'Item ID',
					...fields.map((f) => f.displayName),
					// Named so they never collide with a field (a collection may have "Published on").
					'Item status',
					'Item created on',
					'Item updated on',
					'Item published on'
				])
			);
			await audit(db(), {
				actorUserId: user.id,
				action: 'cms.export',
				siteId,
				target: collectionId,
				data: { collection: collection.displayName, count: total }
			});
		}
		for (const row of rows) {
			const cells = fields.map((f) => {
				const value = row.fieldData[f.slug];
				const cell = cellOf(f, value, (id) => slugs.get(id));
				// Numbers are safe as they are; "-5" needs no apostrophe.
				return typeof value === 'number' ? cell : safeCell(cell);
			});
			lines.push(
				csvLine([
					row.id,
					...cells,
					STATUS_LABELS[itemStatus(row)],
					day(row.createdOn),
					day(row.lastUpdated),
					day(row.lastPublished)
				])
			);
		}
		const date = new Date().toISOString().slice(0, 10);
		return {
			csv: lines.length ? lines.join('\r\n') + '\r\n' : '',
			total,
			done: (page - 1) * EXPORT_PAGE + rows.length >= total,
			filename: `${collection.slug || 'collection'}-${date}.csv`
		};
	}
);

// ------------------------------------------------------------------------------ import

const Column = v.nullable(v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,100}$/)));
const Row = v.object({
	line: v.pipe(v.number(), v.integer(), v.minValue(1)),
	cells: v.pipe(v.array(v.pipe(v.string(), v.maxLength(500_000))), v.maxLength(300))
});
const importInput = (maxRows: number) =>
	v.object({
		siteId: Id,
		collectionId: Id,
		columns: v.pipe(v.array(Column), v.minLength(1), v.maxLength(300)),
		rows: v.pipe(v.array(Row), v.minLength(1), v.maxLength(maxRows)),
		mode: v.picklist(['upsert', 'create', 'update']),
		blanks: v.picklist(['keep', 'clear'])
	});
type ImportInput = v.InferOutput<ReturnType<typeof importInput>>;

/** A reason the role refuses this rich text, or null; what was there already may stay. */
function richTextCheck(rule: CollectionRule) {
	return (field: CmsField, value: unknown, before: unknown) => {
		if (field.type !== 'RichText') return null;
		const html = (x: unknown) => (typeof x === 'string' ? x : '');
		const now = richTextViolations(html(value), rule.richText);
		const was = richTextViolations(html(before), rule.richText);
		for (const kind of ['headings', 'images', 'embeds'] as const) {
			if (now[kind] > was[kind]) return `Your role can’t add ${kind} to ${field.displayName}.`;
		}
		return null;
	};
}

/** Checks the person may import these columns and loads what planning the rows needs. */
async function requireImport(input: ImportInput) {
	const access = await requireSite(input.siteId);
	const { policy, user } = access;
	const { collection, rule, modes } = await visibleCollection(
		policy,
		input.siteId,
		input.collectionId
	);
	if (rule.writeMode === 'approval') {
		error(403, 'Changes to this collection need approval, so your role can’t import into it.');
	}
	const canCreate = canCms(policy, 'create', input.collectionId).ok;
	const canEdit = canCms(policy, 'edit', input.collectionId).ok;
	if (!canCreate && !canEdit) error(403, 'Your role can’t add or edit items in this collection.');
	// Imports write the primary language.
	await requireLocale(access);

	const columns = input.columns as ImportColumn[];
	const mapped = columns.filter((c): c is string => !!c && c !== ID_COLUMN);
	if (new Set(mapped).size !== mapped.length) error(400, 'Two columns go to the same field.');
	checkFields(collection.fields, modes, Object.fromEntries(mapped.map((slug) => [slug, null])));
	const fields = collection.fields.filter((f) => mapped.includes(f.slug));
	for (const field of fields) {
		if (!importable(field)) error(400, `${field.displayName} can’t be imported.`);
		const target = referencedCollection(field);
		if (target && !canCms(policy, 'view', target).ok) {
			error(403, `Your role can’t see the items ${field.displayName} links to.`);
		}
	}

	// The items rows may match, by ID or slug. Items outside the person's scope still count, so
	// a row can't create a second item with a slug that is taken.
	const keys = input.rows.map((r) => rowKeys(columns, r.cells));
	const ids = [...new Set(keys.map((k) => k.id).filter((id) => /^[A-Za-z0-9_-]{8,64}$/.test(id)))];
	const slugs = [...new Set(keys.map((k) => k.slug).filter(Boolean))];
	const scope = itemScopeSql(rule, user.id);
	const found = await db()
		.select({
			id: t.id,
			slug: t.slug,
			name: t.name,
			fieldData: t.fieldData,
			inScope: scope ? sql<number>`case when ${scope} then 1 else 0 end` : sql<number>`1`
		})
		.from(t)
		.where(
			and(
				eq(t.collectionId, input.collectionId),
				eq(t.localeId, ''),
				or(inList(t.id, ids), inList(t.slug, slugs))
			)
		);
	const existing: ExistingItem[] = found.map((r) => ({ ...r, inScope: !!r.inScope }));

	// Referenced items, by slug or ID.
	const refs = new Map<string, Map<string, string>>();
	for (const field of fields) {
		const target = referencedCollection(field);
		if (!target) continue;
		const i = columns.indexOf(field.slug);
		const wanted = new Set<string>();
		for (const row of input.rows) {
			const text = readCell(row.cells[i] ?? '').trim();
			for (const key of field.type === 'Reference' ? [text] : splitList(text)) {
				if (!key) continue;
				wanted.add(key);
				wanted.add(slugify(key));
			}
		}
		const map = refs.get(target) ?? new Map<string, string>();
		refs.set(target, map);
		if (!wanted.size) continue;
		const list = [...wanted];
		const rows = await db()
			.select({ id: t.id, slug: t.slug })
			.from(t)
			.where(
				and(
					eq(t.siteId, input.siteId),
					eq(t.collectionId, target),
					eq(t.localeId, ''),
					or(inList(t.id, list), inList(t.slug, list))
				)
			);
		for (const r of rows) {
			map.set(r.id, r.id);
			map.set(r.slug, r.id);
		}
	}

	let createQuota: number | null = null;
	if (rule.maxItems !== null) {
		const mine = await db()
			.select({ n: sql<number>`count(*)` })
			.from(t)
			.where(
				and(eq(t.collectionId, input.collectionId), eq(t.localeId, ''), eq(t.createdBy, user.id))
			)
			.get();
		createQuota = Math.max(0, rule.maxItems - (mine?.n ?? 0));
	}

	const ctx: PlanContext = {
		fields: collection.fields,
		columns,
		mode: input.mode,
		blanks: input.blanks,
		byId: new Map(existing.map((e) => [e.id, e])),
		bySlug: new Map(existing.map((e) => [e.slug, e])),
		ref: (collectionId, key) => refs.get(collectionId)?.get(key) ?? null,
		canCreate,
		canEdit,
		createQuota,
		richText: richTextCheck(rule)
	};
	return { access, collection, rule, plans: planRows(input.rows, ctx) };
}

const fieldNames = (fields: CmsField[], data: Record<string, unknown>) =>
	Object.keys(data).map((slug) => fields.find((f) => f.slug === slug)?.displayName ?? slug);

/** What importing these rows would do, without writing anything. */
export const previewImport = command(importInput(1000), async (input) => {
	const { collection, plans } = await requireImport(input);
	return plans.map((p) => summary(collection.fields, p));
});

function summary(fields: CmsField[], p: RowPlan) {
	const base = { line: p.line, name: p.name };
	switch (p.action) {
		case 'create':
			return { ...base, action: p.action, fields: fieldNames(fields, p.fieldData) };
		case 'update':
			return { ...base, action: p.action, fields: fieldNames(fields, p.fieldData) };
		case 'unchanged':
			return { ...base, action: p.action };
		case 'skip':
			return { ...base, action: p.action, message: p.reason };
		case 'error':
			return { ...base, action: p.action, message: p.errors.join('; ') };
	}
}

export type ImportOutcome = {
	line: number;
	name: string;
	action: 'created' | 'updated' | 'unchanged' | 'skipped' | 'error';
	itemId?: string;
	message?: string;
};

/**
 * Imports up to 100 rows (one Webflow request for new items, one for changed ones). If Webflow
 * refuses a batch, its rows are tried one at a time so each problem lands on its own row.
 */
export const runImport = command(
	v.object({ ...importInput(100).entries, draft: v.boolean() }),
	async (input) => {
		const { access, collection, rule, plans } = await requireImport(input);
		const { user, site } = access;
		const client = await clientForSite(site);
		const { db } = getRequestEvent().locals;
		const isDraft = rule.writeMode === 'direct' ? input.draft : true;
		const outcomes = new Map<number, ImportOutcome>();
		for (const p of plans) {
			if (p.action === 'unchanged') {
				outcomes.set(p.line, { line: p.line, name: p.name, action: 'unchanged', itemId: p.itemId });
			} else if (p.action === 'skip') {
				outcomes.set(p.line, { line: p.line, name: p.name, action: 'skipped', message: p.reason });
			} else if (p.action === 'error') {
				outcomes.set(p.line, {
					line: p.line,
					name: p.name,
					action: 'error',
					message: p.errors.join('; ')
				});
			}
		}

		/** Runs a bulk write; if Webflow refuses it, tries each entry alone. */
		async function attempt<T extends RowPlan>(
			batch: T[],
			write: (part: T[]) => Promise<{ id: string }[]>,
			done: (p: T, id: string) => void
		) {
			if (!batch.length) return;
			try {
				const items = await write(batch);
				batch.forEach((p, i) => items[i] && done(p, items[i].id));
				return;
			} catch (e) {
				if (!(e instanceof WebflowApiError) || e.status >= 500 || e.status === 429) explain(e);
				if (e.isAuthError || e.isForbidden) explain(e);
				if (batch.length === 1) {
					outcomes.set(batch[0].line, {
						line: batch[0].line,
						name: batch[0].name,
						action: 'error',
						message: webflowSaid(e)
					});
					return;
				}
			}
			for (const p of batch) await attempt([p], write, done);
		}

		type Create = Extract<RowPlan, { action: 'create' }>;
		type Update = Extract<RowPlan, { action: 'update' }>;
		const creates = plans.filter((p): p is Create => p.action === 'create');
		const updates = plans.filter((p): p is Update => p.action === 'update');
		const created: { plan: Create; id: string }[] = [];
		const updated: { plan: Update; id: string }[] = [];
		await attempt(
			creates,
			(part) =>
				createItems(db, client, {
					siteId: site.id,
					collectionId: input.collectionId,
					entries: part.map((p) => p.fieldData),
					isDraft,
					createdBy: user.id
				}),
			(plan, id) => created.push({ plan, id })
		);
		await attempt(
			updates,
			(part) =>
				updateItems(db, client, {
					siteId: site.id,
					collectionId: input.collectionId,
					changes: part.map((p) => ({ id: p.itemId, fieldData: p.fieldData })),
					isDraft
				}),
			(plan, id) => updated.push({ plan, id })
		);

		for (const { plan, id } of created) {
			outcomes.set(plan.line, { line: plan.line, name: plan.name, action: 'created', itemId: id });
			await recordRevision(db, {
				siteId: site.id,
				collectionId: input.collectionId,
				itemId: id,
				actorUserId: user.id,
				kind: 'create',
				after: plan.fieldData
			});
		}
		for (const { plan, id } of updated) {
			outcomes.set(plan.line, { line: plan.line, name: plan.name, action: 'updated', itemId: id });
			await recordRevision(db, {
				siteId: site.id,
				collectionId: input.collectionId,
				itemId: id,
				actorUserId: user.id,
				kind: 'edit',
				before: plan.before,
				after: plan.fieldData
			});
		}
		const failed = [...outcomes.values()].filter((o) => o.action === 'error').length;
		if (created.length || updated.length) {
			await audit(db, {
				actorUserId: user.id,
				action: 'cms.import',
				siteId: site.id,
				target: input.collectionId,
				data: {
					collection: collection.displayName,
					created: created.length,
					updated: updated.length,
					failed
				}
			});
			await announce(
				site.id,
				input.collectionId,
				[...created, ...updated].map((c) => c.id),
				user.id,
				created.length > 0
			);
			if (created.length) void listCollections(site.id).refresh();
		}
		return plans.map((p) => outcomes.get(p.line)!);
	}
);
