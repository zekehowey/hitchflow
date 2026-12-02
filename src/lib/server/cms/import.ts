// Planning a CSV import: which rows create items, which update them and which have problems.
// Pure (no database), so the preview and the import itself plan rows the same way.
import { readCell } from '../../cms/csv';
import { emptyValue, sameFieldValue, valueOf, type RefLookup } from '../../cms/csv-values';
import { slugify } from '../../cms/values';
import type { CmsField } from '../../cms/types';

/** A column's target: a field slug, the item ID, or null to skip it. */
export type ImportColumn = string | null;
export const ID_COLUMN = '_id';

/** Create and update, only create new items, or only update ones that exist. */
export type ImportMode = 'upsert' | 'create' | 'update';
/** Blank cells leave a field alone, or clear it. */
export type BlankCells = 'keep' | 'clear';

export interface ImportRow {
	/** The row's line in the file, for messages. */
	line: number;
	cells: string[];
}

export interface ExistingItem {
	id: string;
	slug: string;
	name: string;
	fieldData: Record<string, unknown>;
	/** Whether this person's role may change it. */
	inScope: boolean;
}

export interface PlanContext {
	fields: CmsField[];
	columns: ImportColumn[];
	mode: ImportMode;
	blanks: BlankCells;
	byId: Map<string, ExistingItem>;
	bySlug: Map<string, ExistingItem>;
	ref: RefLookup;
	canCreate: boolean;
	canEdit: boolean;
	/** How many more items this person may create; null for no limit. */
	createQuota: number | null;
	/** A reason the role refuses this rich text change, or null. */
	richText?: (field: CmsField, value: unknown, before: unknown) => string | null;
}

export type RowPlan =
	| { line: number; action: 'create'; name: string; fieldData: Record<string, unknown> }
	| {
			line: number;
			action: 'update';
			name: string;
			itemId: string;
			fieldData: Record<string, unknown>;
			before: Record<string, unknown>;
	  }
	| { line: number; action: 'unchanged'; name: string; itemId: string }
	| { line: number; action: 'skip'; name: string; reason: string }
	| { line: number; action: 'error'; name: string; errors: string[] };

/** The slug a row would have, for looking items up before planning. */
export function rowKeys(columns: ImportColumn[], cells: string[]) {
	const cell = (target: string) => {
		const i = columns.indexOf(target);
		return i < 0 ? '' : readCell(cells[i] ?? '').trim();
	};
	const slug = cell('slug');
	return { id: cell(ID_COLUMN), slug: slug ? slugify(slug) : slugify(cell('name')) };
}

export function planRows(rows: ImportRow[], ctx: PlanContext): RowPlan[] {
	const fieldBySlug = new Map(ctx.fields.map((f) => [f.slug, f]));
	const bySlug = new Map(ctx.bySlug);
	let quota = ctx.createQuota;
	return rows.map((row) => {
		const errors: string[] = [];
		const data: Record<string, unknown> = {};
		let id = '';
		ctx.columns.forEach((target, i) => {
			if (!target) return;
			const text = readCell(row.cells[i] ?? '');
			if (target === ID_COLUMN) {
				id = text.trim();
				return;
			}
			const field = fieldBySlug.get(target);
			if (!field) return;
			if (text.trim() === '') {
				if (ctx.blanks === 'clear') data[target] = emptyValue(field);
				return;
			}
			const parsed = valueOf(field, text, ctx.ref);
			if (parsed.ok) data[target] = parsed.value;
			else errors.push(`${field.displayName}: ${parsed.error}`);
		});
		if (typeof data.slug === 'string' && data.slug) data.slug = slugify(data.slug);

		const slug =
			typeof data.slug === 'string' && data.slug
				? data.slug
				: slugify(typeof data.name === 'string' ? data.name : '');
		// An ID from another site's export doesn't match here, so fall back to the slug.
		const existing = (id && ctx.byId.get(id)) || (slug ? bySlug.get(slug) : undefined);
		const name =
			(typeof data.name === 'string' && data.name) || existing?.name || slug || `Row ${row.line}`;
		const fail = (...why: string[]): RowPlan => ({
			line: row.line,
			action: 'error',
			name,
			errors: why
		});

		if (existing?.id.startsWith('pending:')) {
			return fail(`Line ${existing.id.slice(8)} already adds an item with the slug “${slug}”.`);
		}
		if (existing) {
			if (ctx.mode === 'create') {
				return { line: row.line, action: 'skip', name, reason: 'An item with this slug exists.' };
			}
			if (!existing.inScope) return fail('Your role can’t change this item.');
			if (!ctx.canEdit) return fail('Your role can’t edit items in this collection.');
			if (errors.length) return fail(...errors);
			const fieldData: Record<string, unknown> = {};
			const before: Record<string, unknown> = {};
			for (const [slug, value] of Object.entries(data)) {
				const field = fieldBySlug.get(slug)!;
				const current = existing.fieldData[slug] ?? null;
				if (sameFieldValue(field, current, value)) continue;
				const refused = ctx.richText?.(field, value, current);
				if (refused) return fail(refused);
				fieldData[slug] = value;
				before[slug] = current;
			}
			if (!Object.keys(fieldData).length) {
				return { line: row.line, action: 'unchanged', name, itemId: existing.id };
			}
			if (typeof fieldData.slug === 'string') {
				const taken = bySlug.get(fieldData.slug);
				if (taken && taken.id !== existing.id) {
					return fail(`Another item already uses the slug “${fieldData.slug}”.`);
				}
			}
			return { line: row.line, action: 'update', name, itemId: existing.id, fieldData, before };
		}

		if (ctx.mode === 'update') {
			return { line: row.line, action: 'skip', name, reason: 'No matching item to update.' };
		}
		if (!ctx.canCreate) return fail('Your role can’t create items in this collection.');
		if (errors.length) return fail(...errors);
		if (typeof data.name !== 'string' || !data.name.trim()) return fail('Name is required.');
		if (!slug) return fail('The slug needs at least one letter or number.');
		data.slug = slug;
		const missing = ctx.fields.filter(
			(f) =>
				f.isRequired &&
				f.isEditable &&
				(data[f.slug] === undefined || data[f.slug] === null || data[f.slug] === '')
		);
		if (missing.length) {
			const names = missing.map((f) => f.displayName).join(', ');
			return fail(`${names} ${missing.length === 1 ? 'is' : 'are'} required.`);
		}
		for (const [slug, value] of Object.entries(data)) {
			const refused = ctx.richText?.(fieldBySlug.get(slug)!, value, null);
			if (refused) return fail(refused);
		}
		if (quota !== null) {
			if (quota <= 0) return fail('Your role can’t create more items in this collection.');
			quota--;
		}
		// Later rows with the same slug update nothing and must not create a duplicate.
		bySlug.set(slug, {
			id: `pending:${row.line}`,
			slug,
			name,
			fieldData: data,
			inScope: false
		});
		return { line: row.line, action: 'create', name, fieldData: data };
	});
}
