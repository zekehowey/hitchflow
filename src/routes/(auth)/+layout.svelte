<script lang="ts">
	import BrandLogo from '#lib/components/brand-logo.svelte';
	import type { Snippet } from 'svelte';
	let { children }: { children: Snippet } = $props();
</script>

<div class="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted/40 p-6">
	<BrandLogo class="text-lg" />
	<div class="w-full max-w-sm">
		{@render children()}
	</div>
</div>
