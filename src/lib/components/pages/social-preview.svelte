<script lang="ts">
	let {
		domain,
		title,
		description
	}: { domain: string | null; title: string; description: string } = $props();
</script>

<div class="overflow-hidden rounded-lg border bg-card" aria-label="Social card preview">
	<div class="grid aspect-[1.91/1] place-items-center bg-muted text-xs text-muted-foreground">
		Open Graph image (set in Webflow)
	</div>
	<div class="flex flex-col gap-0.5 border-t p-3">
		<span class="truncate text-xs text-muted-foreground uppercase">
			{domain ?? 'your-site.com'}
		</span>
		<span class="line-clamp-1 text-sm font-medium">{title || 'Untitled page'}</span>
		{#if description}<span class="line-clamp-2 text-xs text-muted-foreground">
				{description}
			</span>{/if}
	</div>
</div>
