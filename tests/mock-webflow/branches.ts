// Page branches of Enterprise sites in the mock (beta): a branch is a copy of a page to work on
// in the Designer, updated with main's changes, published to its staging domain and merged back.
// Creating, updating, merging, publishing and deleting run as tasks that finish after `taskMs`
// (polled at /branches/tasks/{id}). Conflicts must be resolved one by one, as in Webflow. Sites
// without `enterprise` answer 403.
import type { MockPage } from './pages.ts';

type Json = (status: number, body: unknown, headers?: Record<string, string>) => Response;
type Fail = (
	status: number,
	code: string,
	message: string,
	headers?: Record<string, string>,
	details?: unknown[]
) => Response;

interface Conflict {
	id: string;
	name: string;
	type: 'style' | 'component';
	updatedAt: string;
	updatedBy: { _id: string; firstName: string; lastName: string; username: string };
}

interface Branch {
	id: string;
	siteId: string;
	pageId: string;
	parentPageId: string;
	pageName: string;
	stagingDomain: string | null;
	lastPublished: string | null;
	review: { id: string; status: string } | null;
	createdOn: string;
	updatedOn: string;
	/** Main changed since the branch was made or last updated. */
	behind: boolean;
	conflicts: Conflict[];
	busy: 'merging' | 'updating' | null;
}

type TaskType =
	'branch_create' | 'branch_delete' | 'branch_merge' | 'branch_publish' | 'branch_update';

interface Task {
	taskId: string;
	siteId: string;
	taskType: TaskType;
	branchId: string | null;
	createdOn: number;
	done: boolean;
	error: { code: string; message: string } | null;
	finish: () => void;
}

const person = (id: string, firstName: string, lastName: string) => ({
	_id: id,
	firstName,
	lastName,
	username: `${firstName.toLowerCase()}${lastName.toLowerCase()}`
});
const CHLOE = person('64a0aa000000000000000003', 'Chloe', 'Diaz');
const DEV = person('64a0aa000000000000000004', 'Dev', 'Shah');

export function branchOps(
	json: Json,
	fail: Fail,
	sites: { id: string; shortName?: string; enterprise?: object | null }[],
	pages: Map<string, MockPage>,
	now: () => number,
	taskMs = 1200
) {
	const enterprise = new Map(sites.map((s) => [s.id, !!s.enterprise]));
	const branches = new Map<string, Branch[]>();
	const tasks = new Map<string, Task>();
	let n = 0;
	const oid = (prefix: string) => `${prefix}${String(++n).padStart(24 - prefix.length, '0')}`;
	const iso = (ms: number) => new Date(ms).toISOString();

	// Static pages of Enterprise sites can be branched (not templates, utility or archived pages).
	for (const p of pages.values()) {
		if (!enterprise.get(p.siteId)) continue;
		p.canBranch = !p.collectionId && !p.archived && !['404', '401', 'search'].includes(p.slug);
	}

	for (const s of sites) {
		if (!s.enterprise) continue;
		const short = s.shortName ?? s.id.slice(-6);
		const page = (slug: string) =>
			[...pages.values()].find((p) => p.siteId === s.id && p.slug === slug && !p.isBranch);
		const at = (days: number) => iso(now() - days * 86_400_000);
		const make = (slug: string, extra: Partial<Branch>): Branch | null => {
			const parent = page(slug);
			if (!parent) return null;
			return {
				id: oid('64b0b0'),
				siteId: s.id,
				pageId: oid('64b0ba'),
				parentPageId: parent.id,
				pageName: parent.title,
				stagingDomain: null,
				lastPublished: null,
				review: null,
				createdOn: at(6),
				updatedOn: at(1),
				behind: false,
				conflicts: [],
				busy: null,
				...extra
			};
		};
		branches.set(
			s.id,
			[
				// Ready to merge, with a preview on its staging domain.
				make('pricing', {
					stagingDomain: `pricing-refresh.${short}.webflow.io`,
					lastPublished: at(1),
					review: { id: oid('64b0ce'), status: 'in_review' }
				}),
				// Main changed since: it can be updated without choosing anything.
				make('about', { behind: true, createdOn: at(12), updatedOn: at(4) }),
				// Main and the branch changed the same styles and a component.
				make('', {
					behind: true,
					createdOn: at(9),
					updatedOn: at(2),
					stagingDomain: `home-redesign.${short}.webflow.io`,
					conflicts: [
						{
							id: '64b0c0000000000000000001',
							name: 'Button Primary',
							type: 'style',
							updatedAt: at(2),
							updatedBy: CHLOE
						},
						{
							id: 'default-body',
							name: 'Body (All Pages)',
							type: 'style',
							updatedAt: at(3),
							updatedBy: DEV
						},
						{
							id: '64b0c0000000000000000002',
							name: 'Navbar',
							type: 'component',
							updatedAt: at(2),
							updatedBy: CHLOE
						}
					]
				})
			].filter((b): b is Branch => !!b)
		);
	}

	/** Applies tasks whose time has come, so the branches read as Webflow would have them. */
	function settle() {
		for (const t of tasks.values()) {
			if (!t.done && now() >= t.createdOn + taskMs) {
				t.done = true;
				t.finish();
			}
		}
	}

	const status = (b: Branch) =>
		b.busy ?? (b.conflicts.length ? 'has_conflicts' : b.behind ? 'needs_update' : 'ready');
	const view = (b: Branch, computed: boolean) => ({
		id: b.id,
		siteId: b.siteId,
		pageId: b.pageId,
		parentPageId: b.parentPageId,
		pageName: b.pageName,
		// The list doesn't check for conflicts or main changes.
		status: computed ? status(b) : (b.busy ?? 'unknown'),
		stagingDomain: b.stagingDomain,
		lastPublished: b.lastPublished,
		review: b.review,
		createdOn: b.createdOn,
		updatedOn: b.updatedOn,
		nextActions: []
	});
	const conflictView = (c: Conflict) => ({
		...c,
		updatedBy: {
			...c.updatedBy,
			emailHash: null,
			profileImg: null,
			usernameRaw: c.updatedBy.username
		}
	});

	function enqueue(
		siteId: string,
		taskType: TaskType,
		branchId: string | null,
		finish: (t: Task) => void
	): Task {
		const t: Task = {
			taskId: oid('64b0da'),
			siteId,
			taskType,
			branchId,
			createdOn: now(),
			done: false,
			error: null,
			finish: () => finish(t)
		};
		tasks.set(t.taskId, t);
		if (taskMs <= 0) settle();
		return t;
	}
	const accepted = (
		t: Task,
		headers: Record<string, string>,
		extra: Record<string, unknown> = {}
	) =>
		json(
			202,
			{
				taskId: t.taskId,
				status: t.done ? 'finished' : 'queued',
				...extra,
				nextActions: [
					{
						action: 'poll_task',
						method: 'GET',
						href: `/v2/sites/${t.siteId}/branches/tasks/${t.taskId}`
					}
				]
			},
			headers
		);

	async function body<T>(request: Request): Promise<T | null> {
		try {
			const text = await request.text();
			return text ? (JSON.parse(text) as T) : null;
		} catch {
			return null;
		}
	}

	/** Checks resolutions against a branch's conflicts: the uncovered ones, or a problem. */
	function check(b: Branch, raw: unknown): { missing: Conflict[] } | { problem: string } {
		if (raw !== undefined && !Array.isArray(raw))
			return { problem: 'resolutions must be an array' };
		const list = (raw ?? []) as { id?: unknown; type?: unknown; resolution?: unknown }[];
		for (const r of list) {
			if (
				typeof r?.id !== 'string' ||
				(r.type !== 'style' && r.type !== 'component') ||
				(r.resolution !== 'main' && r.resolution !== 'branch')
			) {
				return {
					problem: 'Each resolution needs an id, a type (style or component) and main or branch'
				};
			}
		}
		return {
			missing: b.conflicts.filter((c) => !list.some((r) => r.id === c.id && r.type === c.type))
		};
	}

	async function beta(
		request: Request,
		url: URL,
		grant: { siteIds: string[]; scopes: string[] },
		headers: Record<string, string>
	): Promise<Response | null> {
		const m = url.pathname.match(
			/^\/beta\/sites\/([^/]+)\/branches(?:\/(tasks\/[^/]+|[^/]+)(?:\/(conflicts|update|merge|publish))?)?$/
		);
		if (!m) return null;
		const siteId = decodeURIComponent(m[1]);
		const rest = m[2] ? decodeURIComponent(m[2]) : null;
		const action = m[3] ?? null;
		const method = request.method;
		if (!grant.siteIds.includes(siteId)) {
			return fail(
				404,
				'resource_not_found',
				'Requested resource not found: The site cannot be found',
				headers
			);
		}
		const scope =
			method === 'GET'
				? 'branches:read'
				: !rest
					? 'branches:create'
					: method === 'DELETE'
						? 'branches:delete'
						: `branches:${action}`;
		const scopes = grant.scopes.map((s) => s.toLowerCase());
		if (!scopes.includes(scope)) {
			return fail(403, 'missing_scopes', `OAuthForbidden: missing scope ${scope}`, headers);
		}
		if (!enterprise.get(siteId)) {
			return fail(
				403,
				'forbidden',
				'This endpoint requires an Enterprise workspace with the page branching entitlement',
				headers
			);
		}
		settle();
		const list = branches.get(siteId) ?? [];

		// Tasks.
		if (rest?.startsWith('tasks/')) {
			if (method !== 'GET' || action)
				return fail(405, 'method_not_allowed', 'Method not allowed', headers);
			const t = tasks.get(rest.slice(6));
			if (!t || t.siteId !== siteId) {
				return fail(404, 'branch_task_not_found', 'Branch task not found', headers);
			}
			const started = now() >= t.createdOn + taskMs / 4;
			return json(
				200,
				{
					taskId: t.taskId,
					status: t.done ? (t.error ? 'failed' : 'finished') : started ? 'started' : 'queued',
					taskType: t.taskType,
					branchId: t.taskType === 'branch_create' && !t.done ? null : t.branchId,
					siteId,
					createdOn: iso(t.createdOn),
					...(t.error ? { error: t.error } : {}),
					nextActions: []
				},
				headers
			);
		}

		// The list, and creating a branch.
		if (!rest) {
			if (method === 'GET') {
				const limit = Math.min(
					Math.max(Number(url.searchParams.get('limit') ?? 100) || 100, 1),
					100
				);
				const offset = Math.max(Number(url.searchParams.get('offset') ?? 0) || 0, 0);
				return json(
					200,
					{
						branches: list.slice(offset, offset + limit).map((b) => view(b, false)),
						pagination: { limit, offset, total: list.length }
					},
					headers
				);
			}
			if (method === 'POST') {
				const b = await body<{ pageId?: unknown }>(request);
				if (typeof b?.pageId !== 'string' || !b.pageId) {
					return fail(400, 'validation_error', 'pageId is required', headers);
				}
				const parent = pages.get(b.pageId);
				if (!parent || parent.siteId !== siteId) {
					return fail(
						404,
						'resource_not_found',
						'Requested resource not found: Page not found',
						headers
					);
				}
				if (!parent.canBranch) {
					return fail(400, 'bad_request', 'This page cannot be branched', headers);
				}
				const pending = [...tasks.values()].some(
					(t) =>
						!t.done &&
						t.taskType === 'branch_create' &&
						t.siteId === siteId &&
						t.branchId === parent.id
				);
				if (pending || list.some((x) => x.parentPageId === parent.id)) {
					return fail(400, 'bad_request', 'Only one active branch per page is allowed', headers);
				}
				const id = oid('64b0b0');
				// While it runs, the task remembers the page; when done, the branch.
				const t = enqueue(siteId, 'branch_create', parent.id, (task) => {
					const at = iso(now());
					const all = branches.get(siteId) ?? [];
					all.unshift({
						id,
						siteId,
						pageId: oid('64b0ba'),
						parentPageId: parent.id,
						pageName: parent.title,
						stagingDomain: null,
						lastPublished: null,
						review: null,
						createdOn: at,
						updatedOn: at,
						behind: false,
						conflicts: [],
						busy: null
					});
					branches.set(siteId, all);
					task.branchId = id;
				});
				return accepted(t, headers);
			}
			return fail(405, 'method_not_allowed', 'Method not allowed', headers);
		}

		const branch = list.find((x) => x.id === rest);
		if (!branch) return fail(404, 'branch_not_found', 'Branch not found', headers);
		const remove = () =>
			branches.set(
				siteId,
				(branches.get(siteId) ?? []).filter((x) => x !== branch)
			);

		if (!action) {
			if (method === 'GET') return json(200, view(branch, true), headers);
			if (method === 'DELETE') {
				if (branch.busy === 'merging') {
					return fail(
						409,
						'branch_merge_in_progress',
						'A branch merge is currently in progress',
						headers
					);
				}
				return accepted(enqueue(siteId, 'branch_delete', branch.id, remove), headers);
			}
			return fail(405, 'method_not_allowed', 'Method not allowed', headers);
		}

		if (action === 'conflicts') {
			if (method !== 'GET') return fail(405, 'method_not_allowed', 'Method not allowed', headers);
			return json(200, { conflicts: branch.conflicts.map(conflictView) }, headers);
		}
		if (method !== 'POST') return fail(405, 'method_not_allowed', 'Method not allowed', headers);

		if (action === 'publish') {
			if (!branch.stagingDomain) {
				return fail(
					409,
					'branch_publish_failed',
					'Branch staging domain is not configured',
					headers
				);
			}
			const publishedOn = iso(now());
			const t = enqueue(siteId, 'branch_publish', branch.id, () => {
				branch.lastPublished = publishedOn;
			});
			return accepted(t, headers, { stagingDomain: branch.stagingDomain, publishedOn });
		}

		// Updating and merging.
		if (branch.busy === 'merging') {
			return fail(
				409,
				'branch_merge_in_progress',
				'A branch merge is currently in progress',
				headers
			);
		}
		if (branch.busy === 'updating') {
			return fail(
				409,
				'branch_update_in_progress',
				'A branch update is currently in progress',
				headers
			);
		}
		const b = await body<{ resolutions?: unknown }>(request);
		const checked = check(branch, b?.resolutions);
		if ('problem' in checked) return fail(400, 'validation_error', checked.problem, headers);
		const given = Array.isArray(b?.resolutions) && b.resolutions.length > 0;
		if (checked.missing.length) {
			if (action === 'merge' && !given) {
				return fail(
					409,
					'branch_merge_conflict',
					'The branch has conflicts with main. Resolve each of them to merge.',
					headers,
					checked.missing.map(conflictView)
				);
			}
			return fail(
				400,
				'invalid_resolution',
				'Resolutions must cover every conflict',
				headers,
				checked.missing.map(conflictView)
			);
		}
		if (action === 'update') {
			branch.busy = 'updating';
			const t = enqueue(siteId, 'branch_update', branch.id, () => {
				branch.busy = null;
				branch.behind = false;
				branch.conflicts = [];
				branch.updatedOn = iso(now());
			});
			return accepted(t, headers);
		}
		if (action === 'merge') {
			branch.busy = 'merging';
			return accepted(enqueue(siteId, 'branch_merge', branch.id, remove), headers);
		}
		return fail(404, 'route_not_found', 'Not found', headers);
	}

	return {
		beta,
		branches,
		tasks,
		/** Main changes after a branch was made (for tests): it needs updating, with conflicts if given. */
		touchMain(siteId: string, conflict?: { name: string; type: 'style' | 'component' }) {
			for (const b of branches.get(siteId) ?? []) {
				b.behind = true;
				if (conflict) {
					b.conflicts.push({
						id: oid('64b0c0'),
						...conflict,
						updatedAt: iso(now()),
						updatedBy: DEV
					});
				}
			}
		}
	};
}
