<script lang="ts">
	import { HEALTH_HINT, type Health } from '#lib/pages/seo.js';

	let { length, ideal, health }: { length: number; ideal: number; health: Health } = $props();
	const tone = $derived(
		health === 'good'
			? 'text-emerald-700 dark:text-emerald-400'
			: health === 'missing'
				? 'text-destructive'
				: 'text-amber-700 dark:text-amber-400'
	);
</script>

<span class={['text-xs tabular-nums', tone]} title={HEALTH_HINT[health]}>
	{length}/{ideal}<span class="sr-only"> characters, {HEALTH_HINT[health]}</span>
</span>
