<script lang="ts">
	import { page } from '$app/state';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { timeAgo } from '#lib/time.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { listForms } from '#lib/remote/forms.remote.js';

	const siteId = $derived(page.params.siteId!);
	const forms = $derived(listForms(siteId));
	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.forms(siteId)],
		() => forms.refresh()
	);
</script>

<PageHeader
	title="Forms"
	description="Submissions from the site's forms: search, export and tidy them."
>
	{#snippet actions()}
		<Button size="sm" variant="outline" href="/s/{siteId}/forms/uploads">
			<Icon name="PaperclipIcon" />File uploads
		</Button>
	{/snippet}
</PageHeader>

<div class="flex flex-col gap-4 p-4 md:p-6">
	{#if forms.error}
		<p class="text-sm text-destructive">{errorMessage(forms.error)}</p>
	{:else if !forms.current}
		<div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
			<Skeleton class="h-28 w-full" /><Skeleton class="h-28 w-full" />
		</div>
	{:else if !forms.current.available}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="LockIcon" /></Empty.Media>
				<Empty.Title>Forms aren't available</Empty.Title>
				<Empty.Description>
					This site's Webflow token can't read forms. Reconnect it with forms:read (and forms:write
					to edit or delete submissions).
				</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else if forms.current.forms.length === 0}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="InboxIcon" /></Empty.Media>
				<Empty.Title>No forms yet</Empty.Title>
				<Empty.Description>Forms appear here once they are on a published page.</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else}
		<div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
			{#each forms.current.forms as f (f.id)}
				<a href="/s/{siteId}/forms/{f.id}" class="group rounded-xl">
					<Card.Root class="h-full transition-colors group-hover:bg-muted/50">
						<Card.Header>
							<Card.Title>{f.name}</Card.Title>
							<Card.Description>{f.pageName ? `On ${f.pageName}` : ''}</Card.Description>
							<Card.Action><Badge variant="outline">{f.count}</Badge></Card.Action>
						</Card.Header>
						<Card.Footer class="text-xs text-muted-foreground">
							{f.last ? `Last submission ${timeAgo(f.last)}` : 'No submissions yet'}
						</Card.Footer>
					</Card.Root>
				</a>
			{/each}
		</div>
	{/if}
</div>
