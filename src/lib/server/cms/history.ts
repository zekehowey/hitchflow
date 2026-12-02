// Item history. Worker-safe: written by SvelteKit (edits in Hitchflow) and by the sync Workflow
// (changes noticed in Webflow).
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from '../db/schema';
import { newId } from '../crypto';
import { sameValue } from '../../cms/values';

type Db = DrizzleD1Database<typeof schema>;

export type RevisionKind =
	| 'edit'
	| 'create'
	| 'restore'
	| 'webflow'
	| 'publish'
	| 'unpublish'
	| 'archive'
	| 'unarchive'
	| 'draft'
	| 'ready'
	| 'delete';

/** The fields that differ between two versions of an item, as before/after values. */
export function changedFields(
	oldData: Record<string, unknown>,
	newData: Record<string, unknown>
): { before: Record<string, unknown>; after: Record<string, unknown> } | null {
	const before: Record<string, unknown> = {};
	const after: Record<string, unknown> = {};
	for (const slug of new Set([...Object.keys(oldData), ...Object.keys(newData)])) {
		if (sameValue(oldData[slug], newData[slug])) continue;
		before[slug] = oldData[slug] ?? null;
		after[slug] = newData[slug] ?? null;
	}
	return Object.keys(after).length ? { before, after } : null;
}

export async function recordRevision(
	db: Db,
	entry: {
		siteId: string;
		collectionId: string;
		itemId: string;
		actorUserId: string | null;
		kind: RevisionKind;
		before?: Record<string, unknown>;
		after?: Record<string, unknown>;
		/** The approved change request this came from. */
		requestId?: string;
		/** A translation's `cmsLocaleId`; omitted for the primary locale. */
		localeId?: string;
	}
) {
	await db.insert(schema.itemRevisions).values({
		id: newId(),
		siteId: entry.siteId,
		collectionId: entry.collectionId,
		itemId: entry.itemId,
		actorUserId: entry.actorUserId,
		kind: entry.kind,
		before: entry.before ?? {},
		after: entry.after ?? {},
		requestId: entry.requestId ?? null,
		localeId: entry.localeId ?? ''
	});
}
