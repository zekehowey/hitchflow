<!-- "Sync now" for site managers and admins: copies everything from Webflow again. -->
<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { syncNow, type SyncStatus } from '#lib/remote/cms.remote.js';

	let {
		siteId,
		sync,
		label = 'Sync now',
		variant = 'outline'
	}: {
		siteId: string;
		sync: SyncStatus;
		label?: string;
		variant?: 'outline' | 'default';
	} = $props();
	let starting = $state(false);
	const running = $derived(starting || sync.status === 'running');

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

<Button
	{variant}
	size="sm"
	disabled={running}
	onclick={start}
	title="Copy every collection and item from Webflow again"
>
	{#if running}
		<Spinner />Syncing…
	{:else}
		<Icon name="RefreshCwIcon" />{label}
	{/if}
</Button>
