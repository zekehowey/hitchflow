<script lang="ts">
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import SyncStatus from '#lib/components/cms/sync-status.svelte';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { listCollections } from '#lib/remote/cms.remote.js';
	import { cn } from '#lib/utils.js';

	let { children }: { children: Snippet } = $props();
	const siteId = $derived(page.params.siteId!);
	const collections = $derived(listCollections(siteId));
	const realtime = getRealtime();

	live(
		() => realtime.site,
		() => [topics.cms(siteId), topics.roles(siteId)],
		() => collections.refresh()
	);
</script>

<div class="flex min-h-0 flex-1">
	<!-- Collections, Webflow-style, beside every CMS screen on wider viewports. -->
	<aside class="sticky top-0 hidden h-svh w-60 shrink-0 flex-col self-start border-e md:flex">
		<div class="flex h-12 shrink-0 items-center border-b px-4">
			<a href="/s/{siteId}/cms" class="cn-font-heading text-sm font-medium">Collections</a>
		</div>
		<nav class="flex flex-1 flex-col gap-0.5 overflow-y-auto p-2" aria-label="Collections">
			{#if collections.current}
				{#each collections.current.collections as c (c.id)}
					{@const active = page.params.collectionId === c.id}
					<a
						href="/s/{siteId}/cms/{c.id}"
						aria-current={active ? 'page' : undefined}
						class={cn(
							'flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted',
							active && 'bg-muted font-medium'
						)}
					>
						<Icon name="DatabaseIcon" class="size-4 shrink-0 text-muted-foreground" />
						<span class="truncate">{c.displayName}</span>
						<span class="ms-auto text-xs text-muted-foreground tabular-nums">{c.itemCount}</span>
					</a>
				{:else}
					<p class="px-2 py-1.5 text-sm text-muted-foreground">
						{collections.current.sync.status === 'running'
							? 'Collections appear here as they are copied.'
							: 'No collections.'}
					</p>
				{/each}
			{:else}
				{#each { length: 4 } as _, i (i)}
					<div class="flex items-center gap-2 px-2 py-1.5">
						<Skeleton class="size-4" /><Skeleton class="h-4 flex-1" />
					</div>
				{/each}
			{/if}
		</nav>
		<div class="border-t px-4 py-2">
			{#if collections.current}
				<SyncStatus sync={collections.current.sync} />
			{:else}
				<Skeleton class="h-4 w-32" />
			{/if}
		</div>
	</aside>
	<div class="flex min-w-0 flex-1 flex-col">
		{@render children()}
	</div>
</div>
