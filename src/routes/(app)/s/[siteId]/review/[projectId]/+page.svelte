<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import ReviewCanvas from '#lib/components/review/review-canvas.svelte';
	import type { NewThread, ThreadStatus } from '#lib/review/types.js';
	import ShareLinks from '#lib/components/review/share-links.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { RealtimeConnection, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import {
		archiveProject,
		createThread,
		deleteThread,
		listThreads,
		openProject,
		replyToThread,
		updateThread
	} from '#lib/remote/review.remote.js';

	const siteId = $derived(page.params.siteId!);
	const projectId = $derived(page.params.projectId!);
	const project = $derived(openProject({ siteId, projectId }));
	const threads = $derived(listThreads({ siteId, projectId }));

	// The review's own hub: everyone commenting on it, team and guests.
	let hub = $state<RealtimeConnection | null>(null);
	$effect(() => {
		const conn = new RealtimeConnection(`review:${projectId}`, () => {});
		hub = conn;
		return () => conn.close();
	});
	live(
		() => hub,
		() => [topics.reviewThreads(projectId)],
		() => threads.refresh()
	);

	const create = (input: NewThread) => createThread({ siteId, projectId, ...input });
	const reply = (threadId: string, body: string, internal: boolean) =>
		replyToThread({ siteId, projectId, threadId, body, internal });
	const setStatus = (threadId: string, status: ThreadStatus) =>
		updateThread({ siteId, projectId, threadId, status });
	const setVisibility = (threadId: string, visibility: 'public' | 'internal') =>
		updateThread({ siteId, projectId, threadId, visibility });
	const remove = (threadId: string) => deleteThread({ siteId, projectId, threadId });

	let shareOpen = $state(false);
	const p = $derived(project.current);

	async function toggleArchive() {
		if (!p) return;
		try {
			await archiveProject({ siteId, projectId, archived: !p.project.archived });
			await project.refresh();
			toast.success(p.project.archived ? 'Review reopened.' : 'Review archived.');
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}
</script>

<div class="flex h-svh flex-col">
	<PageHeader
		title={p?.project.name ?? 'Review'}
		crumbs={[{ label: 'Review', href: `/s/${siteId}/review` }]}
	>
		{#snippet actions()}
			{#if p?.canManage}
				<Button size="sm" variant="ghost" onclick={toggleArchive}>
					<Icon name={p.project.archived ? 'ArchiveRestoreIcon' : 'ArchiveIcon'} />
					<span class="hidden sm:inline">{p.project.archived ? 'Reopen' : 'Archive'}</span>
				</Button>
				<Button size="sm" onclick={() => (shareOpen = true)}>
					<Icon name="LinkIcon" />Share
				</Button>
			{/if}
		{/snippet}
	</PageHeader>
	{#if project.error}
		<p class="p-4 text-sm text-destructive">{errorMessage(project.error)}</p>
	{:else if !p}
		<div class="flex flex-1 gap-4 p-4">
			<Skeleton class="h-full flex-1" />
			<Skeleton class="hidden h-full w-96 lg:block" />
		</div>
	{:else}
		{#if p.project.archived}
			<p class="border-b bg-muted px-4 py-2 text-xs text-muted-foreground">
				This review is archived: comments are read-only and share links don't open.
			</p>
		{/if}
		{#key p.project.id}
			<ReviewCanvas
				canvas={p.canvas}
				threads={threads.current}
				threadsError={threads.error}
				team
				canComment={p.canComment}
				canDelete={p.canManage}
				{create}
				{reply}
				{setStatus}
				{setVisibility}
				{remove}
			/>
		{/key}
	{/if}
</div>

{#if p?.canManage}
	<ShareLinks bind:open={shareOpen} {siteId} {projectId} />
{/if}
