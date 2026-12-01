// How each Webflow field type is shown in Hitchflow.
import type { IconName } from '#lib/icons/names.js';
import type { CmsField } from './types.js';

export const FIELD_TYPES: Record<string, { label: string; icon: IconName }> = {
	PlainText: { label: 'Plain text', icon: 'TypeIcon' },
	RichText: { label: 'Rich text', icon: 'FileTextIcon' },
	Image: { label: 'Image', icon: 'ImageIcon' },
	MultiImage: { label: 'Multi-image', icon: 'LayersIcon' },
	VideoLink: { label: 'Video link', icon: 'VideoIcon' },
	Link: { label: 'Link', icon: 'LinkIcon' },
	Email: { label: 'Email', icon: 'MailIcon' },
	Phone: { label: 'Phone', icon: 'PhoneIcon' },
	Number: { label: 'Number', icon: 'HashIcon' },
	DateTime: { label: 'Date and time', icon: 'CalendarIcon' },
	Switch: { label: 'Switch', icon: 'ToggleLeftIcon' },
	Color: { label: 'Color', icon: 'PaletteIcon' },
	Option: { label: 'Option', icon: 'CircleDotIcon' },
	File: { label: 'File', icon: 'PaperclipIcon' },
	Reference: { label: 'Reference', icon: 'LinkIcon' },
	MultiReference: { label: 'Multi-reference', icon: 'ListIcon' },
	User: { label: 'User', icon: 'UserIcon' }
};

export const fieldType = (field: Pick<CmsField, 'type'>) =>
	FIELD_TYPES[field.type] ?? { label: field.type, icon: 'BoxIcon' };

export interface ImageValue {
	fileId?: string;
	url: string;
	alt?: string | null;
}

export function imagesOf(value: unknown): ImageValue[] {
	const list = Array.isArray(value) ? value : value ? [value] : [];
	return list.filter(
		(v): v is ImageValue =>
			!!v && typeof v === 'object' && typeof (v as ImageValue).url === 'string'
	);
}

/** Whether a field has a value worth showing (Webflow sends null, '' or [] for empty). */
export function isEmpty(value: unknown): boolean {
	return (
		value === null ||
		value === undefined ||
		value === '' ||
		(Array.isArray(value) && value.length === 0)
	);
}

/** YouTube/Vimeo links as an embeddable URL, or null. */
export function videoEmbed(url: string): string | null {
	try {
		const u = new URL(url);
		const host = u.hostname.replace(/^www\./, '');
		if (host === 'youtu.be') return `https://www.youtube-nocookie.com/embed/${u.pathname.slice(1)}`;
		if (host.endsWith('youtube.com')) {
			const id = u.searchParams.get('v') ?? u.pathname.match(/\/(?:embed|shorts)\/([^/]+)/)?.[1];
			return id ? `https://www.youtube-nocookie.com/embed/${id}` : null;
		}
		if (host === 'vimeo.com') {
			const id = u.pathname.match(/^\/(\d+)/)?.[1];
			return id ? `https://player.vimeo.com/video/${id}` : null;
		}
	} catch {
		// not a URL
	}
	return null;
}
