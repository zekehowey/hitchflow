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

const escapeHtml = (text: string) =>
	text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Whitespace in rendered text may differ from the stored value: match any run of it. */
function looseRegex(text: string) {
	const words = text
		.trim()
		.split(/\s+/)
		.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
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
		const needle = rich ? escapeHtml(before.trim()) : before.trim();
		const replacement = rich ? escapeHtml(after.trim()) : after.trim();
		let count = value.split(needle).length - 1;
		let proposed = count === 1 ? value.replace(needle, () => replacement) : value;
		if (count === 0) {
			const loose = looseRegex(needle);
			count = value.match(loose)?.length ?? 0;
			if (count === 1) proposed = value.replace(loose, () => replacement);
		}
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
