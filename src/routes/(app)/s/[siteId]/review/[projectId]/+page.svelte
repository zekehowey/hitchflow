<script lang="ts">
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import ReviewCanvas from '#lib/components/review/review-canvas.svelte';
	import type { CanvasThread, CommentExtras, NewThread, ThreadPatch } from '#lib/review/types.js';
	import { uploadAttachment, uploadReviewFile, uploadScreenshot } from '#lib/review/upload.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import ShareLinks from '#lib/components/review/share-links.svelte';
	import CmsPageLink from '#lib/components/review/cms-page-link.svelte';
	import SuggestionApply from '#lib/components/review/suggestion-apply.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { RealtimeConnection, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import {
		archiveProject,
		closeRound,
		createThread,
		deleteThread,
		listThreads,
		openProject,
		projectFiles,
		removeReviewFile,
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

	// A `files` review: its images and PDFs.
	const isFiles = $derived(project.current?.project.kind === 'files');
	const files = $derived(isFiles ? projectFiles({ siteId, projectId }) : null);
	live(
		() => hub,
		() => (isFiles ? [topics.reviewFiles(projectId)] : []),
		() => files?.refresh()
	);
	async function addFiles(list: File[]) {
		const added = [];
		for (const file of list) added.push(await uploadReviewFile(projectId, file));
		await files?.refresh();
		return added;
	}
	const removeFile = (fileId: string) => removeReviewFile({ siteId, projectId, fileId });

	const create = (input: NewThread) => createThread({ siteId, projectId, ...input });
	const reply = (threadId: string, body: string, internal: boolean, extras: CommentExtras) =>
		replyToThread({ siteId, projectId, threadId, body, internal, ...extras });
	const update = (threadId: string, patch: ThreadPatch) =>
		updateThread({ siteId, projectId, threadId, ...patch });
	const remove = (threadId: string) => deleteThread({ siteId, projectId, threadId });
	const upload = (file: File) => uploadAttachment({ projectId }, file);
	const uploadShot = (threadId: string, image: Blob) =>
		uploadScreenshot({ projectId }, threadId, image);

	let roundOpen = $state(false);
	let roundName = $state('');
	async function finishRound(event: SubmitEvent) {
		event.preventDefault();
		try {
			const { round } = await closeRound({ siteId, projectId, name: roundName || undefined });
			roundOpen = false;
			roundName = '';
			toast.success(`Round ${round} started. Open comments came along.`);
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}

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
			{#if p}
				<Badge variant="outline" class="hidden sm:inline-flex">Round {p.round}</Badge>
				<Button size="sm" variant="ghost" href="/s/{siteId}/review/{projectId}/inbox">
					<Icon name="InboxIcon" /><span class="hidden sm:inline">Inbox</span>
				</Button>
			{/if}
			{#if p?.canManage && !p.project.archived}
				<Button size="sm" variant="ghost" onclick={() => (roundOpen = true)}>
					<Icon name="RotateCcwIcon" /><span class="hidden sm:inline">Close round</span>
				</Button>
			{/if}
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
	{:else if !p || (isFiles && !files?.current)}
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
			{#if isFiles}
				<ReviewCanvas
					canvas={p.canvas}
					threads={threads.current}
					threadsError={threads.error}
					team
					canComment={p.canComment}
					canDelete={p.canManage}
					people={p.people}
					round={p.round}
					rounds={p.rounds}
					initialThread={page.url.searchParams.get('thread')}
					files={files?.current ?? []}
					addFiles={p.canManage && !p.project.archived ? addFiles : undefined}
					removeFile={p.canManage && !p.project.archived ? removeFile : undefined}
					{upload}
					{uploadShot}
					{create}
					{reply}
					{update}
					{remove}
				/>
			{:else}
				<ReviewCanvas
					canvas={p.canvas}
					threads={threads.current}
					threadsError={threads.error}
					team
					canComment={p.canComment}
					canDelete={p.canManage}
					people={p.people}
					round={p.round}
					rounds={p.rounds}
					initialThread={page.url.searchParams.get('thread')}
					{upload}
					{uploadShot}
					{create}
					{reply}
					{update}
					{remove}
				>
					{#snippet pageExtra(path: string)}
						<CmsPageLink {siteId} {path} />
					{/snippet}
					{#snippet threadExtra(thread: CanvasThread)}
						<SuggestionApply {siteId} {projectId} {thread} />
					{/snippet}
				</ReviewCanvas>
			{/if}
		{/key}
	{/if}
</div>

{#if p?.canManage}
	<ShareLinks bind:open={shareOpen} {siteId} {projectId} live={!isFiles} />
{/if}

<Dialog.Root bind:open={roundOpen}>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>Close round {p?.round}</Dialog.Title>
			<Dialog.Description>
				Resolved comments stay with this round. Open ones move to round {(p?.round ?? 0) + 1}, so
				the next pass starts clean.
			</Dialog.Description>
		</Dialog.Header>
		<form onsubmit={finishRound}>
			<Field.Group>
				<Field.Field>
					<Field.Label for="round-name">Name (optional)</Field.Label>
					<Input
						id="round-name"
						bind:value={roundName}
						placeholder="e.g. First draft"
						maxlength={80}
					/>
				</Field.Field>
				<Dialog.Footer>
					<Button type="submit">Close round</Button>
				</Dialog.Footer>
			</Field.Group>
		</form>
	</Dialog.Content>
</Dialog.Root>
