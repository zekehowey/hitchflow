// Page branches of Enterprise sites (Webflow beta): listing them with their status and conflicts,
// and the tasks that create, update, merge, publish and delete them. Webflow runs those as tasks
// that finish later; their ids are polled with branchTask. Worker-safe.
import { WebflowApiError, type WebflowClient } from '../webflow/client';
import type {
	Branch,
	BranchConflict,
	BranchStatus,
	BranchTask,
	BranchTaskType,
	ConflictResolution
} from '../../webflow-branches';

const base = (wf: string) => `/sites/${encodeURIComponent(wf)}/branches`;
const BETA = { beta: true } as const;
const STATUSES: BranchStatus[] = [
	'ready',
	'needs_update',
	'has_conflicts',
	'updating',
	'merging',
	'unknown'
];
const TASK_TYPES: BranchTaskType[] = [
	'branch_create',
	'branch_delete',
	'branch_merge',
	'branch_publish',
	'branch_update'
];

interface RawBranch {
	id?: string;
	pageId?: string;
	parentPageId?: string | null;
	pageName?: string | null;
	status?: string;
	stagingDomain?: string | null;
	lastPublished?: string | null;
	review?: { id?: string; status?: string } | null;
	createdOn?: string;
	updatedOn?: string;
}

interface RawConflict {
	id?: unknown;
	name?: unknown;
	type?: unknown;
	updatedAt?: unknown;
	updatedBy?: {
		firstName?: string | null;
		lastName?: string | null;
		username?: string | null;
		usernameRaw?: string | null;
	} | null;
}

const str = (x: unknown): string | null => (typeof x === 'string' && x ? x : null);

export function toBranch(r: RawBranch, paths: Record<string, string> = {}): Branch | null {
	if (!r.id || !r.pageId) return null;
	const status = STATUSES.find((s) => s === r.status) ?? 'unknown';
	return {
		id: r.id,
		pageId: r.pageId,
		parentPageId: r.parentPageId ?? null,
		pageName: r.pageName || 'Untitled page',
		path: (r.parentPageId && paths[r.parentPageId]) || null,
		status,
		stagingDomain: str(r.stagingDomain),
		lastPublished: str(r.lastPublished),
		review: r.review?.id ? { id: r.review.id, status: r.review.status ?? '' } : null,
		createdOn: str(r.createdOn),
		updatedOn: str(r.updatedOn)
	};
}

export function toConflict(r: RawConflict): BranchConflict | null {
	const id = str(r.id);
	if (!id || (r.type !== 'style' && r.type !== 'component')) return null;
	const by = r.updatedBy;
	const name = by
		? [by.firstName, by.lastName].filter(Boolean).join(' ') || by.usernameRaw || by.username || null
		: null;
	return {
		id,
		name: str(r.name) ?? id,
		type: r.type,
		updatedAt: str(r.updatedAt),
		updatedBy: name
	};
}

const conflictsOf = (list: unknown): BranchConflict[] =>
	(Array.isArray(list) ? list : [])
		.filter((x): x is RawConflict => !!x && typeof x === 'object')
		.map(toConflict)
		.filter((c): c is BranchConflict => !!c);

/** Every branch on the site. The list doesn't check them for conflicts or main's changes. */
export async function listBranches(
	client: WebflowClient,
	wf: string,
	paths: Record<string, string> = {}
): Promise<Branch[]> {
	const out: Branch[] = [];
	for (let page = 0; page < 10; page++) {
		const res = await client.request<{
			branches?: RawBranch[];
			pagination?: { total?: number };
		}>('GET', base(wf), { ...BETA, query: { limit: 100, offset: out.length } });
		const list = (res.branches ?? []).map((b) => toBranch(b, paths)).filter((b) => !!b);
		out.push(...list);
		if (list.length < 100 || out.length >= (res.pagination?.total ?? out.length)) break;
	}
	return out;
}

/** A branch with its status worked out: ready, behind main, with conflicts, or busy. */
export async function getBranch(
	client: WebflowClient,
	wf: string,
	id: string,
	paths: Record<string, string> = {}
): Promise<Branch | null> {
	const raw = await client.request<RawBranch>('GET', `${base(wf)}/${encodeURIComponent(id)}`, BETA);
	return toBranch(raw, paths);
}

/** Styles and components both main and the branch changed. */
export async function branchConflicts(
	client: WebflowClient,
	wf: string,
	id: string
): Promise<BranchConflict[]> {
	const res = await client.request<{ conflicts?: unknown }>(
		'GET',
		`${base(wf)}/${encodeURIComponent(id)}/conflicts`,
		BETA
	);
	return conflictsOf(res.conflicts);
}

type Started = { taskId: string };
type Blocked = { conflicts: BranchConflict[] };

function started(res: { taskId?: string } | null | undefined): Started {
	if (!res?.taskId) throw new WebflowApiError(502, 'no_task', 'Webflow didn’t start the task.');
	return { taskId: res.taskId };
}

/** Starts making a branch of a page. The branch exists once the task finishes. */
export async function createBranch(client: WebflowClient, wf: string, pageId: string) {
	return started(
		await client.request<{ taskId?: string }>('POST', base(wf), { ...BETA, body: { pageId } })
	);
}

/**
 * Updating with main or merging into it needs a choice for every conflict. Without one, Webflow
 * refuses (400 invalid_resolution, or 409 when merging without any) and lists the ones left out;
 * the whole list is read again, so choices already made can be kept.
 */
async function withResolutions(
	client: WebflowClient,
	wf: string,
	id: string,
	action: 'update' | 'merge',
	resolutions: ConflictResolution[]
): Promise<Started | Blocked> {
	try {
		return started(
			await client.request<{ taskId?: string }>(
				'POST',
				`${base(wf)}/${encodeURIComponent(id)}/${action}`,
				{ ...BETA, body: resolutions.length ? { resolutions } : {} }
			)
		);
	} catch (e) {
		if (
			e instanceof WebflowApiError &&
			(e.code === 'branch_merge_conflict' || e.code === 'invalid_resolution')
		) {
			const all = await branchConflicts(client, wf, id).catch(() => null);
			return { conflicts: all ?? conflictsOf(e.details) };
		}
		throw e;
	}
}

export const updateBranch = (
	client: WebflowClient,
	wf: string,
	id: string,
	resolutions: ConflictResolution[]
) => withResolutions(client, wf, id, 'update', resolutions);

export const mergeBranch = (
	client: WebflowClient,
	wf: string,
	id: string,
	resolutions: ConflictResolution[]
) => withResolutions(client, wf, id, 'merge', resolutions);

/** Starts publishing the branch's page to its staging domain (not the live site). */
export async function publishBranch(client: WebflowClient, wf: string, id: string) {
	const res = await client.request<{ taskId?: string; stagingDomain?: string }>(
		'POST',
		`${base(wf)}/${encodeURIComponent(id)}/publish`,
		BETA
	);
	return { ...started(res), stagingDomain: res.stagingDomain ?? null };
}

export async function deleteBranch(client: WebflowClient, wf: string, id: string) {
	return started(
		await client.request<{ taskId?: string }>(
			'DELETE',
			`${base(wf)}/${encodeURIComponent(id)}`,
			BETA
		)
	);
}

/** How a task is getting on. */
export async function branchTask(
	client: WebflowClient,
	wf: string,
	taskId: string
): Promise<BranchTask> {
	const res = await client.request<{
		taskId?: string;
		status?: string;
		taskType?: string;
		branchId?: string | null;
		error?: { message?: string; code?: string } | null;
	}>('GET', `${base(wf)}/tasks/${encodeURIComponent(taskId)}`, BETA);
	const status =
		res.status === 'finished' || res.status === 'failed' || res.status === 'started'
			? res.status
			: 'queued';
	return {
		taskId: res.taskId ?? taskId,
		status,
		type: TASK_TYPES.find((t) => t === res.taskType) ?? null,
		branchId: res.branchId ?? null,
		error: status === 'failed' ? res.error?.message || 'Webflow couldn’t finish this.' : null
	};
}
