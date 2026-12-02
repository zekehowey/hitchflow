// Turning CMS field values into CSV cells and back. Shared by export and import, server-side.
//
// Cells follow Webflow's own CSV format where it has one: options by name, references by the
// referenced item's slug, several references or images separated by semicolons, images and
// files by URL.
import { optionsOf, referencedCollection, type CmsField } from './types.js';
import { sameValue, slugify } from './values.js';
import { imagesOf } from './fields.js';

/** Field types an import can write. */
export const IMPORTABLE_TYPES = new Set([
	'PlainText',
	'RichText',
	'Image',
	'MultiImage',
	'VideoLink',
	'Link',
	'Email',
	'Phone',
	'Number',
	'DateTime',
	'Switch',
	'Color',
	'Option',
	'File',
	'Reference',
	'MultiReference'
]);

export const importable = (field: CmsField) => field.isEditable && IMPORTABLE_TYPES.has(field.type);

const LIST_SEPARATOR = '; ';
export const splitList = (text: string) =>
	text
		.split(/\s*[;\n]\s*/)
		.map((s) => s.trim())
		.filter(Boolean);

const urlOf = (value: unknown): string =>
	value && typeof value === 'object' && typeof (value as { url?: unknown }).url === 'string'
		? (value as { url: string }).url
		: typeof value === 'string'
			? value
			: '';

/** A field value as a cell. `slugOf` names referenced items by slug. */
export function cellOf(
	field: CmsField,
	value: unknown,
	slugOf: (itemId: string) => string | undefined
): string {
	if (value === null || value === undefined || value === '') return '';
	const text =
		typeof value === 'string'
			? value
			: typeof value === 'number' || typeof value === 'boolean'
				? String(value)
				: JSON.stringify(value);
	switch (field.type) {
		case 'Switch':
			return value ? 'true' : 'false';
		case 'Option':
			return optionsOf(field).find((o) => o.id === value)?.name ?? text;
		case 'Reference':
			return typeof value === 'string' ? (slugOf(value) ?? value) : '';
		case 'MultiReference':
			return (Array.isArray(value) ? value : [])
				.filter((id): id is string => typeof id === 'string')
				.map((id) => slugOf(id) ?? id)
				.join(LIST_SEPARATOR);
		case 'Image':
		case 'File':
			return urlOf(value);
		case 'MultiImage':
			return imagesOf(value)
				.map((i) => i.url)
				.join(LIST_SEPARATOR);
		default:
			return text;
	}
}

export type Parsed = { ok: true; value: unknown } | { ok: false; error: string };

/** Finds a referenced item by slug or ID in a collection; null when there is none. */
export type RefLookup = (collectionId: string, key: string) => string | null;

/** What a cleared field is set to. */
export function emptyValue(field: CmsField): unknown {
	if (field.type === 'Switch') return false;
	if (field.type === 'MultiReference' || field.type === 'MultiImage') return [];
	return null;
}

const escapeHtml = (s: string) =>
	s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Plain text as rich text: blank lines start paragraphs, single line breaks stay. */
export function textToHtml(text: string): string {
	return text
		.split(/\r?\n\s*\r?\n/)
		.map((p) => p.trim())
		.filter(Boolean)
		.map((p) => `<p>${escapeHtml(p).replace(/\r?\n/g, '<br>')}</p>`)
		.join('');
}

/** The link as written (or with https:// added), if it is one; URL() would also reformat it. */
function webUrl(text: string, schemes = ['http:', 'https:']): string | null {
	const valid = (s: string) => {
		try {
			return schemes.includes(new URL(s).protocol) && !/\s/.test(s);
		} catch {
			return false;
		}
	};
	if (valid(text)) return text;
	const guessed = `https://${text}`;
	return /^[\w-]+(\.[\w-]+)+(\/|$)/.test(text) && valid(guessed) ? guessed : null;
}

const COLOR =
	/^(#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|(rgba?|hsla?)\([\d\s.,%/]+\))$/i;
const TRUE = new Set(['true', 'yes', 'y', '1', 'on']);
const FALSE = new Set(['false', 'no', 'n', '0', 'off']);

/**
 * A cell as a value for `field`. The text has had `readCell` applied; blank cells are handled
 * by the caller (left alone or cleared).
 */
export function valueOf(field: CmsField, raw: string, ref: RefLookup): Parsed {
	const text = raw.trim();
	const fail = (error: string): Parsed => ({ ok: false, error });
	switch (field.type) {
		case 'PlainText':
			return { ok: true, value: text };
		case 'Phone':
			return { ok: true, value: text };
		case 'RichText':
			return { ok: true, value: /^<[a-z!]/i.test(text) ? text : textToHtml(text) };
		case 'Number': {
			const plain = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text) ? text.replace(/,/g, '') : text;
			const n = Number(plain);
			return plain !== '' && Number.isFinite(n) ? { ok: true, value: n } : fail('not a number');
		}
		case 'DateTime': {
			if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
				const t = Date.parse(`${text}T00:00:00.000Z`);
				return Number.isNaN(t)
					? fail('not a date')
					: { ok: true, value: new Date(t).toISOString() };
			}
			// 03/04/2025 means different days in different countries.
			if (/^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}/.test(text)) {
				return fail('write dates as YYYY-MM-DD so the day and month are clear');
			}
			const t = Date.parse(text);
			return Number.isNaN(t) ? fail('not a date') : { ok: true, value: new Date(t).toISOString() };
		}
		case 'Switch': {
			const lower = text.toLowerCase();
			if (TRUE.has(lower)) return { ok: true, value: true };
			if (FALSE.has(lower)) return { ok: true, value: false };
			return fail('use true or false');
		}
		case 'Email':
			return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)
				? { ok: true, value: text }
				: fail('not an email address');
		case 'Link': {
			const url = webUrl(text, ['http:', 'https:', 'mailto:', 'tel:']);
			return url ? { ok: true, value: url } : fail('not a link');
		}
		case 'VideoLink': {
			const url = webUrl(text);
			return url ? { ok: true, value: url } : fail('not a video link');
		}
		case 'Color':
			return COLOR.test(text) ? { ok: true, value: text } : fail('not a color, like #1d4ed8');
		case 'Option': {
			const options = optionsOf(field);
			const lower = text.toLowerCase();
			const found =
				options.find((o) => o.name.toLowerCase() === lower) ?? options.find((o) => o.id === text);
			return found
				? { ok: true, value: found.id }
				: fail(`not one of ${options.map((o) => o.name).join(', ')}`);
		}
		case 'Reference':
		case 'MultiReference': {
			const collectionId = referencedCollection(field) ?? '';
			const keys = field.type === 'Reference' ? [text] : splitList(text);
			const ids: string[] = [];
			const missing: string[] = [];
			for (const key of keys) {
				const id = ref(collectionId, key) ?? ref(collectionId, slugify(key));
				if (id) ids.push(id);
				else missing.push(key);
			}
			if (missing.length) return fail(`no item “${missing.join('”, “')}” to link to`);
			return { ok: true, value: field.type === 'Reference' ? ids[0] : [...new Set(ids)] };
		}
		case 'Image':
		case 'File': {
			const url = webUrl(text);
			return url ? { ok: true, value: { url } } : fail('not a file URL');
		}
		case 'MultiImage': {
			const urls = splitList(text).map((s) => webUrl(s));
			return urls.every(Boolean)
				? { ok: true, value: urls.map((url) => ({ url })) }
				: fail('not a list of image URLs');
		}
		default:
			return fail("this kind of field can't be imported");
	}
}

/** Whether an imported value would change the field, comparing what a person would see. */
export function sameFieldValue(field: CmsField, current: unknown, next: unknown): boolean {
	switch (field.type) {
		case 'Image':
		case 'File':
			return urlOf(current) === urlOf(next);
		case 'MultiImage': {
			const a = imagesOf(current).map((i) => i.url);
			const b = imagesOf(next).map((i) => i.url);
			return a.length === b.length && a.every((u, i) => u === b[i]);
		}
		case 'MultiReference': {
			const a = Array.isArray(current) ? current : [];
			const b = Array.isArray(next) ? next : [];
			return a.length === b.length && a.every((id, i) => id === b[i]);
		}
		case 'Switch':
			return !!current === !!next;
		case 'Number':
			return (current ?? null) === null || (next ?? null) === null
				? sameValue(current, next)
				: Number(current) === Number(next);
		case 'DateTime':
			return typeof current === 'string' && typeof next === 'string'
				? Date.parse(current) === Date.parse(next)
				: sameValue(current, next);
		default:
			return sameValue(current, next);
	}
}
