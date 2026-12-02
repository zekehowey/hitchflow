<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { timeAgo } from '#lib/time.js';
	import { createProject, listProjects } from '#lib/remote/review.remote.js';

	const siteId = $derived(page.params.siteId!);
	const projects = $derived(listProjects(siteId));
	const showArchived = $derived(page.url.searchParams.has('archived'));
	const shown = $derived(
		(projects.current?.projects ?? []).filter((p) => !!p.archivedAt === showArchived)
	);

	let open = $state(false);
	let name = $state('');
	let url = $state('');
	let busy = $state(false);

	function start() {
		name = '';
		url = projects.current?.suggestions[0] ?? 'https://';
		open = true;
	}

	async function create(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
		try {
			const { id } = await createProject({ siteId, name, baseUrl: url });
			open = false;
			await goto(`/s/${siteId}/review/${id}`);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}
</script>

<PageHeader
	title="Review"
	description="Leave comments right on the site's pages, with your team or with clients through a share link."
>
	{#snippet actions()}
		<Button size="sm" variant="ghost" href="/s/{siteId}/review/webflow">
			<Icon name="MessageSquareIcon" /><span class="hidden sm:inline">Webflow comments</span>
		</Button>
		{#if projects.current?.canManage}
			<Button size="sm" onclick={start}><Icon name="PlusIcon" />New review</Button>
		{/if}
	{/snippet}
</PageHeader>
<div class="flex flex-col gap-4 p-4 md:p-6">
	<div class="flex gap-1" role="group" aria-label="Show">
		<Button
			size="sm"
			variant={showArchived ? 'ghost' : 'secondary'}
			aria-pressed={!showArchived}
			onclick={() => goto('?', { replace: true })}
		>
			Active
		</Button>
		<Button
			size="sm"
			variant={showArchived ? 'secondary' : 'ghost'}
			aria-pressed={showArchived}
			onclick={() => goto('?archived', { replace: true })}
		>
			Archived
		</Button>
	</div>

	{#if projects.error}
		<p class="text-sm text-destructive">{errorMessage(projects.error)}</p>
	{:else if !projects.current}
		<div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
			<Skeleton class="h-28 w-full" /><Skeleton class="h-28 w-full" />
		</div>
	{:else if shown.length === 0}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="MessageSquareIcon" /></Empty.Media>
				<Empty.Title>{showArchived ? 'No archived reviews' : 'No reviews yet'}</Empty.Title>
				<Empty.Description>
					{showArchived
						? 'Archived reviews keep their comments and can be reopened.'
						: 'A review opens the site with comment pins. Share it with clients without giving them an account.'}
				</Empty.Description>
			</Empty.Header>
			{#if !showArchived && projects.current.canManage}
				<Empty.Content>
					<Button size="sm" onclick={start}><Icon name="PlusIcon" />New review</Button>
				</Empty.Content>
			{/if}
		</Empty.Root>
	{:else}
		<div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
			{#each shown as p (p.id)}
				<a href="/s/{siteId}/review/{p.id}" class="group rounded-xl">
					<Card.Root class="h-full transition-colors group-hover:bg-muted/50">
						<Card.Header>
							<Card.Title>{p.name}</Card.Title>
							<Card.Description class="truncate font-mono text-xs">{p.baseUrl}</Card.Description>
							<Card.Action>
								<Badge variant={p.open ? 'default' : 'outline'}>{p.open} open</Badge>
							</Card.Action>
						</Card.Header>
						<Card.Footer class="text-xs text-muted-foreground">
							{p.total}
							{p.total === 1 ? 'comment' : 'comments'} · started {timeAgo(p.createdAt)}
						</Card.Footer>
					</Card.Root>
				</a>
			{/each}
		</div>
	{/if}
</div>

<Dialog.Root bind:open>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>New review</Dialog.Title>
			<Dialog.Description>
				Pick the address to review. Pages on the same domain open inside the review as people click
				around.
			</Dialog.Description>
		</Dialog.Header>
		<form onsubmit={create}>
			<Field.Group>
				<Field.Field>
					<Field.Label for="review-name">Name</Field.Label>
					<Input id="review-name" bind:value={name} placeholder="e.g. Homepage redesign" required />
				</Field.Field>
				<Field.Field>
					<Field.Label for="review-url">Address</Field.Label>
					<Input id="review-url" type="url" bind:value={url} required />
					{#if (projects.current?.suggestions.length ?? 0) > 1}
						<div class="flex flex-wrap gap-1">
							{#each projects.current?.suggestions ?? [] as s (s)}
								<Button
									type="button"
									size="xs"
									variant={url === s ? 'secondary' : 'outline'}
									onclick={() => (url = s)}
								>
									{s.replace(/^https:\/\//, '').replace(/\/$/, '')}
								</Button>
							{/each}
						</div>
					{/if}
				</Field.Field>
				<Dialog.Footer>
					<Button type="submit" disabled={busy || !name.trim()}>Start review</Button>
				</Dialog.Footer>
			</Field.Group>
		</form>
	</Dialog.Content>
</Dialog.Root>
