<script lang="ts">
	import { page } from '$app/state';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import SyncAlert from '#lib/components/cms/sync-alert.svelte';
	import SyncButton from '#lib/components/cms/sync-button.svelte';
	import SyncStatus from '#lib/components/cms/sync-status.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { listCollections } from '#lib/remote/cms.remote.js';
	import { clock, timeAgo } from '#lib/time.js';

	const siteId = $derived(page.params.siteId!);
	// Same query instance as the layout's, so this costs no extra request.
	const collections = $derived(listCollections(siteId));
	const data = $derived(collections.current);
</script>

<PageHeader title="CMS">
	{#snippet actions()}
		{#if data?.canSync}<SyncButton {siteId} sync={data.sync} />{/if}
	{/snippet}
</PageHeader>
<div class="flex flex-col gap-4 p-4 md:p-6">
	{#if collections.error}
		<p class="text-sm text-destructive">{errorMessage(collections.error)}</p>
	{:else if !data}
		<div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
			{#each { length: 3 } as _, i (i)}
				<Card.Root>
					<Card.Header>
						<Skeleton class="h-5 w-32" />
						<Skeleton class="h-4 w-48" />
					</Card.Header>
				</Card.Root>
			{/each}
		</div>
	{:else if data.collections.length === 0}
		<SyncAlert {siteId} sync={data.sync} canSync={data.canSync} />
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon">
					{#if data.sync.status === 'running'}
						<Spinner />
					{:else}
						<Icon name="DatabaseIcon" />
					{/if}
				</Empty.Media>
				{#if data.sync.status === 'running'}
					<Empty.Title>Copying your CMS from Webflow</Empty.Title>
					<Empty.Description>
						Collections appear here as each one finishes. Large sites take a few minutes.
					</Empty.Description>
				{:else if data.sync.status === 'error'}
					<Empty.Title>Nothing copied yet</Empty.Title>
					<Empty.Description>Fix the problem above, then sync again.</Empty.Description>
				{:else if data.sync.status === 'never'}
					<Empty.Title>Not copied from Webflow yet</Empty.Title>
					<Empty.Description>
						{data.canSync
							? 'Copy the collections and items to start browsing them here.'
							: 'Ask a site manager to sync this site.'}
					</Empty.Description>
				{:else}
					<Empty.Title>No collections</Empty.Title>
					<Empty.Description>This site has no CMS collections in Webflow.</Empty.Description>
				{/if}
			</Empty.Header>
			<Empty.Content>
				<SyncStatus sync={data.sync} />
				{#if data.canSync && data.sync.status === 'never'}
					<SyncButton {siteId} sync={data.sync} label="Copy from Webflow" variant="default" />
				{/if}
			</Empty.Content>
		</Empty.Root>
	{:else}
		<SyncAlert {siteId} sync={data.sync} canSync={data.canSync} />
		<div class="md:hidden">
			<SyncStatus sync={data.sync} />
		</div>
		<div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
			{#each data.collections as c (c.id)}
				<a href="/s/{siteId}/cms/{c.id}" class="group rounded-xl focus-visible:outline-2">
					<Card.Root class="h-full transition-colors group-hover:bg-muted/50">
						<Card.Header>
							<Card.Title class="flex items-center gap-2">
								<Icon name="DatabaseIcon" class="size-4 text-muted-foreground" />
								{c.displayName}
							</Card.Title>
							<Card.Description>
								{c.itemCount}
								{c.itemCount === 1 ? 'item' : 'items'} · {c.fieldCount} fields
							</Card.Description>
							<Card.Action>
								<Icon
									name="ChevronRightIcon"
									class="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5"
								/>
							</Card.Action>
						</Card.Header>
						{#if c.lastUpdated}
							<Card.Footer class="text-xs text-muted-foreground">
								Collection changed {timeAgo(c.lastUpdated, clock.now)}
							</Card.Footer>
						{/if}
					</Card.Root>
				</a>
			{/each}
		</div>
	{/if}
</div>
