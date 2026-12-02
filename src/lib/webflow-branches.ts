// Page branches of Enterprise sites (Webflow beta), shared by server and browser: a branch is a
// copy of a page that designers change in Webflow without touching the live design, updated with
// main's changes, previewed on its staging domain and merged back into main.

export type BranchStatus =
	'ready' | 'needs_update' | 'has_conflicts' | 'updating' | 'merging' | 'unknown';

export interface Branch {
	id: string;
	/** The page in the branch: the copy designers change. */
	pageId: string;
	/** The page it was made from, or null for a branch made on its own. */
	parentPageId: string | null;
	pageName: string;
	/** The parent page's address on the site, when known. */
	path: string | null;
	status: BranchStatus;
	stagingDomain: string | null;
	lastPublished: string | null;
	review: { id: string; status: string } | null;
	createdOn: string | null;
	updatedOn: string | null;
}

export interface BranchConflict {
	id: string;
	name: string;
	type: 'style' | 'component';
	updatedAt: string | null;
	/** Who last changed it, by name. */
	updatedBy: string | null;
}

export type Resolution = 'main' | 'branch';

export interface ConflictResolution {
	id: string;
	type: 'style' | 'component';
	resolution: Resolution;
}

export type BranchTaskType =
	'branch_create' | 'branch_delete' | 'branch_merge' | 'branch_publish' | 'branch_update';

export interface BranchTask {
	taskId: string;
	status: 'queued' | 'started' | 'finished' | 'failed';
	type: BranchTaskType | null;
	branchId: string | null;
	error: string | null;
}

export const BRANCH_STATUS: Record<
	BranchStatus,
	{ label: string; description: string; tone: 'ok' | 'warn' | 'bad' | 'busy' | 'muted' }
> = {
	ready: {
		label: 'Ready to merge',
		description: 'Up to date with main and no conflicts.',
		tone: 'ok'
	},
	needs_update: {
		label: 'Behind main',
		description: 'Main changed since this branch was made. Update it to bring those changes in.',
		tone: 'warn'
	},
	has_conflicts: {
		label: 'Conflicts',
		description:
			'Main and this branch changed the same styles or components. Choose which to keep.',
		tone: 'bad'
	},
	updating: {
		label: 'Updating',
		description: 'Bringing in main’s changes.',
		tone: 'busy'
	},
	merging: {
		label: 'Merging',
		description: 'Merging into main.',
		tone: 'busy'
	},
	unknown: {
		label: 'Checking',
		description: 'Webflow hasn’t said whether it’s up to date yet.',
		tone: 'muted'
	}
};

/** While Webflow is updating or merging the branch: nothing else can be done with it. */
export const isBusy = (status: BranchStatus) => status === 'updating' || status === 'merging';

/** What a task is doing, and what to say when it's done. */
export const TASK_TEXT: Record<BranchTaskType, { running: string; done: string; failed: string }> =
	{
		branch_create: {
			running: 'Creating the branch',
			done: 'Branch created',
			failed: 'The branch couldn’t be created'
		},
		branch_update: {
			running: 'Updating with main',
			done: 'Branch updated with main',
			failed: 'The branch couldn’t be updated'
		},
		branch_merge: {
			running: 'Merging into main',
			done: 'Merged into main',
			failed: 'The branch couldn’t be merged'
		},
		branch_publish: {
			running: 'Publishing the preview',
			done: 'Preview published',
			failed: 'The preview couldn’t be published'
		},
		branch_delete: {
			running: 'Deleting the branch',
			done: 'Branch deleted',
			failed: 'The branch couldn’t be deleted'
		}
	};

/** The address of a branch's preview on its staging domain. */
export function previewUrl(b: Pick<Branch, 'stagingDomain' | 'path'>): string | null {
	if (!b.stagingDomain) return null;
	const host = b.stagingDomain.replace(/^https?:\/\//, '').replace(/\/+$/, '');
	if (!/^[a-z0-9.-]+(:\d+)?$/i.test(host)) return null;
	const path = b.path && b.path.startsWith('/') ? b.path : '/';
	return `https://${host}${path}`;
}

/** Choices for every conflict, or null while some are unchosen. */
export function resolutionsFor(
	conflicts: BranchConflict[],
	chosen: Record<string, Resolution | undefined>
): ConflictResolution[] | null {
	const out: ConflictResolution[] = [];
	for (const c of conflicts) {
		const resolution = chosen[`${c.type}:${c.id}`];
		if (!resolution) return null;
		out.push({ id: c.id, type: c.type, resolution });
	}
	return out;
}

export const conflictKey = (c: Pick<BranchConflict, 'id' | 'type'>) => `${c.type}:${c.id}`;
