// Connecting review pages to the CMS: which collection item a page shows, and where a suggested
// text change lives in that item's fields.
import { and, eq } from 'drizzle-orm';
import { schema, type Db } from '../db';
import { itemScopeSql } from '../permissions';
import {
	canCms,
	collectionRule,
	editScope,
	grantsFor,
	itemFieldModes,
	itemInScope,
	type Policy
} from '../../permissions/policy';
import type { CmsField } from '../../cms/types';

export interface CmsPageMatch {
	collectionId: string;
	collectionName: string;
	itemId: string;
	itemName: string;
}

/**
 * The CMS item a page shows, when its path is a collection page: /<collection slug>/<item slug>,
 * optionally under a locale prefix. Only items the person may see.
 */
export async function matchCmsPage(
	db: Db,
	policy: Policy,
	userId: string,
	siteId: string,
	path: string
): Promise<CmsPageMatch | null> {
	const parts = path.split('?')[0].split('/').filter(Boolean);
	if (parts.length < 2) return null;
	let itemSlug: string;
	try {
		itemSlug = decodeURIComponent(parts[parts.length - 1]);
	} catch {
		return null;
	}
	const collection = await db
		.select()
		.from(schema.wfCollections)
		.where(
			and(
				eq(schema.wfCollections.siteId, siteId),
				eq(schema.wfCollections.slug, parts[parts.length - 2])
			)
		)
		.get();
	if (!collection || !canCms(policy, 'view', collection.id).ok) return null;
	const t = schema.wfItems;
	const scope = itemScopeSql(collectionRule(policy, collection.id), userId);
	const item = await db
		.select({ id: t.id, name: t.name })
		.from(t)
		.where(
			and(
				eq(t.collectionId, collection.id),
				eq(t.localeId, ''),
				eq(t.slug, itemSlug),
				...(scope ? [scope] : [])
			)
		)
		.get();
	if (!item) return null;
	return {
		collectionId: collection.id,
		collectionName: collection.displayName,
		itemId: item.id,
		itemName: item.name
	};
}

const escapeText = (text: string) =>
	text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeHtml = (text: string) =>
	escapeText(text).replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/**
 * Rich text with everything but its text blanked out (same length, so positions line up):
 * tags with their attributes, and the insides of scripts, styles, frames, custom code and
 * components. A suggestion only ever replaces text a reader sees.
 */
function textOnly(html: string): string {
	const blank = (m: string) => '\u0000'.repeat(m.length);
	let out = html.replace(
		/<(script|style|iframe|textarea|wf-component|svg|math)\b[\s\S]*?<\/\1\s*>/gi,
		blank
	);
	// Custom code blocks are divs, possibly with divs inside: blank to the matching close.
	const opener = /<div\b[^>]*(?:\bw-embed\b|\bdata-rt-embed-type\b)[^>]*>/gi;
	for (let m = opener.exec(out); m; m = opener.exec(out)) {
		const tags = /<div\b[^>]*>|<\/div\s*>/gi;
		tags.lastIndex = m.index + m[0].length;
		let depth = 1;
		let end = out.length;
		for (let t = tags.exec(out); t; t = tags.exec(out)) {
			depth += t[0][1] === '/' ? -1 : 1;
			if (depth === 0) {
				end = t.index + t[0].length;
				break;
			}
		}
		out = out.slice(0, m.index) + blank(out.slice(m.index, end)) + out.slice(end);
		opener.lastIndex = end;
	}
	return out.replace(/<[^>]*>?/g, blank);
}

const matches = (text: string, re: RegExp) =>
	[...text.matchAll(re)].map((m) => ({ index: m.index, length: m[0].length }));

/** A regex source for text as it may be stored: quotes raw or as references. */
function textSource(text: string, rich: boolean) {
	const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	if (!rich) return escaped;
	// The needle has & escaped already; a stored raw & is also accepted.
	return escaped
		.replace(/&amp;/g, '(?:&amp;|&#38;|&)')
		.replace(/"/g, '(?:"|&quot;|&#34;|&#x22;)')
		.replace(/'/g, "(?:'|&#39;|&#x27;|&apos;)");
}

/** The text exactly, then with any run of whitespace (rendered text may differ in it). */
const exactRegex = (text: string, rich: boolean) => new RegExp(textSource(text, rich), 'g');
function looseRegex(text: string, rich: boolean) {
	const words = text
		.trim()
		.split(/\s+/)
		.map((w) => textSource(w, rich));
	return new RegExp(words.join('(?:\\s|&nbsp;)+'), 'g');
}

export type TextLocation =
	| {
			found: true;
			field: { slug: string; displayName: string; type: string };
			base: string;
			proposed: string;
			editable: boolean;
	  }
	| { found: false; reason: 'not-found' | 'ambiguous' | 'empty' };

/**
 * Finds `before` in exactly one text field of an item and returns the field's value with it
 * replaced by `after`. Plain text matches as is; rich text matches inside its HTML (text that
 * spans formatting is not found). Hidden fields are never searched.
 */
export function locateText(
	fields: CmsField[],
	fieldData: Record<string, unknown>,
	modeOf: (slug: string) => 'hidden' | 'read' | 'edit',
	before: string,
	after: string
): TextLocation {
	if (!before.trim()) return { found: false, reason: 'empty' };
	const hits: { field: CmsField; value: string; proposed: string }[] = [];
	for (const field of fields) {
		if (field.slug === 'slug' || modeOf(field.slug) === 'hidden') continue;
		if (field.type !== 'PlainText' && field.type !== 'RichText') continue;
		const value = fieldData[field.slug];
		if (typeof value !== 'string' || !value) continue;
		const rich = field.type === 'RichText';
		// In rich text, `before` is matched in the text only (never in tags or code) and `after`
		// goes in escaped, so a suggestion can't add markup or attributes.
		const needle = rich ? escapeText(before.trim()) : before.trim();
		const replacement = rich ? escapeHtml(after.trim()) : after.trim();
		const searched = rich ? textOnly(value) : value;
		let found = matches(searched, exactRegex(needle, rich));
		if (!found.length) found = matches(searched, looseRegex(needle, rich));
		const count = found.length;
		const proposed =
			count === 1
				? value.slice(0, found[0].index) +
					replacement +
					value.slice(found[0].index + found[0].length)
				: value;
		if (count > 1) return { found: false, reason: 'ambiguous' };
		if (count === 1) hits.push({ field, value, proposed });
	}
	if (hits.length > 1) return { found: false, reason: 'ambiguous' };
	if (!hits.length) return { found: false, reason: 'not-found' };
	const [hit] = hits;
	return {
		found: true,
		field: { slug: hit.field.slug, displayName: hit.field.displayName, type: hit.field.type },
		base: hit.value,
		proposed: hit.proposed,
		editable: hit.field.isEditable && modeOf(hit.field.slug) === 'edit'
	};
}

/** Where a suggestion would go in the CMS, for someone with this policy. */
export async function suggestionTarget(
	db: Db,
	policy: Policy,
	userId: string,
	siteId: string,
	path: string,
	before: string,
	after: string
) {
	const match = await matchCmsPage(db, policy, userId, siteId, path);
	if (!match) return { match: null, location: null };
	const [collection, item] = await Promise.all([
		db
			.select({ fields: schema.wfCollections.fields })
			.from(schema.wfCollections)
			.where(eq(schema.wfCollections.id, match.collectionId))
			.get(),
		db
			.select({ fieldData: schema.wfItems.fieldData, createdBy: schema.wfItems.createdBy })
			.from(schema.wfItems)
			.where(
				and(
					eq(schema.wfItems.collectionId, match.collectionId),
					eq(schema.wfItems.id, match.itemId),
					eq(schema.wfItems.localeId, '')
				)
			)
			.get()
	]);
	if (!collection || !item) return { match, location: null };
	// With several roles: the fields and the way changes land (live, draft, approval) of those
	// that reach this item, as saving it would.
	const modes = itemFieldModes(
		policy,
		match.collectionId,
		collection.fields.map((f) => f.slug),
		item,
		userId
	);
	const location = locateText(
		collection.fields,
		item.fieldData,
		(slug) => modes[slug],
		before,
		after
	);
	const way = grantsFor(policy, match.collectionId).find(
		(p) =>
			canCms(p, 'edit', match.collectionId).ok &&
			itemInScope(editScope(collectionRule(p, match.collectionId)), item, userId)
	);
	const rule = collectionRule(way ?? policy, match.collectionId);
	return { match, location, writeMode: rule.writeMode };
}
