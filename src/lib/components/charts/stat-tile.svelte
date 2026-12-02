<!--
	One headline number with its change against the period before. When `onclick` is given the
	tile is a toggle (e.g. which metric the chart below shows).
-->
<script lang="ts">
	import Icon from '#lib/components/icon.svelte';
	import { formatChange } from '#lib/analytics.js';
	import { cn } from '#lib/utils.js';

	let {
		label,
		value,
		delta = null,
		upIsGood = true,
		compared,
		formatDelta = formatChange,
		hint,
		selected,
		onclick
	}: {
		label: string;
		value: string;
		/** The change as a fraction (0.12 for +12%), or null when there's nothing to compare. */
		delta?: number | null;
		upIsGood?: boolean;
		/** What the change is against ("the 7 days before"). */
		compared?: string;
		/** How the change reads: "+12%" by default; shares use points ("+4 pts"). */
		formatDelta?: (delta: number) => string;
		hint?: string;
		selected?: boolean;
		onclick?: () => void;
	} = $props();

	const direction = $derived(
		delta === null || Math.round(delta * 100) === 0 ? 'flat' : delta > 0 ? 'up' : 'down'
	);
	const good = $derived(direction === 'flat' ? null : (direction === 'up') === upIsGood);
</script>

{#snippet body()}
	<span class="text-sm text-muted-foreground">{label}</span>
	<span class="text-2xl font-semibold tracking-tight">{value}</span>
	<span class="flex min-h-5 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
		{#if delta !== null}
			<span
				class={cn(
					'inline-flex items-center gap-0.5 font-medium',
					good === true && 'text-emerald-700 dark:text-emerald-400',
					good === false && 'text-destructive'
				)}
			>
				<Icon
					name={direction === 'up'
						? 'TrendingUpIcon'
						: direction === 'down'
							? 'TrendingDownIcon'
							: 'MinusIcon'}
					class="size-3.5"
				/>
				{formatDelta(delta)}
			</span>
			{#if compared}<span>vs {compared}</span>{/if}
		{:else if hint}
			<span>{hint}</span>
		{/if}
	</span>
{/snippet}

{#if onclick}
	<button
		type="button"
		class={cn(
			'flex flex-col items-start gap-1 rounded-lg border bg-card p-4 text-start transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none',
			selected && 'border-primary ring-1 ring-primary'
		)}
		aria-pressed={selected}
		{onclick}
	>
		{@render body()}
	</button>
{:else}
	<div class="flex flex-col items-start gap-1 rounded-lg border bg-card p-4">
		{@render body()}
	</div>
{/if}
