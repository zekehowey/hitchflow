// CMS shapes shared by server and browser. Field types are Webflow's API names.

export type FieldType =
	| 'PlainText'
	| 'RichText'
	| 'Image'
	| 'MultiImage'
	| 'VideoLink'
	| 'Link'
	| 'Email'
	| 'Phone'
	| 'Number'
	| 'DateTime'
	| 'Switch'
	| 'Color'
	| 'Option'
	| 'File'
	| 'Reference'
	| 'MultiReference'
	| 'ExtFileRef'
	| 'User';

export interface CmsField {
	id: string;
	slug: string;
	displayName: string;
	type: FieldType | (string & {});
	isRequired: boolean;
	isEditable: boolean;
	helpText: string | null;
	/** Option: `{ options: [{ id, name }] }`; Reference/MultiReference: `{ collectionId }`. */
	validations: Record<string, unknown> | null;
}

export type ItemStatus = 'published' | 'changes' | 'draft' | 'queued' | 'archived';

/** Saved this long after the last publish means the item has changes waiting to go live. */
const PUBLISH_SLACK_MS = 1000;

/**
 * Webflow's status rules (see "Publishing with the CMS API"): a published item saved as a draft
 * holds its changes back ("Changes in draft"); one saved with `isDraft: false` is queued to go
 * live with the next site publish, like a never-published item that isn't a draft.
 */
export function itemStatus(item: {
	isArchived: boolean;
	isDraft: boolean;
	lastPublished: string | null;
	lastUpdated?: string | null;
}): ItemStatus {
	if (item.isArchived) return 'archived';
	if (!item.lastPublished) return item.isDraft ? 'draft' : 'queued';
	if (item.isDraft) return 'changes';
	const updated = item.lastUpdated ? Date.parse(item.lastUpdated) : 0;
	return updated > Date.parse(item.lastPublished) + PUBLISH_SLACK_MS ? 'queued' : 'published';
}

export const STATUS_LABELS: Record<ItemStatus, string> = {
	published: 'Published',
	changes: 'Changes in draft',
	draft: 'Draft',
	queued: 'Queued to publish',
	archived: 'Archived'
};

export function optionsOf(field: CmsField): { id: string; name: string }[] {
	const options = (field.validations as { options?: { id: string; name: string }[] } | null)
		?.options;
	return Array.isArray(options) ? options : [];
}

export function referencedCollection(field: CmsField): string | null {
	const id = (field.validations as { collectionId?: string } | null)?.collectionId;
	return typeof id === 'string' ? id : null;
}
