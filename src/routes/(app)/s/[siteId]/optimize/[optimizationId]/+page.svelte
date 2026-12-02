<script lang="ts" module>
	function trendNote(timeZone: string, granularity: 'daily' | 'weekly') {
		return `${granularity === 'weekly' ? 'Each week' : 'Each day'}, in the site’s time zone (${timeZone}).`;
	}
</script>

<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import Section from '#lib/components/analytics/section.svelte';
	import Choice from '#lib/components/analytics/choice.svelte';
	import TimeSeries from '#lib/components/charts/time-series.svelte';
	import { seriesColor } from '#lib/components/charts/scale.js';
	import { Held } from '#lib/held.svelte.js';
	import { errorMessage } from '#lib/errors.js';
	import { eventValue } from '#lib/utils.js';
	import { clock, formatDate, timeAgo } from '#lib/time.js';
	import {
		formatChange,
		formatCount,
		formatPercent,
		formatUsd,
		OPTIMIZATION_STATUS_LABEL,
		OPTIMIZATION_TYPE_LABEL
	} from '#lib/analytics.js';
	import { optimizationAudience, optimizationResults } from '#lib/remote/analytics.remote.js';

	const siteId = $derived(page.params.siteId!);
	const optimizationId = $derived(page.params.optimizationId!);
	const params = $derived(page.url.searchParams);
	const interval = $derived.by(() => {
		const raw = params.get('interval');
		const n = Number(raw);
		return raw !== null && Number.isInteger(n) && n >= 0 ? n : null;
	});
	const goalId = $derived(params.get('goal'));
	const scope = $derived(`${siteId}:${optimizationId}`);

	const resultsQ = $derived(optimizationResults({ siteId, optimizationId, interval, goalId }));
	const results = new Held(
		() => resultsQ,
		() => scope
	);
	const groupBy = $derived(params.get('by') ?? results.data?.dimensions[0]?.id ?? null);
	// After the results: Webflow answers one analytics request at a time.
	const audienceQ = $derived(
		resultsQ.ready && groupBy
			? optimizationAudience({ siteId, optimizationId, interval, goalId, groupBy })
			: null
	);
	const audience = new Held(
		() => audienceQ,
		() => scope
	);

	function set(next: Record<string, string | null>) {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a throwaway copy
		const p = new URLSearchParams(page.url.search);
		for (const [name, value] of Object.entries(next)) {
			if (value === null) p.delete(name);
			else p.set(name, value);
		}
		const q = p.toString();
		void goto(`/s/${siteId}/optimize/${encodeURIComponent(optimizationId)}${q ? `?${q}` : ''}`, {
			replace: true,
			reset: false
		});
	}

	const span = (i: { start: string; end: string | null }) =>
		i.end ? `${formatDate(i.start)} – ${formatDate(i.end)}` : `Since ${formatDate(i.start)}`;
</script>

<PageHeader
	title={results.data?.optimization.name ?? 'Optimization'}
	crumbs={[{ label: 'Optimize', href: `/s/${siteId}/optimize` }]}
/>

<div class="flex flex-col gap-4 p-4 md:p-6">
	{#if results.error && !results.data}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="FlaskConicalIcon" /></Empty.Media>
				<Empty.Title>No results to show</Empty.Title>
				<Empty.Description>{errorMessage(results.error)}</Empty.Description>
			</Empty.Header>
			<Empty.Content>
				<Button variant="outline" size="sm" href="/s/{siteId}/optimize">
					<Icon name="ArrowLeftIcon" />All optimizations
				</Button>
			</Empty.Content>
		</Empty.Root>
	{:else if !results.data}
		<Skeleton class="h-6 w-72" />
		<Skeleton class="h-48 w-full" />
		<Skeleton class="h-72 w-full" />
	{:else}
		{@const r = results.data}
		{@const type = r.optimization.type}
		{@const hasValue = r.variations.some((v) => v.value !== undefined)}
		{@const compares = type !== 'personalize'}
		<div class="flex flex-wrap items-center gap-2 text-sm">
			<Badge variant={r.optimization.status === 'live' ? 'default' : 'outline'}>
				{OPTIMIZATION_STATUS_LABEL[r.optimization.status] ?? r.optimization.status}
			</Badge>
			<span>{OPTIMIZATION_TYPE_LABEL[type] ?? type}</span>
			<span class="text-muted-foreground">· {span(r.optimization.intervals[r.interval])}</span>
			<span class="text-xs text-muted-foreground sm:ms-auto">
				Updated {timeAgo(r.updatedAt, clock.now)}
			</span>
		</div>

		<div class="flex flex-wrap items-end gap-4">
			{#if r.optimization.intervals.length > 1}
				<div class="flex flex-col gap-1.5">
					<Label for="opt-interval">Setup</Label>
					<NativeSelect.Root
						id="opt-interval"
						value={String(r.interval)}
						onchange={(e: Event) => {
							const v = Number(eventValue(e));
							set({
								interval: v === r.optimization.intervals.length - 1 ? null : String(v),
								goal: null,
								by: null
							});
						}}
					>
						{#each r.optimization.intervals as i, n (n)}
							<NativeSelect.Option value={String(n)}>
								{n === r.optimization.intervals.length - 1 ? 'Current setup' : `Setup ${n + 1}`} ·
								{span(i)}
							</NativeSelect.Option>
						{/each}
					</NativeSelect.Root>
				</div>
			{/if}
			{#if r.goals.length > 1}
				<div class="flex flex-col gap-1.5">
					<Label for="opt-goal">Goal</Label>
					<NativeSelect.Root
						id="opt-goal"
						value={r.goal.goalId}
						onchange={(e: Event) => {
							const v = eventValue(e);
							set({ goal: r.goals.find((g) => g.id === v)?.primary ? null : v });
						}}
					>
						{#each r.goals as g (g.id)}
							<NativeSelect.Option value={g.id}>
								{g.name}{g.primary ? ' (primary)' : ''}
							</NativeSelect.Option>
						{/each}
					</NativeSelect.Root>
				</div>
			{/if}
		</div>

		<Section
			held={results}
			title="Results for “{r.goal.name}”"
			description={type === 'test'
				? 'Each variation against the base. Confidence is how sure Webflow is that a difference isn’t chance; 95% or more is usually trusted.'
				: type === 'aiOptimize'
					? 'How each variation converts, and how much traffic Webflow’s AI is sending it.'
					: 'How each audience’s variation converts.'}
		>
			{@const data = results.data}
			<div class="overflow-x-auto">
				<Table.Root>
					<Table.Header>
						<Table.Row>
							<Table.Head>Variation</Table.Head>
							<Table.Head class="text-end">Sessions</Table.Head>
							<Table.Head class="text-end">Conversions</Table.Head>
							<Table.Head class="text-end">Rate</Table.Head>
							{#if hasValue}<Table.Head class="text-end">Value</Table.Head>{/if}
							{#if type === 'test'}
								<Table.Head class="text-end">Lift</Table.Head>
								<Table.Head class="text-end">Confidence</Table.Head>
							{:else if type === 'aiOptimize'}
								<Table.Head class="text-end">AI weight</Table.Head>
							{/if}
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each data.variations as v, i (v.variationId)}
							<Table.Row>
								<Table.Cell>
									<span class="flex items-center gap-2">
										<svg width="10" height="10" aria-hidden="true" class="shrink-0">
											<circle cx="5" cy="5" r="4" fill={seriesColor(i)} />
										</svg>
										<span class="font-medium">{v.name}</span>
										{#if compares && v.comparison?.isBaseline && v.name
												.trim()
												.toLowerCase() !== 'base'}
											<Badge variant="outline">Base</Badge>
										{/if}
										{#if v.comparison?.isWinner}
											<Badge><Icon name="TrophyIcon" />Winner</Badge>
										{/if}
									</span>
								</Table.Cell>
								<Table.Cell class="text-end tabular-nums">{formatCount(v.sessions)}</Table.Cell>
								<Table.Cell class="text-end tabular-nums">
									{formatCount(v.conversions)}
								</Table.Cell>
								<Table.Cell class="text-end tabular-nums">
									{formatPercent(v.conversionRate, 1)}
								</Table.Cell>
								{#if hasValue}
									<Table.Cell class="text-end tabular-nums">
										{v.value === undefined ? '—' : formatUsd(v.value)}
									</Table.Cell>
								{/if}
								{#if type === 'test'}
									<Table.Cell class="text-end tabular-nums">
										{v.comparison?.lift === undefined ? '—' : formatChange(v.comparison.lift)}
									</Table.Cell>
									<Table.Cell class="text-end tabular-nums">
										{v.comparison?.statisticalSignificance === undefined
											? '—'
											: formatPercent(v.comparison.statisticalSignificance)}
									</Table.Cell>
								{:else if type === 'aiOptimize'}
									<Table.Cell class="text-end tabular-nums">
										{v.comparison?.strength === undefined
											? '—'
											: formatPercent(v.comparison.strength)}
									</Table.Cell>
								{/if}
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			</div>
		</Section>

		<Section
			held={results}
			title="Conversion rate over time"
			description={trendNote(r.trend.timeZone, r.trend.granularity)}
		>
			{@const data = results.data}
			<TimeSeries
				label="Conversion rate by variation for {data.goal.name}"
				format={(v: number) => formatPercent(v, 1)}
				tickFormat={(v: number) => formatPercent(v)}
				timeZone={data.trend.timeZone}
				granularity={data.trend.granularity === 'weekly' ? 'week' : 'day'}
				series={data.variations.map((v, i) => ({
					key: v.variationId,
					label: v.name,
					color: seriesColor(i),
					points: data.trend.series.map((s) => ({
						date: s.date,
						value: s.rates[v.variationId] ?? null
					}))
				}))}
			/>
		</Section>

		{#if r.dimensions.length}
			<Section
				held={audience}
				title="By audience"
				description="Conversion rate for each group of visitors."
				skeleton={180}
			>
				{#snippet actions()}
					<Choice
						label="Group visitors by"
						options={r.dimensions.map((d) => ({ value: d.id, label: d.name }))}
						value={groupBy}
						onchange={(v: string | null) => set({ by: v === r.dimensions[0]?.id ? null : v })}
					/>
				{/snippet}
				{@const a = audience.data!}
				{@const segments = [
					...new Map(
						a.variations.flatMap((v) => v.segments.map((s) => [s.segment, s.segmentLabel]))
					)
				]}
				{#if segments.length === 0}
					<p class="text-sm text-muted-foreground">Not enough visitors to split yet.</p>
				{:else}
					<div class="overflow-x-auto">
						<Table.Root>
							<Table.Header>
								<Table.Row>
									<Table.Head>{a.dimension.name}</Table.Head>
									{#each a.variations as v (v.id)}
										<Table.Head class="text-end">{v.name}</Table.Head>
									{/each}
								</Table.Row>
							</Table.Header>
							<Table.Body>
								{#each segments as [key, label] (key)}
									<Table.Row>
										<Table.Cell class="font-medium">{label}</Table.Cell>
										{#each a.variations as v (v.id)}
											{@const s = v.segments.find((x) => x.segment === key)}
											<Table.Cell class="text-end tabular-nums">
												{#if s}
													{formatPercent(s.conversionRate, 1)}
													<span class="block text-xs text-muted-foreground">
														{[
															`${formatCount(s.sessions)} sessions`,
															s.lift === undefined ? null : formatChange(s.lift)
														]
															.filter(Boolean)
															.join(' · ')}
													</span>
												{:else}
													—
												{/if}
											</Table.Cell>
										{/each}
									</Table.Row>
								{/each}
							</Table.Body>
						</Table.Root>
					</div>
				{/if}
			</Section>
		{/if}
	{/if}
</div>
