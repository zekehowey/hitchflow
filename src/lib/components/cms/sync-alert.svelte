<!-- Shown when the last sync failed, with Webflow's reason and a retry for managers. -->
<script lang="ts">
	import * as Alert from '#lib/components/ui/alert/index.js';
	import Icon from '#lib/components/icon.svelte';
	import type { SyncStatus } from '#lib/remote/cms.remote.js';
	import SyncButton from './sync-button.svelte';

	let { siteId, sync, canSync }: { siteId: string; sync: SyncStatus; canSync: boolean } = $props();
</script>

{#if sync.status === 'error'}
	<Alert.Root variant="destructive">
		<Icon name="TriangleAlertIcon" />
		<Alert.Title>The last sync from Webflow failed</Alert.Title>
		<Alert.Description>
			<p>{sync.lastError ?? 'Unknown error.'}</p>
			<p>
				What you see here may be out of date.
				{canSync ? '' : 'Ask a site manager to sync again.'}
			</p>
		</Alert.Description>
		{#if canSync}
			<Alert.Action><SyncButton {siteId} {sync} label="Try again" /></Alert.Action>
		{/if}
	</Alert.Root>
{/if}
