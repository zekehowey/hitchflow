<!--
	Page branches of an Enterprise site (Webflow beta): copies of pages that designers change in
	Webflow without touching the live design. From here people with the right make branches of
	pages, keep them up to date with main, publish previews to staging, start reviews of them and
	merge them back. Webflow does each of these as a task; the ones started here are followed until
	they finish, and everyone with the page open sees the result.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import BranchCard from '#lib/components/branches/branch-card.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import {
		branchPagePaths,
		branchState,
		branchTaskStatus,
		branchablePages,
		branchesOverview,
		createBranch,
		siteBranches
	} from '#lib/remote/branches.remote.js';
	import { TASK_TEXT, type Branch, type BranchTaskType } from '#lib/webflow-branches.js';

	const siteId = $derived(page.params.siteId!);
	const overviewQ = $derived(branchesOverview(siteId));
	const o = $derived(overviewQ.current);
	const ready = $derived(!!o?.enterprise && o.available);
	const listQ = $derived(ready ? siteBranches(siteId) : null);
	const pathsQ = $derived(ready ? branchPagePaths(siteId) : null);
	const branches = $derived(
		listQ?.current?.map((b) => ({
			...b,
			path: (b.parentPageId && pathsQ?.current?.[b.parentPageId]) || null
		})) ?? null
	);
	const canEdit = $derived(o?.access === 'edit');

	// ------------------------------------------------------------ tasks started here

	interface Running {
		taskId: string;
		type: BranchTaskType;
		branchId: string | null;
		pageName: string;
	}
	let running = $state<Running[]>([]);
	let stopped = false;
	onDestroy(() => (stopped = true));
	const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

	/** Follows a task until Webflow finishes it, then says how it went. */
	async function follow(task: Running) {
		running = [...running, task];
		const text = TASK_TEXT[task.type];
		let failures = 0;
		try {
			for (let i = 0; i < 240 && !stopped; i++) {
				await pause(i < 10 ? 1000 : 3000);
				if (stopped) return;
				let status;
				try {
					status = await branchTaskStatus({ siteId, taskId: task.taskId });
					failures = 0;
				} catch (e) {
					if (++failures >= 5) {
						toast.error(`${text.failed}: ${errorMessage(e)}`);
						return;
					}
					continue;
				}
				if (status.status === 'finished') {
					toast.success(`${text.done}: ${task.pageName}`);
					return;
				}
				if (status.status === 'failed') {
					toast.error(`${text.failed}: ${status.error ?? 'Webflow couldn’t finish it.'}`);
					return;
				}
			}
			if (!stopped) toast.info(`${text.running} is taking a while. It carries on in Webflow.`);
		} finally {
			running = running.filter((t) => t.taskId !== task.taskId);
			refresh(task.branchId);
		}
	}

	/** Reads the list again, and the branch that changed (each is a request to Webflow). */
	function refresh(branchId: string | null) {
		void listQ?.refresh().catch(() => {});
		if (branchId)
			void branchState({ siteId, branchId })
				.refresh()
				.catch(() => {});
	}

	const runningOn = (id: string) => running.find((t) => t.branchId === id)?.type ?? null;
	const creating = $derived(running.filter((t) => t.type === 'branch_create'));

	// Someone else's change here refreshes the list and the branch it was made to.
	const realtime = getRealtime();
	$effect(() => {
		const conn = realtime.site;
		const base = topics.branches(siteId);
		if (!conn) return;
		return conn.subscribe([base], (list) => {
			const ids = list.filter((t) => t.startsWith(`${base}:`)).map((t) => t.slice(base.length + 1));
			if (!ids.length) refresh(null);
			for (const id of ids) refresh(id);
		});
	});

	// ------------------------------------------------------------ making a branch

	let making = $state(false);
	const pagesQ = $derived(making ? branchablePages(siteId) : null);
	const pages = $derived(pagesQ?.current ?? null);
	let pageId = $state('');
	let saving = $state(false);
	const chosenPage = $derived(pages?.find((p) => p.id === pageId) ?? null);

	async function make(event: SubmitEvent) {
		event.preventDefault();
		// Closing the dialog lets go of the page list, so keep the page chosen.
		const target = chosenPage;
		if (!target || target.hasBranch) return;
		saving = true;
		try {
			const { taskId } = await createBranch({ siteId, pageId: target.id });
			making = false;
			pageId = '';
			void follow({ taskId, type: 'branch_create', branchId: null, pageName: target.title });
		} catch (e) {
			toast.error(errorMessage(e));
			void pagesQ?.refresh();
		} finally {
			saving = false;
		}
	}

	function started(taskId: string, type: BranchTaskType, b: Branch) {
		void follow({ taskId, type, branchId: b.id, pageName: b.pageName });
	}

	const reconnect = $derived(
		o?.admin ? 'Reconnect it from Sites with' : 'Ask an admin to reconnect it with'
	);
</script>

<PageHeader
	title="Branches"
	description="Copies of pages designers change in Webflow without touching the live site, previewed on staging and merged when they’re ready."
>
	{#snippet actions()}
		{#if ready && canEdit}
			<Button size="sm" onclick={() => (making = true)}><Icon name="PlusIcon" />New branch</Button>
		{/if}
	{/snippet}
</PageHeader>

<div class="flex flex-col gap-4 p-4 md:p-6">
	{#if overviewQ.error}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="GitBranchIcon" /></Empty.Media>
				<Empty.Title>Branches unavailable</Empty.Title>
				<Empty.Description>{errorMessage(overviewQ.error)}</Empty.Description>
			</Empty.Header>
			<Empty.Content>
				<Button variant="outline" size="sm" onclick={() => void overviewQ.refresh()}>
					Try again
				</Button>
			</Empty.Content>
		</Empty.Root>
	{:else if !o}
		<Skeleton class="h-40 w-full rounded-xl" />
		<Skeleton class="h-40 w-full rounded-xl" />
	{:else if !o.enterprise}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="GitBranchIcon" /></Empty.Media>
				<Empty.Title>Not an Enterprise site</Empty.Title>
				<Empty.Description>
					Page branching is part of Webflow Enterprise. For this site, design changes happen
					directly in Webflow.
				</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else if !o.available}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="GitBranchIcon" /></Empty.Media>
				<Empty.Title>Branches unavailable</Empty.Title>
				<Empty.Description>
					{o.missingScope
						? `This site's Webflow token can't read its branches. ${reconnect} the branches scopes (branches:read, and branches:create, :update, :merge, :publish and :delete to change them).`
						: "This site's Webflow workspace doesn't have page branching, which is in beta for Enterprise workspaces."}
				</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else if listQ?.error}
		<div class="flex flex-col items-start gap-2 text-sm" role="alert">
			<p class="text-destructive">{errorMessage(listQ.error)}</p>
			<Button size="sm" variant="outline" onclick={() => void listQ?.refresh()}>Try again</Button>
		</div>
	{:else if !branches}
		<Skeleton class="h-40 w-full rounded-xl" />
		<Skeleton class="h-40 w-full rounded-xl" />
	{:else}
		{#each creating as t (t.taskId)}
			<Card.Root class="gap-2" aria-busy="true">
				<Card.Header>
					<Card.Title class="flex items-center gap-2">
						<Spinner class="size-4" />{t.pageName}
					</Card.Title>
					<Card.Description>Creating the branch in Webflow…</Card.Description>
				</Card.Header>
			</Card.Root>
		{/each}
		{#each branches as b (b.id)}
			<BranchCard
				{siteId}
				branch={b}
				{canEdit}
				canMerge={o.canMerge}
				canReview={o.canReview}
				designer={o.designer}
				running={runningOn(b.id)}
				onstarted={started}
				ongone={() => void listQ?.refresh()}
			/>
		{:else}
			{#if !creating.length}
				<Empty.Root class="border">
					<Empty.Header>
						<Empty.Media variant="icon"><Icon name="GitBranchIcon" /></Empty.Media>
						<Empty.Title>No branches</Empty.Title>
						<Empty.Description>
							{canEdit
								? 'Make a branch of a page to redesign it in Webflow while the live page stays as it is.'
								: 'Nobody is working on a branch of a page right now.'}
						</Empty.Description>
					</Empty.Header>
					{#if canEdit}
						<Empty.Content>
							<Button size="sm" onclick={() => (making = true)}>
								<Icon name="PlusIcon" />New branch
							</Button>
						</Empty.Content>
					{/if}
				</Empty.Root>
			{/if}
		{/each}
	{/if}
</div>

<Dialog.Root bind:open={making}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>New branch</Dialog.Title>
			<Dialog.Description>
				Webflow copies the page into a branch. Designers change it there, and the live page stays as
				it is until the branch is merged and the site published.
			</Dialog.Description>
		</Dialog.Header>
		<form class="grid gap-4" onsubmit={make}>
			<Field.Field>
				<Field.Label for="branch-page">Page</Field.Label>
				{#if pagesQ?.error}
					<p class="text-sm text-destructive" role="alert">{errorMessage(pagesQ.error)}</p>
				{:else if !pages}
					<Skeleton class="h-9 w-full" />
				{:else}
					<NativeSelect.Root id="branch-page" bind:value={pageId} required>
						<NativeSelect.Option value="" disabled>Choose a page</NativeSelect.Option>
						{#each pages as p (p.id)}
							<NativeSelect.Option value={p.id} disabled={p.hasBranch}>
								{p.title} ({p.path}){p.hasBranch ? ' · has a branch' : ''}
							</NativeSelect.Option>
						{/each}
					</NativeSelect.Root>
					<Field.Description>
						A page can have one branch at a time. Collection templates can’t be branched.
					</Field.Description>
				{/if}
			</Field.Field>
			<Dialog.Footer>
				<Button variant="outline" type="button" onclick={() => (making = false)}>Cancel</Button>
				<Button type="submit" disabled={saving || !chosenPage || chosenPage.hasBranch}>
					{#if saving}<Spinner />{:else}<Icon name="GitBranchIcon" />{/if}
					Make branch
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
