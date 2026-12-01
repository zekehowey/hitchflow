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

/** Webflow's status rules (see "Publishing with the CMS API"). */
export function itemStatus(item: {
	isArchived: boolean;
	isDraft: boolean;
	lastPublished: string | null;
}): ItemStatus {
	if (item.isArchived) return 'archived';
	if (item.lastPublished) return item.isDraft ? 'changes' : 'published';
	return item.isDraft ? 'draft' : 'queued';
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
