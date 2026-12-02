// Page branches of Enterprise sites (Webflow beta): copies of pages designers change in Webflow
// without touching the live design, kept up to date with main, previewed on a staging domain and
// merged back. Webflow does each change as a task that finishes later: commands start one and the
// browser follows it with branchTaskStatus. Webflow refuses a second update or merge while one
// runs, and a merge or update needs a choice for every conflict it finds at that moment, so
// someone else's change in the meantime shows up as new conflicts rather than being overwritten.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import * as v from 'valibot';
import { requireSite } from '#lib/server/guard.js';
import { isAdmin } from '#lib/server/sites.js';
import { audit } from '#lib/server/audit.js';
import { publish } from '#lib/server/realtime.js';
import { topics } from '#lib/realtime/protocol.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { WebflowApiError, type WebflowClient } from '#lib/server/webflow/client.js';
import { webflowSaid } from '#lib/server/cms/guard.js';
import { siteEnterprise } from '#lib/server/enterprise/webflow.js';
import { mergesBranches } from '#lib/permissions/policy.js';
import {
	branchConflicts,
	branchTask,
	createBranch as startCreate,
	deleteBranch as startDelete,
	getBranch,
	listBranches,
	mergeBranch as startMerge,
	publishBranch as startPublish,
	updateBranch as startUpdate
} from '#lib/server/enterprise/branches.js';
import { isBusy, type Branch } from '#lib/webflow-branches.js';

const db = () => getRequestEvent().locals.db;
const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const WebflowId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}$/));
const Resolutions = v.pipe(
	v.array(
		v.object({
			id: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
			type: v.picklist(['style', 'component']),
			resolution: v.picklist(['main', 'branch'])
		})
	),
	v.maxLength(500)
);

type Need = 'view' | 'edit' | 'merge';

/** The site and its client, for someone whose role allows this with the site's branches. */
async function requireBranches(siteId: string, need: Need = 'view') {
	const access = await requireSite(siteId);
	const rights = access.policy.enterprise;
	if (rights.branches === 'none') {
		error(403, "Your role on this site doesn't include its page branches.");
	}
	if (need === 'edit' && rights.branches !== 'edit') {
		error(403, "Your role on this site can't make or change branches.");
	}
	if (need === 'merge' && !mergesBranches(access.policy)) {
		error(403, "Your role on this site can't merge branches into the main design.");
	}
	const client = await clientForSite(access.site);
	return { ...access, client, wf: access.site.webflowSiteId };
}

/** A Webflow failure as an error for the screen. */
function explain(e: unknown, what: string, scope: string): never {
	if (e instanceof WebflowApiError) {
		if (e.isAuthError) error(400, "Webflow rejected this site's token. Reconnect the site.");
		if (e.status === 403 && /scope/i.test(`${e.code} ${e.message}`)) {
			error(403, `This site's Webflow token can't ${what}. Reconnect it with ${scope}.`);
		}
		if (e.status === 403) {
			error(403, "This site's Webflow workspace doesn't have page branching.");
		}
		if (e.code === 'branch_not_found' || (e.status === 404 && /branch/i.test(e.message))) {
			error(404, 'This branch no longer exists. Someone may have merged or deleted it.');
		}
		if (e.code === 'branch_merge_in_progress') error(409, 'This branch is being merged.');
		if (e.code === 'branch_update_in_progress') {
			error(409, 'This branch is being updated with main. Try again when that’s done.');
		}
		if (e.code === 'branch_sync_pending' || e.status === 503) {
			error(503, 'Webflow is still saving recent changes to this branch. Try again in a moment.');
		}
		if (e.code === 'branch_publish_failed' || /staging domain/i.test(e.message)) {
			error(
				409,
				"This branch has no staging domain to publish its preview to. Set one up in Webflow's branch settings."
			);
		}
		if (/one active branch/i.test(e.message)) {
			error(409, 'This page already has a branch. Open that one instead.');
		}
		if (e.status === 429) error(429, 'Webflow is busy for this site. Try again in a moment.');
		error(e.status >= 500 ? 502 : 400, webflowSaid(e));
	}
	throw e;
}

/** Tells others with the branches open; naming the branch lets them read only that one again. */
const changed = (siteId: string, by: string, branchId?: string | null) =>
	publish(
		`site:${siteId}`,
		[branchId ? topics.branch(siteId, branchId) : topics.branches(siteId)],
		by
	);

interface RawPage {
	id: string;
	siteId?: string;
	title?: string;
	slug?: string;
	publishedPath?: string | null;
	collectionId?: string | null;
	archived?: boolean;
	draft?: boolean;
	canBranch?: boolean;
	isBranch?: boolean;
}

/** The site's pages, to show where a branch's page lives and which pages can be branched. */
async function sitePages(client: WebflowClient, wf: string): Promise<RawPage[]> {
	const all: RawPage[] = [];
	for (let offset = 0; offset < 2000; offset += 100) {
		const res = await client.request<{ pages?: RawPage[] }>(
			'GET',
			`/sites/${encodeURIComponent(wf)}/pages`,
			{ query: { limit: 100, offset } }
		);
		all.push(...(res.pages ?? []));
		if ((res.pages?.length ?? 0) < 100) break;
	}
	return all;
}

const pathOf = (p: RawPage) => p.publishedPath || (p.slug ? `/${p.slug}` : '/');

/** Page addresses by id; none when the token can't read pages. */
const pathsOf = (pages: RawPage[]) => Object.fromEntries(pages.map((p) => [p.id, pathOf(p)]));

/** The branch as it is now, or a 404 for the screen when it's gone. */
async function current(client: WebflowClient, wf: string, branchId: string) {
	try {
		const branch = await getBranch(client, wf, branchId);
		if (!branch) error(404, 'This branch no longer exists. Someone may have merged or deleted it.');
		return branch;
	} catch (e) {
		explain(e, 'read the site’s branches', 'branches:read');
	}
}

// ------------------------------------------------------------------ reading

/** Whether the site has page branches, and what this person may do with them. */
export const branchesOverview = query(Id, async (siteId) => {
	const access = await requireSite(siteId);
	const { policy, site } = access;
	if (policy.enterprise.branches === 'none') {
		error(403, "Your role on this site doesn't include its page branches.");
	}
	const features = await siteEnterprise(db(), site, () => clientForSite(site)).catch(
		() => site.enterpriseCache
	);
	return {
		enterprise: !!features?.enterprise,
		available: !!features?.branches,
		missingScope: !!features?.missingScopes?.includes('branches:read'),
		access: policy.enterprise.branches,
		canMerge: mergesBranches(policy),
		/** Starting a review of a branch's preview takes reviews and managing people. */
		canReview: policy.modules.review && policy.people,
		/** Where the Designer opens, for opening a branch's page there. */
		designer: site.shortName ? `https://${site.shortName}.design.webflow.com/` : null,
		admin: isAdmin(access.user)
	};
});

/** The site's branches, most recently changed first. Their status needs branchState. */
export const siteBranches = query(Id, async (siteId) => {
	const { client, wf } = await requireBranches(siteId);
	try {
		const branches = await listBranches(client, wf);
		return branches.sort((a, b) => (b.updatedOn ?? '').localeCompare(a.updatedOn ?? ''));
	} catch (e) {
		explain(e, 'read the site’s branches', 'branches:read');
	}
});

/**
 * Where each page lives on the site, for branch previews. Read once, apart from the branches:
 * pages rarely move, and the branches are read again whenever one changes.
 */
export const branchPagePaths = query(Id, async (siteId) => {
	const { client, wf } = await requireBranches(siteId);
	return pathsOf(await sitePages(client, wf).catch(() => [] as RawPage[]));
});

/**
 * A branch's status worked out by Webflow: ready, behind main, with conflicts, or busy. Null
 * when it's gone; `syncing` while Webflow is still saving recent changes to it.
 */
export const branchState = query(
	v.object({ siteId: Id, branchId: WebflowId }),
	async ({ siteId, branchId }) => {
		const { client, wf } = await requireBranches(siteId);
		try {
			const b = await getBranch(client, wf, branchId);
			return b ? { ...pick(b), syncing: false } : null;
		} catch (e) {
			if (e instanceof WebflowApiError && e.status === 404) return null;
			if (e instanceof WebflowApiError && e.status === 503) {
				return { status: 'unknown' as const, syncing: true };
			}
			explain(e, 'read the site’s branches', 'branches:read');
		}
	}
);

const pick = (b: Branch) => ({
	status: b.status,
	stagingDomain: b.stagingDomain,
	lastPublished: b.lastPublished,
	review: b.review,
	updatedOn: b.updatedOn
});

/** Styles and components both main and the branch changed, to choose which to keep. */
export const branchConflictList = query(
	v.object({ siteId: Id, branchId: WebflowId }),
	async ({ siteId, branchId }) => {
		const { client, wf } = await requireBranches(siteId);
		try {
			return await branchConflicts(client, wf, branchId);
		} catch (e) {
			explain(e, 'read the site’s branches', 'branches:read');
		}
	}
);

/** Static pages that can be branched, and whether each already has a branch. */
export const branchablePages = query(Id, async (siteId) => {
	const { client, wf } = await requireBranches(siteId, 'edit');
	try {
		const [pages, branches] = await Promise.all([sitePages(client, wf), listBranches(client, wf)]);
		const branched = branches.map((b) => b.parentPageId);
		return pages
			.filter(
				(p) =>
					!p.isBranch &&
					!p.archived &&
					!p.collectionId &&
					// Older answers don't say; Webflow refuses the ones it can't branch.
					p.canBranch !== false
			)
			.map((p) => ({
				id: p.id,
				title: p.title || 'Untitled page',
				path: pathOf(p),
				draft: !!p.draft,
				hasBranch: branched.includes(p.id)
			}))
			.sort((a, b) => a.path.localeCompare(b.path));
	} catch (e) {
		explain(e, 'read the site’s pages', 'pages:read');
	}
});

// ------------------------------------------------------------------ changes

export const createBranch = command(
	v.object({ siteId: Id, pageId: WebflowId }),
	async ({ siteId, pageId }) => {
		const { client, wf, user } = await requireBranches(siteId, 'edit');
		const page = await client
			.request<RawPage>('GET', `/pages/${encodeURIComponent(pageId)}`)
			.catch(() => null);
		// A token can reach several sites: only branch this site's pages.
		if (page && page.siteId !== wf) error(404, 'That page is not on this site.');
		try {
			const { taskId } = await startCreate(client, wf, pageId);
			await audit(db(), {
				actorUserId: user.id,
				action: 'branch.create',
				siteId,
				target: pageId,
				data: { page: page?.title ?? null, path: page ? pathOf(page) : null }
			});
			await changed(siteId, user.id);
			return { taskId };
		} catch (e) {
			explain(e, 'make branches', 'branches:create');
		}
	}
);

/** Brings main's changes into the branch, keeping main's or the branch's side of each conflict. */
export const updateBranch = command(
	v.object({ siteId: Id, branchId: WebflowId, resolutions: Resolutions }),
	async ({ siteId, branchId, resolutions }) => {
		const { client, wf, user } = await requireBranches(siteId, 'edit');
		const branch = await current(client, wf, branchId);
		if (isBusy(branch.status)) {
			error(
				409,
				`This branch is ${branch.status === 'merging' ? 'being merged' : 'already updating'}.`
			);
		}
		try {
			const result = await startUpdate(client, wf, branchId, resolutions);
			// Conflicts nobody chose for: someone changed main or the branch since they were shown.
			if ('conflicts' in result) return { taskId: null, conflicts: result.conflicts };
			await audit(db(), {
				actorUserId: user.id,
				action: 'branch.update',
				siteId,
				target: branchId,
				data: { page: branch.pageName, resolved: resolutions.length }
			});
			await changed(siteId, user.id, branchId);
			return { taskId: result.taskId, conflicts: null };
		} catch (e) {
			explain(e, 'update branches', 'branches:update');
		}
	}
);

/** Merges the branch into main. Webflow removes the branch once it's merged. */
export const mergeBranch = command(
	v.object({ siteId: Id, branchId: WebflowId, resolutions: Resolutions }),
	async ({ siteId, branchId, resolutions }) => {
		const { client, wf, user } = await requireBranches(siteId, 'merge');
		const branch = await current(client, wf, branchId);
		if (isBusy(branch.status)) {
			error(
				409,
				`This branch is ${branch.status === 'merging' ? 'already being merged' : 'updating'}.`
			);
		}
		try {
			const result = await startMerge(client, wf, branchId, resolutions);
			if ('conflicts' in result) return { taskId: null, conflicts: result.conflicts };
			await audit(db(), {
				actorUserId: user.id,
				action: 'branch.merge',
				siteId,
				target: branchId,
				data: { page: branch.pageName, resolved: resolutions.length }
			});
			await changed(siteId, user.id, branchId);
			return { taskId: result.taskId, conflicts: null };
		} catch (e) {
			explain(e, 'merge branches', 'branches:merge');
		}
	}
);

/** Publishes the branch's page to its staging domain, to preview it (not the live site). */
export const publishBranch = command(
	v.object({ siteId: Id, branchId: WebflowId }),
	async ({ siteId, branchId }) => {
		const { client, wf, user } = await requireBranches(siteId, 'edit');
		const branch = await current(client, wf, branchId);
		if (!branch.stagingDomain) {
			error(
				409,
				"This branch has no staging domain to publish its preview to. Set one up in Webflow's branch settings."
			);
		}
		try {
			const { taskId } = await startPublish(client, wf, branchId);
			await audit(db(), {
				actorUserId: user.id,
				action: 'branch.publish',
				siteId,
				target: branchId,
				data: { page: branch.pageName, domain: branch.stagingDomain }
			});
			await changed(siteId, user.id, branchId);
			return { taskId };
		} catch (e) {
			explain(e, 'publish branch previews', 'branches:publish');
		}
	}
);

export const deleteBranch = command(
	v.object({ siteId: Id, branchId: WebflowId }),
	async ({ siteId, branchId }) => {
		const { client, wf, user } = await requireBranches(siteId, 'edit');
		const branch = await current(client, wf, branchId);
		if (branch.status === 'merging') error(409, 'This branch is being merged.');
		try {
			const { taskId } = await startDelete(client, wf, branchId);
			await audit(db(), {
				actorUserId: user.id,
				action: 'branch.delete',
				siteId,
				target: branchId,
				data: { page: branch.pageName }
			});
			await changed(siteId, user.id, branchId);
			return { taskId };
		} catch (e) {
			explain(e, 'delete branches', 'branches:delete');
		}
	}
);

/**
 * How a task someone started is getting on. A command, as it's asked again until done; once it's
 * done, everyone with the branches open is told.
 */
export const branchTaskStatus = command(
	v.object({ siteId: Id, taskId: WebflowId }),
	async ({ siteId, taskId }) => {
		const { client, wf, user } = await requireBranches(siteId);
		try {
			const task = await branchTask(client, wf, taskId);
			if (task.status === 'finished' || task.status === 'failed') {
				await changed(siteId, user.id, task.branchId);
			}
			return task;
		} catch (e) {
			explain(e, 'read the site’s branches', 'branches:read');
		}
	}
);
