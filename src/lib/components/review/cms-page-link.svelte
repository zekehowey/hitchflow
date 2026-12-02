<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { cmsPage } from '#lib/remote/review.remote.js';

	let { siteId, path }: { siteId: string; path: string } = $props();
	const match = $derived(cmsPage({ siteId, path }));
</script>

{#if match.current}
	<div class="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-xs">
		<Icon name="DatabaseIcon" class="size-3.5 text-muted-foreground" />
		<span class="min-w-0 truncate">
			This page shows <strong>{match.current.itemName}</strong> from {match.current.collectionName}.
		</span>
		<Button size="xs" variant="outline" class="ms-auto" href={match.current.href}>
			Open in editor
		</Button>
	</div>
{/if}
