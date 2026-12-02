// Shapes shared by the review canvas, the team page and the guest page.

/** Where a comment was left: the element (a selector and its text) and a fallback position. */
export interface ReviewAnchor {
	selector: string | null;
	text: string | null;
	/** Pin position within the element, 0..1. */
	offsetX: number;
	offsetY: number;
	/** Fallback: position on the page in CSS pixels. */
	pageX: number;
	pageY: number;
	viewportWidth: number;
	viewportHeight: number;
	breakpoint: string;
	devicePixelRatio: number;
	userAgent: string;
}

export type ThreadStatus = 'open' | 'in_progress' | 'resolved';

export interface CanvasThread {
	id: string;
	number: number;
	pagePath: string;
	pageTitle: string | null;
	anchor: ReviewAnchor;
	status: ThreadStatus;
	visibility: 'public' | 'internal';
	author: string;
	guest: boolean;
	createdAt: string;
	comments: {
		id: string;
		body: string;
		internal: boolean;
		author: string;
		guest: boolean;
		createdAt: string;
	}[];
}

export interface NewThread {
	pagePath: string;
	pageTitle: string | null;
	anchor: ReviewAnchor;
	body: string;
	visibility: 'public' | 'internal';
}
