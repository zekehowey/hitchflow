<!--
	A line chart over time: one or more series on one axis, a crosshair and readout on hover or
	with the arrow keys, a legend for two or more series, and a table view with every value.
	Series line up by position, so "the period before" can sit under "this period".
-->
<script lang="ts" module>
	export interface SeriesPoint {
		date: string;
		value: number | null;
	}
	export interface Series {
		key: string;
		label: string;
		points: SeriesPoint[];
		/** A CSS color; the brand's primary color when there's one series. */
		color?: string;
		/** A quiet comparison line (the period before). */
		muted?: boolean;
	}
</script>

<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { axisNumber, longDate, niceTicks, shortDate } from './scale';

	let {
		series,
		label,
		format,
		tickFormat = axisNumber,
		height = 220,
		max,
		timeZone,
		granularity = 'day'
	}: {
		series: Series[];
		/** What the chart shows, for screen readers and the table's caption. */
		label: string;
		format: (n: number) => string;
		tickFormat?: (n: number) => string;
		height?: number;
		/** The top of the scale (1 for shares), else rounded up from the data. */
		max?: number;
		timeZone?: string;
		granularity?: 'day' | 'week';
	} = $props();

	let width = $state(0);
	let active = $state<number | null>(null);
	let showTable = $state(false);

	const M = { top: 10, right: 14, bottom: 26 };
	const n = $derived(Math.max(0, ...series.map((s) => s.points.length)));
	const highest = $derived(
		Math.max(0, ...series.flatMap((s) => s.points.map((p) => p.value ?? 0)))
	);
	const ticks = $derived(max !== undefined ? niceTicks(max, 4) : niceTicks(highest, 4));
	const top = $derived(ticks.at(-1) || 1);
	const left = $derived(Math.max(...ticks.map((t) => tickFormat(t).length)) * 7 + 10);
	const plotW = $derived(Math.max(0, width - left - M.right));
	const plotH = $derived(height - M.top - M.bottom);
	const x = (i: number) => left + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
	const y = (v: number) => M.top + plotH - (Math.min(v, top) / top) * plotH;

	const colored = $derived(
		series.map((s) => ({
			...s,
			stroke: s.muted
				? 'color-mix(in oklab, var(--muted-foreground) 45%, transparent)'
				: (s.color ?? 'var(--primary)')
		}))
	);
	const strong = $derived(colored.filter((s) => !s.muted));

	function line(points: SeriesPoint[]): string {
		let d = '';
		let pen = false;
		points.forEach((p, i) => {
			if (p.value === null) {
				pen = false;
				return;
			}
			d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`;
			pen = true;
		});
		return d;
	}

	function area(points: SeriesPoint[]): string {
		const pts = points.map((p, i) => [i, p.value] as const).filter(([, v]) => v !== null);
		if (pts.length < 2) return '';
		const base = y(0).toFixed(1);
		return (
			`M${x(pts[0][0]).toFixed(1)},${base}` +
			pts.map(([i, v]) => `L${x(i).toFixed(1)},${y(v!).toFixed(1)}`).join('') +
			`L${x(pts.at(-1)![0]).toFixed(1)},${base}Z`
		);
	}

	const xTicks = $derived.by(() => {
		if (n === 0 || plotW <= 0) return [];
		const count = Math.max(2, Math.min(n, Math.floor(plotW / 76)));
		if (n === 1) return [0];
		const out: number[] = [];
		for (let k = 0; k < count; k++) {
			const i = Math.round((k * (n - 1)) / (count - 1));
			if (out.at(-1) !== i) out.push(i);
		}
		// Rounding can leave the second-to-last label on top of the last one; drop it then.
		const last = out.at(-1)!;
		return out.filter((i) => i === last || x(last) - x(i) >= 64);
	});

	const dateOf = (i: number) => series[0]?.points[i]?.date ?? '';
	const heading = (iso: string) =>
		granularity === 'week' ? `Week of ${shortDate(iso, timeZone)}` : longDate(iso, timeZone);

	function pick(event: PointerEvent) {
		const box = (event.currentTarget as SVGElement).getBoundingClientRect();
		const px = event.clientX - box.left;
		if (n <= 1) active = 0;
		else active = Math.min(n - 1, Math.max(0, Math.round(((px - left) / plotW) * (n - 1))));
	}

	function key(event: KeyboardEvent) {
		if (n === 0) return;
		if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
			event.preventDefault();
			const step = event.key === 'ArrowRight' ? 1 : -1;
			active = Math.min(n - 1, Math.max(0, (active ?? (step > 0 ? -1 : n)) + step));
		} else if (event.key === 'Home') {
			event.preventDefault();
			active = 0;
		} else if (event.key === 'End') {
			event.preventDefault();
			active = n - 1;
		} else if (event.key === 'Escape') {
			active = null;
		}
	}

	const readout = $derived(
		active === null
			? ''
			: `${heading(dateOf(active))}: ` +
					colored
						.map((s) => {
							const v = s.points[active!]?.value;
							return `${s.label} ${v === null || v === undefined ? 'no data' : format(v)}`;
						})
						.join(', ')
	);
	const tipLeft = $derived(active === null ? 0 : x(active));
	const flip = $derived(tipLeft > width - 200);
</script>

<div class="flex flex-col gap-2">
	<div class="flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-1">
		{#if series.length > 1}
			<ul class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-label="Legend">
				{#each colored as s (s.key)}
					<li class="flex items-center gap-1.5">
						<svg width="14" height="4" aria-hidden="true">
							<line
								x1="1"
								y1="2"
								x2="13"
								y2="2"
								stroke={s.stroke}
								stroke-width="2"
								stroke-linecap="round"
							/>
						</svg>
						{s.label}
					</li>
				{/each}
			</ul>
		{:else}
			<span></span>
		{/if}
		<Button
			variant="ghost"
			size="sm"
			class="h-7 px-2 text-xs"
			aria-pressed={showTable}
			onclick={() => (showTable = !showTable)}
		>
			<Icon name={showTable ? 'ChartLineIcon' : 'TableIcon'} />
			{showTable ? 'Chart' : 'Table'}
		</Button>
	</div>

	{#if showTable}
		<div class="max-h-80 overflow-auto rounded-md border">
			<Table.Root>
				<Table.Caption class="sr-only">{label}</Table.Caption>
				<Table.Header>
					<Table.Row>
						<Table.Head>{granularity === 'week' ? 'Week of' : 'Date'}</Table.Head>
						{#each series as s (s.key)}
							<Table.Head class="text-end">{s.label}</Table.Head>
						{/each}
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each { length: n } as _, i (i)}
						<Table.Row>
							<Table.Cell class="whitespace-nowrap">{longDate(dateOf(i), timeZone)}</Table.Cell>
							{#each series as s (s.key)}
								{@const v = s.points[i]?.value}
								<Table.Cell class="text-end tabular-nums">
									{v === null || v === undefined ? '—' : format(v)}
									{#if s.muted && s.points[i]?.date && s.points[i].date !== dateOf(i)}
										<span class="block text-xs text-muted-foreground">
											{shortDate(s.points[i].date, timeZone)}
										</span>
									{/if}
								</Table.Cell>
							{/each}
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		</div>
	{:else}
		<!-- A focusable reader: the arrow keys step the crosshair and a live region reads it out. -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
		<div
			class="relative rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
			style:height="{height}px"
			bind:clientWidth={width}
			role="group"
			aria-label="{label}. Use the left and right arrow keys to read each value."
			tabindex="0"
			onkeydown={key}
			onblur={() => (active = null)}
		>
			{#if width > 0}
				<svg
					{width}
					{height}
					class="block touch-pan-y overflow-visible select-none"
					aria-hidden="true"
					onpointermove={pick}
					onpointerdown={pick}
					onpointerleave={() => (active = null)}
				>
					{#each ticks as t (t)}
						<line
							x1={left}
							x2={left + plotW}
							y1={y(t)}
							y2={y(t)}
							stroke="var(--border)"
							stroke-width="1"
							shape-rendering="crispEdges"
						/>
						<text
							x={left - 8}
							y={y(t)}
							dy="0.32em"
							text-anchor="end"
							class="fill-muted-foreground text-[11px] tabular-nums"
						>
							{tickFormat(t)}
						</text>
					{/each}
					{#each xTicks as i (i)}
						<text
							x={x(i)}
							y={height - 8}
							text-anchor={i === 0 && n > 1 ? 'start' : i === n - 1 && n > 1 ? 'end' : 'middle'}
							class="fill-muted-foreground text-[11px] tabular-nums"
						>
							{shortDate(dateOf(i), timeZone)}
						</text>
					{/each}
					{#if strong.length === 1}
						<path d={area(strong[0].points)} fill={strong[0].stroke} fill-opacity="0.1" />
					{/if}
					{#each colored as s (s.key)}
						<path
							d={line(s.points)}
							fill="none"
							stroke={s.stroke}
							stroke-width="2"
							stroke-linejoin="round"
							stroke-linecap="round"
						/>
					{/each}
					{#if active !== null}
						<line
							x1={x(active)}
							x2={x(active)}
							y1={M.top}
							y2={M.top + plotH}
							stroke="var(--muted-foreground)"
							stroke-opacity="0.5"
							stroke-width="1"
							shape-rendering="crispEdges"
						/>
					{/if}
					{#each strong as s (s.key)}
						{@const at = active ?? s.points.findLastIndex((p) => p.value !== null)}
						{@const v = s.points[at]?.value}
						{#if at >= 0 && v !== null && v !== undefined}
							<circle
								cx={x(at)}
								cy={y(v)}
								r="4"
								fill={s.stroke}
								stroke="var(--card)"
								stroke-width="2"
							/>
						{/if}
					{/each}
					<!-- The whole plot is the hit target: the crosshair finds the nearest day. -->
					<rect
						x={left}
						y={M.top}
						width={plotW}
						height={plotH}
						fill="transparent"
						class="cursor-crosshair"
					/>
				</svg>
			{/if}
			{#if active !== null}
				<div
					class="pointer-events-none absolute top-0 z-10 min-w-36 rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
					style:left="{flip ? tipLeft - 12 : tipLeft + 12}px"
					style:transform={flip ? 'translateX(-100%)' : undefined}
				>
					<div class="mb-1 text-muted-foreground">{heading(dateOf(active))}</div>
					{#each colored as s (s.key)}
						{@const p = s.points[active]}
						<div class="flex items-center gap-2 py-0.5">
							<svg width="12" height="4" aria-hidden="true" class="shrink-0">
								<line
									x1="1"
									y1="2"
									x2="11"
									y2="2"
									stroke={s.stroke}
									stroke-width="2"
									stroke-linecap="round"
								/>
							</svg>
							<span class="font-semibold tabular-nums">
								{p?.value === null || p?.value === undefined ? '—' : format(p.value)}
							</span>
							<span class="text-muted-foreground">
								{s.label}{#if s.muted && p?.date && p.date !== dateOf(active)}
									· {shortDate(p.date, timeZone)}{/if}
							</span>
						</div>
					{/each}
				</div>
			{/if}
			<p class="sr-only" aria-live="polite">{readout}</p>
		</div>
	{/if}
</div>
