// Page branches of Enterprise sites (Webflow beta): detecting them, their status and conflicts,
// the tasks that change them against the mock, and who may see, change and merge them.
import { describe, expect, it } from 'vitest';
import * as schema from '../../src/lib/server/db/schema';
import { WebflowApiError, createWebflowClient } from '../../src/lib/server/webflow/client';
import { createMockWebflow } from '../mock-webflow/mock';
import { buildMockCms } from '../mock-webflow/cms';
import { database } from './cms-fixture';
import { NOT_ENTERPRISE } from '../../src/lib/enterprise';
import { readEnterprise } from '../../src/lib/server/enterprise/webflow';
import {
	branchConflicts,
	branchTask,
	createBranch,
	deleteBranch,
	getBranch,
	listBranches,
	mergeBranch,
	publishBranch,
	toConflict,
	updateBranch
} from '../../src/lib/server/enterprise/branches';
import { enterpriseSummary } from '../../src/lib/server/sites';
import {
	mergePolicies,
	mergesBranches,
	normalizePolicy,
	presetPolicy,
	seesBranches,
	seesEnterprise
} from '../../src/lib/permissions/policy';
import {
	conflictKey,
	isBusy,
	previewUrl,
	resolutionsFor,
	type ConflictResolution
} from '../../src/lib/webflow-branches';

const ACME = '6407f0b1a6d5cba5bd2a1e83';
const GLOBEX = '6407f0b1a6d5cba5bd2a1e84';
const BRANCH_SCOPES = [
	'sites:read',
	'pages:read',
	'site_config:read',
	'branches:read',
	'branches:create',
	'branches:update',
	'branches:merge',
	'branches:publish',
	'branches:delete'
];
const TASK_MS = 1000;

function setup(scopes = BRANCH_SCOPES) {
	const clock = { t: Date.parse('2026-12-02T10:00:00.000Z') };
	const mock = createMockWebflow({
		cms: buildMockCms([ACME, GLOBEX]),
		now: () => clock.t,
		branchTaskMs: TASK_MS,
		sites: [
			{ id: ACME, displayName: 'Acme', shortName: 'acme', workspaceId: 'ws1', enterprise: {} },
			{ id: GLOBEX, displayName: 'Globex', shortName: 'globex', workspaceId: 'ws1' }
		],
		tokens: { t: { scopes, siteIds: [ACME, GLOBEX], rateLimit: 10_000 } }
	});
	const client = createWebflowClient({
		token: 't',
		baseUrl: 'https://mock.webflow.test/v2',
		fetch: mock.fetch as typeof fetch
	});
	/** Lets the mock's tasks finish. */
	const later = () => (clock.t += TASK_MS + 1);
	return { mock, client, clock, later };
}

async function sites() {
	const { db } = database();
	for (const [id, wf] of [
		['acme', ACME],
		['globex', GLOBEX]
	]) {
		await db.insert(schema.sites).values({
			id,
			webflowSiteId: wf,
			name: id,
			tokenCiphertext: 'x',
			tokenFingerprint: id,
			scopes: []
		});
	}
	return db;
}

const byName = async (client: ReturnType<typeof setup>['client'], name: string) => {
	const b = (await listBranches(client, ACME)).find((x) => x.pageName === name);
	if (!b) throw new Error(`no branch of ${name}`);
	return b;
};

async function failure(p: Promise<unknown>): Promise<WebflowApiError> {
	try {
		await p;
	} catch (e) {
		if (e instanceof WebflowApiError) return e;
		throw e;
	}
	throw new Error('expected Webflow to refuse');
}

describe('detecting page branches', () => {
	it('finds them on Enterprise sites when the token can read them', async () => {
		const db = await sites();
		const { client } = setup();
		const acme = await readEnterprise(db, 'acme', client, ACME);
		expect(acme.branches).toBe(true);
		expect(acme.missingScopes).not.toContain('branches:read');
		expect((await readEnterprise(db, 'globex', client, GLOBEX)).branches).toBe(false);
	});

	it('names the missing scope when the token was made without it', async () => {
		const db = await sites();
		const { client } = setup(['sites:read', 'site_config:read']);
		const acme = await readEnterprise(db, 'acme', client, ACME);
		expect(acme.branches).toBe(false);
		expect(acme.missingScopes).toContain('branches:read');
	});
});

describe('branches against the mock', () => {
	it('lists them without their status, which each branch reads on its own', async () => {
		const { client } = setup();
		const list = await listBranches(client, ACME, {});
		expect(list.map((b) => b.pageName).sort()).toEqual(['About', 'Home', 'Pricing']);
		expect(list.every((b) => b.status === 'unknown')).toBe(true);
		const status = async (name: string) =>
			(await getBranch(client, ACME, (await byName(client, name)).id))?.status;
		expect(await status('Pricing')).toBe('ready');
		expect(await status('About')).toBe('needs_update');
		expect(await status('Home')).toBe('has_conflicts');
	});

	it('names who changed each conflict', async () => {
		const { client } = setup();
		const home = await byName(client, 'Home');
		const conflicts = await branchConflicts(client, ACME, home.id);
		expect(conflicts.map((c) => [c.type, c.name, c.updatedBy])).toEqual([
			['style', 'Button Primary', 'Chloe Diaz'],
			['style', 'Body (All Pages)', 'Dev Shah'],
			['component', 'Navbar', 'Chloe Diaz']
		]);
		expect(toConflict({ id: 'x', type: 'interaction' })).toBeNull();
		expect(toConflict({ id: 'x', type: 'style', updatedBy: { username: 'zed' } })).toMatchObject({
			name: 'x',
			updatedBy: 'zed'
		});
	});

	it('makes a branch of a page as a task, one per page', async () => {
		const { client, later, mock } = setup();
		const careers = [...mock.branches.branches.get(ACME)!].length;
		expect(careers).toBe(3);
		const pages = await client.request<{
			pages: { id: string; slug: string; canBranch: boolean }[];
		}>('GET', `/sites/${ACME}/pages`);
		const blog = pages.pages.find((p) => p.slug === 'blog')!;
		expect(blog.canBranch).toBe(true);
		const { taskId } = await createBranch(client, ACME, blog.id);
		const queued = await branchTask(client, ACME, taskId);
		expect(queued).toMatchObject({ status: 'queued', type: 'branch_create', branchId: null });
		// Another one for the same page is refused while the first is made, and after.
		expect((await failure(createBranch(client, ACME, blog.id))).message).toMatch(
			/one active branch/i
		);
		later();
		const done = await branchTask(client, ACME, taskId);
		expect(done.status).toBe('finished');
		expect(done.branchId).toBeTruthy();
		const made = await getBranch(client, ACME, done.branchId!);
		expect(made).toMatchObject({ pageName: 'Blog', status: 'ready' });
		expect((await failure(createBranch(client, ACME, blog.id))).message).toMatch(
			/one active branch/i
		);
		// Collection templates can't be branched.
		const template = pages.pages.find((p) => !p.canBranch)!;
		expect((await failure(createBranch(client, ACME, template.id))).status).toBe(400);
	});

	it('updates with main, needing a choice for every conflict', async () => {
		const { client, later } = setup();
		const home = await byName(client, 'Home');
		const conflicts = await branchConflicts(client, ACME, home.id);
		// None chosen: Webflow lists them.
		const none = await updateBranch(client, ACME, home.id, []);
		expect('conflicts' in none && none.conflicts).toHaveLength(3);
		// Some chosen: Webflow lists the rest, and the whole list is read again to choose from.
		const some = await updateBranch(client, ACME, home.id, [
			{ id: conflicts[0].id, type: conflicts[0].type, resolution: 'main' }
		]);
		expect('conflicts' in some && some.conflicts.map((c) => c.name)).toEqual([
			'Button Primary',
			'Body (All Pages)',
			'Navbar'
		]);
		const all: ConflictResolution[] = conflicts.map((c) => ({
			id: c.id,
			type: c.type,
			resolution: 'branch'
		}));
		const started = await updateBranch(client, ACME, home.id, all);
		expect('taskId' in started).toBe(true);
		expect((await getBranch(client, ACME, home.id))?.status).toBe('updating');
		// A second update or a merge waits for it.
		expect((await failure(updateBranch(client, ACME, home.id, all))).code).toBe(
			'branch_update_in_progress'
		);
		later();
		expect((await getBranch(client, ACME, home.id))?.status).toBe('ready');
		expect(await branchConflicts(client, ACME, home.id)).toEqual([]);
		// Behind main without conflicts: nothing to choose.
		const about = await byName(client, 'About');
		expect('taskId' in (await updateBranch(client, ACME, about.id, []))).toBe(true);
	});

	it('merges a branch into main, which removes it', async () => {
		const { client, later, mock } = setup();
		const home = await byName(client, 'Home');
		// With conflicts and no choices, Webflow refuses with the list (409).
		const blocked = await mergeBranch(client, ACME, home.id, []);
		expect('conflicts' in blocked && blocked.conflicts).toHaveLength(3);

		const pricing = await byName(client, 'Pricing');
		const merged = await mergeBranch(client, ACME, pricing.id, []);
		if (!('taskId' in merged)) throw new Error('expected a task');
		expect((await getBranch(client, ACME, pricing.id))?.status).toBe('merging');
		expect(isBusy('merging')).toBe(true);
		expect((await failure(mergeBranch(client, ACME, pricing.id, []))).code).toBe(
			'branch_merge_in_progress'
		);
		expect((await failure(deleteBranch(client, ACME, pricing.id))).code).toBe(
			'branch_merge_in_progress'
		);
		later();
		expect((await branchTask(client, ACME, merged.taskId)).status).toBe('finished');
		expect((await failure(getBranch(client, ACME, pricing.id))).code).toBe('branch_not_found');
		expect((await listBranches(client, ACME)).map((b) => b.pageName).sort()).toEqual([
			'About',
			'Home'
		]);
		// Main changed: every branch is behind it now.
		mock.branches.touchMain(ACME, { name: 'Footer', type: 'component' });
		const about = await byName(client, 'About');
		expect((await getBranch(client, ACME, about.id))?.status).toBe('has_conflicts');
	});

	it('publishes a preview to the staging domain, when there is one', async () => {
		const { client, later, clock } = setup();
		const about = await byName(client, 'About');
		const refused = await failure(publishBranch(client, ACME, about.id));
		expect(refused.status).toBe(409);
		expect(refused.message).toMatch(/staging domain/i);

		const home = await byName(client, 'Home');
		expect(home.stagingDomain).toBe('home-redesign.acme.webflow.io');
		expect(home.lastPublished).toBeNull();
		const { taskId, stagingDomain } = await publishBranch(client, ACME, home.id);
		expect(stagingDomain).toBe('home-redesign.acme.webflow.io');
		later();
		expect((await branchTask(client, ACME, taskId)).type).toBe('branch_publish');
		expect((await getBranch(client, ACME, home.id))?.lastPublished).toBe(
			new Date(clock.t - TASK_MS - 1).toISOString()
		);
	});

	it('deletes a branch as a task', async () => {
		const { client, later } = setup();
		const about = await byName(client, 'About');
		const { taskId } = await deleteBranch(client, ACME, about.id);
		expect((await getBranch(client, ACME, about.id))?.pageName).toBe('About');
		later();
		expect((await branchTask(client, ACME, taskId)).status).toBe('finished');
		expect((await failure(getBranch(client, ACME, about.id))).status).toBe(404);
		expect((await failure(branchTask(client, ACME, 'nope000000'))).code).toBe(
			'branch_task_not_found'
		);
	});

	it('needs the scope for each change', async () => {
		const { client } = setup(['sites:read', 'branches:read']);
		const home = await byName(client, 'Home');
		const refused = await failure(deleteBranch(client, ACME, home.id));
		expect(refused).toMatchObject({ status: 403, code: 'missing_scopes' });
		expect(refused.message).toMatch(/branches:delete/);
		// Outside Enterprise, Webflow says it's not available there.
		expect((await failure(listBranches(client, GLOBEX))).status).toBe(403);
	});
});

describe('who sees and merges branches', () => {
	it('gives presets their rights', () => {
		expect(seesBranches(presetPolicy('manager'))).toBe(true);
		expect(mergesBranches(presetPolicy('manager'))).toBe(true);
		expect(presetPolicy('editor').enterprise.branches).toBe('view');
		expect(mergesBranches(presetPolicy('editor'))).toBe(false);
		expect(seesBranches(presetPolicy('author'))).toBe(false);
		expect(seesBranches(presetPolicy('reviewer'))).toBe(false);
		// Branches alone are enough to show Enterprise features.
		const only = {
			...presetPolicy('author'),
			enterprise: { ...presetPolicy('author').enterprise, branches: 'view' as const }
		};
		expect(seesEnterprise(only)).toBe(true);
		// The merge right needs the branches to be seen.
		const hidden = {
			...presetPolicy('manager'),
			enterprise: { ...presetPolicy('manager').enterprise, branches: 'none' as const }
		};
		expect(mergesBranches(hidden)).toBe(false);
		// Nor does it add up with another role's sight of them: neither role could merge alone.
		expect(mergePolicies([hidden, presetPolicy('viewer')]).enterprise).toMatchObject({
			branches: 'view',
			mergeBranches: false
		});
	});

	it("gives roles saved before branches their preset's", () => {
		const old = { ...presetPolicy('manager') } as Partial<ReturnType<typeof presetPolicy>>;
		const enterprise = { redirects: 'view', indexing: 'view', activity: true, members: 'view' };
		expect(normalizePolicy({ ...old, enterprise }, 'manager').enterprise).toEqual({
			...enterprise,
			branches: 'edit',
			mergeBranches: true
		});
		expect(normalizePolicy({ ...old, enterprise }, 'viewer').enterprise).toMatchObject({
			branches: 'view',
			mergeBranches: false
		});
	});

	it('shows the sidebar entry when the site has branches, or the token can’t tell', () => {
		const on = { ...NOT_ENTERPRISE, enterprise: true };
		const editor = presetPolicy('editor');
		expect(enterpriseSummary({ ...on, branches: true }, editor)?.branches).toBe('view');
		expect(enterpriseSummary(on, editor)?.branches).toBe('none');
		expect(enterpriseSummary({ ...on, missingScopes: ['branches:read'] }, editor)?.branches).toBe(
			'view'
		);
		// A role with only branches still gets the entry.
		const author = presetPolicy('author');
		author.enterprise.branches = 'edit';
		expect(enterpriseSummary({ ...on, branches: true }, author)?.branches).toBe('edit');
		expect(enterpriseSummary({ ...NOT_ENTERPRISE, branches: true }, author)).toBeNull();
	});
});

describe('branch helpers', () => {
	it('builds the preview address on the staging domain', () => {
		expect(previewUrl({ stagingDomain: 'home.acme.webflow.io', path: '/about' })).toBe(
			'https://home.acme.webflow.io/about'
		);
		expect(previewUrl({ stagingDomain: 'https://home.acme.webflow.io/', path: null })).toBe(
			'https://home.acme.webflow.io/'
		);
		expect(previewUrl({ stagingDomain: null, path: '/about' })).toBeNull();
		expect(previewUrl({ stagingDomain: 'evil.example/"><script>', path: '/' })).toBeNull();
		expect(previewUrl({ stagingDomain: 'home.acme.webflow.io', path: '//evil.example' })).toBe(
			'https://home.acme.webflow.io//evil.example'
		);
	});

	it('needs a choice for every conflict', () => {
		const conflicts = [
			{ id: 'a', name: 'A', type: 'style' as const, updatedAt: null, updatedBy: null },
			{ id: 'a', name: 'A', type: 'component' as const, updatedAt: null, updatedBy: null }
		];
		expect(resolutionsFor(conflicts, { 'style:a': 'main' })).toBeNull();
		expect(
			resolutionsFor(conflicts, { [conflictKey(conflicts[0])]: 'main', 'component:a': 'branch' })
		).toEqual([
			{ id: 'a', type: 'style', resolution: 'main' },
			{ id: 'a', type: 'component', resolution: 'branch' }
		]);
		expect(resolutionsFor([], {})).toEqual([]);
	});
});
