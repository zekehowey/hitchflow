<!-- A row of buttons choosing one option (a date range, a device), as a filter. -->
<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.js';

	let {
		label,
		options,
		value,
		onchange
	}: {
		label: string;
		options: { value: string | null; label: string }[];
		value: string | null;
		onchange: (value: string | null) => void;
	} = $props();
</script>

<div class="flex flex-wrap gap-1" role="group" aria-label={label}>
	{#each options as o (o.value ?? 'all')}
		<Button
			size="sm"
			variant={value === o.value ? 'secondary' : 'ghost'}
			aria-pressed={value === o.value}
			onclick={() => onchange(o.value)}
		>
			{o.label}
		</Button>
	{/each}
</div>
