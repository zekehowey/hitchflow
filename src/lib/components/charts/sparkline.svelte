<!--
	A tiny trend line beside a number in a table row. Decorative: the row's numbers carry the
	values, so it's hidden from screen readers.
-->
<script lang="ts">
	let {
		values,
		width = 80,
		height = 24,
		color = 'var(--primary)'
	}: { values: number[]; width?: number; height?: number; color?: string } = $props();

	const points = $derived.by(() => {
		if (values.length < 2) return '';
		const top = Math.max(...values, 1);
		const pad = 2;
		return values
			.map((v, i) => {
				const px = pad + (i / (values.length - 1)) * (width - pad * 2);
				const py = pad + (1 - v / top) * (height - pad * 2);
				return `${px.toFixed(1)},${py.toFixed(1)}`;
			})
			.join(' ');
	});
</script>

{#if points}
	<svg {width} {height} viewBox="0 0 {width} {height}" aria-hidden="true" class="block shrink-0">
		<polyline
			{points}
			fill="none"
			stroke={color}
			stroke-width="1.5"
			stroke-linejoin="round"
			stroke-linecap="round"
		/>
	</svg>
{/if}
