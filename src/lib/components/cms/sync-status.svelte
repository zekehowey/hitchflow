<!-- The CMS copy's state in one line, with progress while it copies. Updates live. -->
<script lang="ts">
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import * as Tooltip from '#lib/components/ui/tooltip/index.js';
	import Icon from '#lib/components/icon.svelte';
	import type { SyncStatus } from '#lib/remote/cms.remote.js';
	import { clock, formatDateTime, timeAgo } from '#lib/time.js';

	let { sync }: { sync: SyncStatus } = $props();

	const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
</script>

<div class="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground" aria-live="polite">
	{#if sync.status === 'running'}
		<Spinner class="size-3.5 shrink-0" />
		<span class="truncate">
			{#if sync.collectionsTotal === 0}
				Reading collections from Webflow…
			{:else}
				Copying {sync.collectionsDone} of {plural(sync.collectionsTotal, 'collection')} · {plural(
					sync.itemsCopied,
					'item'
				)}
			{/if}
		</span>
	{:else if sync.status === 'error'}
		<Tooltip.Root>
			<Tooltip.Trigger class="flex min-w-0 items-center gap-1.5 text-destructive">
				<Icon name="TriangleAlertIcon" class="size-3.5 shrink-0" />
				<span class="truncate">Sync failed</span>
			</Tooltip.Trigger>
			<Tooltip.Content class="max-w-xs">{sync.lastError ?? 'Unknown error'}</Tooltip.Content>
		</Tooltip.Root>
	{:else if sync.status === 'idle' && sync.finishedAt}
		<Icon name="CircleCheckIcon" class="size-3.5 shrink-0" />
		<span class="truncate" title={formatDateTime(sync.finishedAt)}>
			Synced {timeAgo(sync.finishedAt, clock.now)}
		</span>
	{:else}
		<span class="truncate">Not copied from Webflow yet</span>
	{/if}
</div>
