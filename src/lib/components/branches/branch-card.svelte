<!--
	One page branch: whether it's ready to merge, behind main or has conflicts (worked out by
	Webflow for this branch alone), its preview on the staging domain, and what the person may do
	with it. While Webflow is updating or merging it, the state is read again until it's done.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import ResolveDialog from './resolve-dialog.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { clock, formatDateTime, timeAgo } from '#lib/time.js';
	import { branchState, deleteBranch, publishBranch } from '#lib/remote/branches.remote.js';
	import { createProject } from '#lib/remote/review.remote.js';
	import {
		BRANCH_STATUS,
		TASK_TEXT,
		isBusy,
		previewUrl,
		type Branch,
		type BranchTaskType
	} from '#lib/webflow-branches.js';

	let {
		siteId,
		branch,
		canEdit,
		canMerge,
		canReview,
		designer,
		running,
		onstarted,
		ongone
	}: {
		siteId: string;
		branch: Branch;
		canEdit: boolean;
		canMerge: boolean;
		canReview: boolean;
		/** The site's Designer, to open the branch's page in. */
		designer: string | null;
		/** A task this person started on the branch that hasn't finished. */
		running: BranchTaskType | null;
		onstarted: (taskId: string, type: BranchTaskType, branch: Branch) => void;
		/** It was merged or deleted (by someone else, or in Webflow). */
		ongone: () => void;
	} = $props();

	const stateQ = $derived(branchState({ siteId, branchId: branch.id }));
	const detail = $derived(stateQ.current);
	const live = $derived(detail ? { ...branch, ...detail } : branch);
	const status = $derived(
		running === 'branch_merge' ? 'merging' : running === 'branch_update' ? 'updating' : live.status
	);
	const info = $derived(BRANCH_STATUS[status]);
	const busy = $derived(isBusy(status) || !!running);
	const preview = $derived(live.lastPublished ? previewUrl(live) : null);
	const gone = $derived(detail === null);

	let action = $state<'update' | 'merge' | null>(null);
	let working = $state<'publish' | 'delete' | 'review' | null>(null);

	// Someone else's update or merge: look again until Webflow is done with it.
	$effect(() => {
		if (!isBusy(live.status) || running) return;
		const timer = setInterval(() => void stateQ.refresh(), 4000);
		return () => clearInterval(timer);
	});
	$effect(() => {
		if (gone) ongone();
	});

	const toneClass: Record<string, string> = {
		ok: 'bg-emerald-500',
		warn: 'bg-amber-500',
		bad: 'bg-destructive',
		busy: 'bg-primary',
		muted: 'bg-muted-foreground'
	};

	function started(taskId: string, type: BranchTaskType) {
		onstarted(taskId, type, branch);
	}

	async function publishPreview() {
		working = 'publish';
		try {
			const { taskId } = await publishBranch({ siteId, branchId: branch.id });
			started(taskId, 'branch_publish');
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			working = null;
		}
	}

	async function remove() {
		if (
			!confirm(
				`Delete the branch of “${branch.pageName}”? Changes made in it that weren’t merged are lost.`
			)
		) {
			return;
		}
		working = 'delete';
		try {
			const { taskId } = await deleteBranch({ siteId, branchId: branch.id });
			started(taskId, 'branch_delete');
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			working = null;
		}
	}

	/** A review of the branch's preview, for people to comment on it before it's merged. */
	async function review() {
		if (!preview) return;
		working = 'review';
		try {
			const { id } = await createProject({
				siteId,
				name: `Branch: ${branch.pageName}`,
				baseUrl: preview
			});
			await goto(`/s/${siteId}/review/${id}`);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			working = null;
		}
	}
</script>

<Card.Root class="gap-3" aria-busy={busy}>
	<Card.Header>
		<Card.Title class="flex flex-wrap items-center gap-2">
			<Icon name="GitBranchIcon" class="size-4 text-muted-foreground" />
			<span class="break-words">{branch.pageName}</span>
			{#if branch.path}
				<span class="font-mono text-xs font-normal text-muted-foreground">{branch.path}</span>
			{/if}
		</Card.Title>
		<Card.Action>
			{#if gone}
				<Badge variant="outline">Gone</Badge>
			{:else if stateQ.error && !detail}
				<Badge variant="outline">Status unknown</Badge>
			{:else if !detail && !running}
				<Skeleton class="h-5 w-24" />
			{:else}
				<Badge variant="outline" title={info.description}>
					{#if info.tone === 'busy'}<Spinner class="size-3" />{:else}<span
							class="size-2 rounded-full {toneClass[info.tone]}"
							aria-hidden="true"
						></span>{/if}
					{info.label}
				</Badge>
			{/if}
		</Card.Action>
	</Card.Header>
	<Card.Content class="grid gap-3 text-sm">
		{#if gone}
			<p class="text-muted-foreground">This branch was merged or deleted, here or in Webflow.</p>
		{:else}
			<p class="text-muted-foreground">
				{#if running}
					<Spinner class="me-1 inline size-3.5 align-text-bottom" />{TASK_TEXT[running].running}…
				{:else if detail?.syncing}
					Webflow is still saving recent changes to this branch.
				{:else if detail}
					{info.description}
				{/if}
			</p>
			<dl
				class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs text-muted-foreground sm:gap-x-6"
			>
				{#if live.updatedOn}
					<dt>Changed</dt>
					<dd>
						<time datetime={live.updatedOn} title={formatDateTime(live.updatedOn)}>
							{timeAgo(live.updatedOn, clock.now)}
						</time>
					</dd>
				{/if}
				<dt>Preview</dt>
				<dd class="min-w-0 break-words">
					{#if preview}
						<a
							class="break-all text-foreground underline underline-offset-2"
							href={preview}
							target="_blank"
							rel="noopener noreferrer"
						>
							{live.stagingDomain}
						</a>
						{#if live.lastPublished}
							· published <time
								datetime={live.lastPublished}
								title={formatDateTime(live.lastPublished)}
							>
								{timeAgo(live.lastPublished, clock.now)}
							</time>
						{/if}
					{:else if live.stagingDomain}
						Not published yet to {live.stagingDomain}
					{:else}
						No staging domain set up in Webflow
					{/if}
				</dd>
				{#if live.review}
					<dt>Review</dt>
					<dd>In review in Webflow</dd>
				{/if}
			</dl>
		{/if}
	</Card.Content>
	{#if !gone}
		<Card.Footer class="flex flex-wrap gap-2">
			{#if canMerge}
				<Button size="sm" disabled={busy || !detail} onclick={() => (action = 'merge')}>
					<Icon name="GitMergeIcon" />Merge into main
				</Button>
			{/if}
			{#if canEdit && (status === 'needs_update' || status === 'has_conflicts')}
				<Button size="sm" variant="outline" disabled={busy} onclick={() => (action = 'update')}>
					<Icon name="RefreshCwIcon" />Update with main
				</Button>
			{/if}
			{#if canEdit && live.stagingDomain}
				<Button
					size="sm"
					variant="outline"
					disabled={busy || working !== null}
					onclick={publishPreview}
				>
					{#if working === 'publish'}<Spinner />{:else}<Icon name="UploadIcon" />{/if}
					Publish preview
				</Button>
			{/if}
			{#if canReview && preview}
				<Button size="sm" variant="outline" disabled={working !== null} onclick={review}>
					{#if working === 'review'}<Spinner />{:else}<Icon name="MessageSquareIcon" />{/if}
					Start a review
				</Button>
			{/if}
			{#if designer}
				<Button
					size="sm"
					variant="ghost"
					href="{designer}?pageId={encodeURIComponent(branch.pageId)}"
					target="_blank"
					rel="noopener noreferrer"
				>
					<Icon name="ExternalLinkIcon" />Open in Webflow
				</Button>
			{/if}
			{#if canEdit}
				<Button
					size="sm"
					variant="ghost"
					class="text-destructive sm:ms-auto"
					disabled={busy || working !== null}
					onclick={remove}
					aria-label="Delete the branch of {branch.pageName}"
				>
					{#if working === 'delete'}<Spinner />{:else}<Icon name="Trash2Icon" />{/if}
					Delete
				</Button>
			{/if}
		</Card.Footer>
	{/if}
</Card.Root>

<ResolveDialog {siteId} {branch} bind:action onstarted={started} />
