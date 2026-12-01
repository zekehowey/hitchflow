<!-- The CMS copy's sync state, with "Sync now" for managers. Updates live. -->
<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import * as Tooltip from '#lib/components/ui/tooltip/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { syncNow, type SyncStatus } from '#lib/remote/cms.remote.js';
	import { clock, formatDateTime, timeAgo } from '#lib/time.js';

	let { siteId, sync, canSync }: { siteId: string; sync: SyncStatus; canSync: boolean } = $props();
	let starting = $state(false);

	async function start() {
		starting = true;
		try {
			const result = await syncNow(siteId);
			if (!result.started) toast.info('A sync is already running.');
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			starting = false;
		}
	}
</script>

<div class="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
	{#if sync.status === 'running'}
		<Spinner class="size-3.5" />
		<span class="truncate">Syncing from Webflow…</span>
	{:else if sync.status === 'error'}
		<Tooltip.Root>
			<Tooltip.Trigger class="flex min-w-0 items-center gap-1.5 text-destructive">
				<Icon name="TriangleAlertIcon" class="size-3.5 shrink-0" />
				<span class="truncate">Sync failed</span>
			</Tooltip.Trigger>
			<Tooltip.Content class="max-w-xs">{sync.lastError ?? 'Unknown error'}</Tooltip.Content>
		</Tooltip.Root>
	{:else if sync.status === 'idle' && sync.finishedAt}
		<span class="truncate" title={formatDateTime(sync.finishedAt)}>
			Synced {timeAgo(sync.finishedAt, clock.now)}
		</span>
	{:else}
		<span class="truncate">Not synced yet</span>
	{/if}
	{#if canSync}
		<Tooltip.Root>
			<Tooltip.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						variant="ghost"
						size="icon-xs"
						class="ms-auto shrink-0"
						aria-label="Sync now"
						disabled={starting || sync.status === 'running'}
						onclick={start}
					>
						<Icon name="RefreshCwIcon" class={starting ? 'animate-spin' : ''} />
					</Button>
				{/snippet}
			</Tooltip.Trigger>
			<Tooltip.Content>Copy everything from Webflow again</Tooltip.Content>
		</Tooltip.Root>
	{/if}
</div>
