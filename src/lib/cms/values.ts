// Comparing and shaping CMS field values. Shared by the server (conflict checks) and the editor.

const blank = (v: unknown) => v === null || v === undefined || v === '';

/**
 * Deep equality for JSON field values, ignoring object key order and treating null, undefined
 * and '' as the same "empty" (Webflow returns any of them for an empty field).
 */
export function sameValue(a: unknown, b: unknown): boolean {
	if (blank(a) && blank(b)) return true;
	if (Array.isArray(a) && Array.isArray(b)) {
		return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
	}
	if (a && b && typeof a === 'object' && typeof b === 'object') {
		if (Array.isArray(a) || Array.isArray(b)) return false;
		const ra = a as Record<string, unknown>;
		const rb = b as Record<string, unknown>;
		const ka = Object.keys(ra).filter((k) => !blank(ra[k]));
		const kb = Object.keys(rb).filter((k) => !blank(rb[k]));
		return ka.length === kb.length && ka.every((k) => sameValue(ra[k], rb[k]));
	}
	return a === b;
}

/** Webflow-style slug: lowercase letters, digits and single hyphens. */
export function slugify(text: string): string {
	return text
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/['’]/g, '')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 256);
}

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
