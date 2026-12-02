<script lang="ts">
	import { wordDiff } from '#lib/review/diff.js';

	let { before, after }: { before: string; after: string } = $props();
	const parts = $derived(wordDiff(before, after));
</script>

<p class="rounded-md border bg-muted/30 p-2 text-sm break-words whitespace-pre-wrap">
	{#each parts as part, i (i)}{#if part.kind === 'del'}<del
				class="me-0.5 bg-rose-500/15 text-rose-700 decoration-rose-500/60 dark:text-rose-300"
			>
				{part.text}
			</del>{:else if part.kind === 'add'}<ins
				class="bg-emerald-500/15 text-emerald-800 no-underline dark:text-emerald-300"
			>
				{part.text}
			</ins>{:else}{part.text}{/if}{/each}
</p>
