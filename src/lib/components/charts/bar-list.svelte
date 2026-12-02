<!--
	A ranked list: each row's name and value in text, with a thin bar under it for its size
	against the largest. One series, one color. Rows can be links or buttons.
-->
<script lang="ts" module>
	export interface BarRow {
		key: string;
		label: string;
		value: number;
		/** Secondary text after the label (a path, a share). */
		detail?: string | null;
		href?: string;
		onclick?: () => void;
	}
</script>

<script lang="ts">
	let {
		rows,
		format,
		label,
		max
	}: {
		rows: BarRow[];
		format: (n: number) => string;
		/** What the list ranks, for screen readers. */
		label: string;
		/** The value of a full bar (1 for shares); the largest row's otherwise. */
		max?: number;
	} = $props();

	const top = $derived(max ?? Math.max(0, ...rows.map((r) => r.value)));
	const pct = (v: number) => (top > 0 ? Math.max(0, Math.min(100, (v / top) * 100)) : 0);
</script>

<ol class="flex flex-col gap-1" aria-label={label}>
	{#each rows as row (row.key)}
		{@const body = `${row.label}: ${format(row.value)}`}
		<li>
			{#snippet content()}
				<span class="flex items-baseline justify-between gap-3 text-sm">
					<span class="min-w-0 truncate" title={row.label}>
						{row.label}
						{#if row.detail}<span class="text-xs text-muted-foreground"> · {row.detail}</span>{/if}
					</span>
					<span class="shrink-0 font-medium tabular-nums">{format(row.value)}</span>
				</span>
				<span class="mt-1 block h-1.5 w-full rounded-full bg-muted" aria-hidden="true">
					<span
						class="block h-full rounded-full bg-primary"
						style:width="{pct(row.value)}%"
						style:min-width={row.value > 0 ? '2px' : undefined}
					></span>
				</span>
			{/snippet}
			{#if row.href}
				<a
					href={row.href}
					class="block rounded-md px-2 py-1.5 hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
					aria-label={body}
				>
					{@render content()}
				</a>
			{:else if row.onclick}
				<button
					type="button"
					class="block w-full rounded-md px-2 py-1.5 text-start hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
					onclick={row.onclick}
					aria-label={body}
				>
					{@render content()}
				</button>
			{:else}
				<div class="px-2 py-1.5">{@render content()}</div>
			{/if}
		</li>
	{/each}
</ol>
