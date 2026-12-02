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

/** A suggested text change (Edit text mode), and what became of it. */
export interface ReviewSuggestion {
	before: string;
	after: string;
	/** Set once someone applied it to the CMS (or sent it for approval). */
	outcome?: 'applied' | 'requested' | 'draft';
	appliedBy?: string;
	appliedAt?: string;
	requestId?: string;
	target?: { collectionId: string; itemId: string; itemName: string; field: string };
}
export type ThreadPriority = 'none' | 'low' | 'medium' | 'high' | 'urgent';
export const PRIORITIES: ThreadPriority[] = ['none', 'low', 'medium', 'high', 'urgent'];

/** A file attached to a comment, stored in R2. */
export interface ReviewAttachment {
	key: string;
	name: string;
	type: string;
	size: number;
}

export interface CanvasComment {
	id: string;
	body: string;
	internal: boolean;
	author: string;
	guest: boolean;
	createdAt: string;
	mentions: string[];
	attachments: (ReviewAttachment & { url: string })[];
}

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
	updatedAt: string;
	round: number;
	assignee: { id: string; name: string } | null;
	priority: ThreadPriority;
	dueAt: string | null;
	labels: string[];
	screenshotUrl: string | null;
	suggestion: ReviewSuggestion | null;
	comments: CanvasComment[];
}

/** Triage changes the team can make to a thread. */
export interface ThreadPatch {
	status?: ThreadStatus;
	visibility?: 'public' | 'internal';
	assigneeUserId?: string | null;
	priority?: ThreadPriority;
	dueAt?: string | null;
	labels?: string[];
}

export interface ReviewPerson {
	id: string;
	name: string;
	email: string;
}

export interface ReviewRound {
	number: number;
	name: string | null;
	closedAt: string;
}

/** What a new comment or reply carries besides its text. */
export interface CommentExtras {
	attachments: string[];
	mentions: string[];
}

export interface NewThread extends CommentExtras {
	suggestion?: { before: string; after: string };
	pagePath: string;
	pageTitle: string | null;
	anchor: ReviewAnchor;
	body: string;
	visibility: 'public' | 'internal';
}

export const PRIORITY_LABEL: Record<ThreadPriority, string> = {
	none: 'No priority',
	low: 'Low',
	medium: 'Medium',
	high: 'High',
	urgent: 'Urgent'
};
export const STATUS_LABEL: Record<ThreadStatus, string> = {
	open: 'Open',
	in_progress: 'In progress',
	resolved: 'Resolved'
};

/** Pin and badge colours per status (the pins in the frame use the same ones). */
export const STATUS_CLASS: Record<ThreadStatus, string> = {
	open: 'bg-rose-600 text-white',
	in_progress: 'bg-amber-600 text-white',
	resolved: 'bg-emerald-600 text-white'
};
