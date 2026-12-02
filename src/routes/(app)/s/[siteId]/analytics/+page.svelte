<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import * as Sheet from '#lib/components/ui/sheet/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import Section from '#lib/components/analytics/section.svelte';
	import Choice from '#lib/components/analytics/choice.svelte';
	import TimeSeries from '#lib/components/charts/time-series.svelte';
	import Sparkline from '#lib/components/charts/sparkline.svelte';
	import BarList from '#lib/components/charts/bar-list.svelte';
	import StatTile from '#lib/components/charts/stat-tile.svelte';
	import { Held } from '#lib/held.svelte.js';
	import { errorMessage } from '#lib/errors.js';
	import { clock, formatDateTime, timeAgo } from '#lib/time.js';
	import {
		browserTimeZone,
		change,
		comparedTo,
		DEFAULT_RANGE,
		DEVICE_LABEL,
		DEVICES,
		formatCount,
		formatDuration,
		formatUsd,
		isRange,
		METRIC_LABEL,
		METRICS,
		RANGE_LABEL,
		RANGES,
		type Device,
		type Metric
	} from '#lib/analytics.js';
	import {
		analyzeEvents,
		analyzeGoals,
		analyzePageFlow,
		analyzePages,
		analyzeSources,
		analyzeSummary
	} from '#lib/remote/analytics.remote.js';

	const siteId = $derived(page.params.siteId!);
	const range = $derived.by(() => {
		const r = page.url.searchParams.get('range');
		return isRange(r) ? r : DEFAULT_RANGE;
	});
	const device = $derived.by(() => {
		const d = page.url.searchParams.get('device');
		return (DEVICES as readonly string[]).includes(d ?? '') ? (d as Device) : null;
	});
	const metric = $derived.by(() => {
		const m = page.url.searchParams.get('metric');
		return (METRICS as readonly string[]).includes(m ?? '') ? (m as Metric) : 'session';
	});
	const tz = browserTimeZone();
	const args = $derived({ siteId, range, tz, device });

	// Webflow answers one analytics request at a time, so each section asks once the one before
	// it has its answer: the numbers at the top first.
	const summaryQ = $derived(analyzeSummary(args));
	const summary = new Held(
		() => summaryQ,
		() => siteId
	);
	const pagesQ = $derived(summaryQ.ready ? analyzePages(args) : null);
	const pages = new Held(
		() => pagesQ,
		() => siteId
	);
	const sourcesQ = $derived(pages.done ? analyzeSources(args) : null);
	const sources = new Held(
		() => sourcesQ,
		() => siteId
	);
	const eventsQ = $derived(sources.done ? analyzeEvents(args) : null);
	const events = new Held(
		() => eventsQ,
		() => siteId
	);
	const goalsQ = $derived(events.done ? analyzeGoals(args) : null);
	const goals = new Held(
		() => goalsQ,
		() => siteId
	);

	type FlowPage = {
		pageId: string;
		title: string;
		collectionId: string | null;
		itemSlug: string | null;
	};
	let flow = $state<FlowPage | null>(null);
	const flowQ = $derived(
		flow
			? analyzePageFlow({
					...args,
					pageId: flow.pageId,
					collectionId: flow.collectionId,
					itemSlug: flow.itemSlug
				})
			: null
	);

	function set(name: string, value: string | null, fallback?: string) {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a throwaway copy
		const params = new URLSearchParams(page.url.search);
		if (value === null || value === fallback) params.delete(name);
		else params.set(name, value);
		const q = params.toString();
		void goto(`/s/${siteId}/analytics${q ? `?${q}` : ''}`, {
			replace: true,
			reset: false
		});
	}

	const compared = $derived(comparedTo(range));
	const scope = $derived(
		`${RANGE_LABEL[range].toLowerCase()}${device ? `, ${DEVICE_LABEL[device].toLowerCase()} only` : ''}`
	);
	const tileLabel = (m: Metric) => (m === 'user' ? 'Daily visitors' : METRIC_LABEL[m]);
	const chartTitle = (m: Metric) => (m === 'user' ? 'Visitors' : METRIC_LABEL[m]) + ' per day';

	type SourceKey = 'trafficSource' | 'referrer' | 'country' | 'deviceType' | 'utmCampaign';
	const SOURCE_TABS: { key: SourceKey; label: string }[] = [
		{ key: 'trafficSource', label: 'Channels' },
		{ key: 'referrer', label: 'Referrers' },
		{ key: 'country', label: 'Countries' },
		{ key: 'deviceType', label: 'Devices' },
		{ key: 'utmCampaign', label: 'Campaigns' }
	];
	let sourceTab = $state<SourceKey>('trafficSource');
	const sourceTabs = $derived(SOURCE_TABS.filter((t) => !(device && t.key === 'deviceType')));
	$effect(() => {
		if (!sourceTabs.some((t) => t.key === sourceTab)) sourceTab = 'trafficSource';
	});
</script>

<PageHeader title="Analytics" description="Visitors to the published site, from Webflow Analyze." />

<div class="flex flex-col gap-4 p-4 md:p-6">
	<div class="flex flex-wrap items-center gap-x-4 gap-y-2">
		<Choice
			label="Date range"
			options={(Object.keys(RANGES) as (keyof typeof RANGES)[]).map((r) => ({
				value: r,
				label: RANGE_LABEL[r]
			}))}
			value={range}
			onchange={(r: string | null) => set('range', r, DEFAULT_RANGE)}
		/>
		<Choice
			label="Device"
			options={[
				{ value: null, label: 'All devices' },
				...DEVICES.map((d) => ({ value: d, label: DEVICE_LABEL[d] }))
			]}
			value={device}
			onchange={(d: string | null) => set('device', d)}
		/>
		{#if summary.data}
			<span
				class="text-xs text-muted-foreground sm:ms-auto"
				title="Reports are kept for 15 minutes. Fetched {formatDateTime(summary.data.updatedAt)}"
			>
				Updated {timeAgo(summary.data.updatedAt, clock.now)}
			</span>
		{/if}
	</div>

	{#if summaryQ.error && !summary.data}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="ChartLineIcon" /></Empty.Media>
				<Empty.Title>Analytics unavailable</Empty.Title>
				<Empty.Description>{errorMessage(summaryQ.error)}</Empty.Description>
			</Empty.Header>
			<Empty.Content>
				<Button variant="outline" size="sm" onclick={() => void summaryQ.refresh()}>
					Try again
				</Button>
			</Empty.Content>
		</Empty.Root>
	{:else}
		<div
			class="grid grid-cols-2 gap-3 transition-opacity lg:grid-cols-4"
			class:opacity-60={summary.stale}
		>
			{#if summary.data}
				{@const s = summary.data}
				{#each METRICS as m (m)}
					{@const v = s.metrics[m]}
					<StatTile
						label={tileLabel(m)}
						value={formatCount(Math.round(v.total))}
						delta={change(v.total, v.previous)}
						compared={compared ?? undefined}
						hint={compared ? undefined : 'No earlier period to compare'}
						selected={metric === m}
						onclick={() => set('metric', m, 'session')}
					/>
				{/each}
				<StatTile
					label="Time on page"
					value={s.timeOnPageSeconds === null ? '—' : formatDuration(s.timeOnPageSeconds)}
					hint="Average per page view"
				/>
			{:else}
				{#each { length: 4 } as _, i (i)}<Skeleton class="h-28 w-full rounded-lg" />{/each}
			{/if}
		</div>

		<Section held={summary} title={chartTitle(metric)} description="In your time zone, {scope}.">
			{@const s = summary.data!}
			{@const m = s.metrics[metric]}
			<TimeSeries
				label="{chartTitle(metric)}, {scope}"
				format={formatCount}
				series={[
					{
						key: 'now',
						label: RANGE_LABEL[range],
						points: m.series.map((p) => ({ date: p.date, value: p.count }))
					},
					...(m.previousSeries.length
						? [
								{
									key: 'before',
									label: 'The period before',
									muted: true,
									points: m.previousSeries.map((p) => ({ date: p.date, value: p.count }))
								}
							]
						: [])
				]}
			/>
		</Section>

		<div class="grid gap-4 xl:grid-cols-5">
			<Section
				held={pages}
				title="Top pages"
				description="By page views. Choose a page to see where its visitors came from and went next."
				class="xl:col-span-3"
				skeleton={320}
			>
				{@const data = pages.data!}
				{#if data.pages.length === 0}
					<p class="text-sm text-muted-foreground">No page views in this period.</p>
				{:else}
					<div class="max-h-[28rem] overflow-auto">
						<Table.Root>
							<Table.Header>
								<Table.Row>
									<Table.Head>Page</Table.Head>
									<Table.Head class="text-end">Views</Table.Head>
									<Table.Head class="hidden text-end sm:table-cell">Visitors</Table.Head>
									<Table.Head class="hidden md:table-cell">
										<span class="sr-only">Trend</span>
									</Table.Head>
								</Table.Row>
							</Table.Header>
							<Table.Body>
								{#each data.pages as p (`${p.pageId}:${p.itemSlug ?? ''}`)}
									<Table.Row class="relative">
										<Table.Cell class="w-full max-w-0">
											<button
												type="button"
												class="block max-w-full truncate text-start font-medium after:absolute after:inset-0 focus-visible:outline-none"
												title={p.title}
												onclick={() =>
													(flow = {
														pageId: p.pageId,
														title: p.title,
														collectionId: p.collectionId,
														itemSlug: p.itemSlug
													})}
											>
												{p.title || 'Untitled page'}
											</button>
											{#if p.itemSlug}
												<span class="block truncate text-xs text-muted-foreground">
													/{p.itemSlug}
												</span>
											{/if}
										</Table.Cell>
										<Table.Cell class="text-end tabular-nums">
											{formatCount(p.pageviews)}
										</Table.Cell>
										<Table.Cell class="hidden text-end tabular-nums sm:table-cell">
											{formatCount(p.users)}
										</Table.Cell>
										<Table.Cell class="hidden md:table-cell">
											<Sparkline values={p.series} />
										</Table.Cell>
									</Table.Row>
								{/each}
							</Table.Body>
						</Table.Root>
					</div>
				{/if}
			</Section>

			<Section
				held={sources}
				title="Where visitors come from"
				description="Sessions, {scope}."
				class="xl:col-span-2"
				skeleton={320}
			>
				{@const data = sources.data!}
				<Tabs.Root bind:value={sourceTab}>
					<Tabs.List class="flex h-auto w-full flex-wrap justify-start">
						{#each sourceTabs as t (t.key)}
							<Tabs.Trigger value={t.key}>{t.label}</Tabs.Trigger>
						{/each}
					</Tabs.List>
					{#each sourceTabs as t (t.key)}
						<Tabs.Content value={t.key} class="pt-2">
							{#if data[t.key].length}
								<BarList
									label="{t.label} by sessions"
									format={formatCount}
									rows={data[t.key].map((d) => ({
										key: d.key,
										label: d.name || d.key || 'Unknown',
										value: d.count
									}))}
								/>
							{:else}
								<p class="px-2 text-sm text-muted-foreground">Nothing recorded in this period.</p>
							{/if}
						</Tabs.Content>
					{/each}
				</Tabs.Root>
			</Section>
		</div>

		<div class="grid gap-4 lg:grid-cols-2">
			<Section
				held={goals}
				title="Goals"
				description="Conversions toward the goals set up in Webflow, {scope}."
				skeleton={220}
			>
				{@const data = goals.data!}
				{#if data.goals.length === 0}
					<p class="text-sm text-muted-foreground">
						No goals yet. Goals are set up in Webflow Analyze.
					</p>
				{:else}
					<ul class="flex flex-col divide-y">
						{#each data.goals as g (g.id)}
							<li class="flex items-center gap-3 py-2.5">
								<div class="min-w-0 flex-1">
									<div class="flex flex-wrap items-center gap-2">
										<span class="truncate font-medium">{g.name}</span>
										{#if g.isSiteGoal}<Badge variant="secondary">Site goal</Badge>{/if}
									</div>
									{#if g.valueCents !== null}
										<span class="text-xs text-muted-foreground">
											Worth {formatUsd(g.valueCents)}
										</span>
									{/if}
								</div>
								<Sparkline values={g.series.map((d) => d.count)} />
								<span class="w-16 text-end">
									<span class="block font-semibold tabular-nums">
										{formatCount(g.conversions)}
									</span>
									<span class="block text-xs text-muted-foreground">
										{g.conversions === 1 ? 'conversion' : 'conversions'}
									</span>
								</span>
							</li>
						{/each}
					</ul>
					{#if data.more}
						<p class="pt-2 text-xs text-muted-foreground">
							{data.more} more {data.more === 1 ? 'goal is' : 'goals are'} in Webflow.
						</p>
					{/if}
				{/if}
			</Section>

			<Section
				held={events}
				title="Events"
				description="Clicks, form submissions and custom events, {scope}."
				skeleton={220}
			>
				{@const data = events.data!}
				{#if data.events.length === 0}
					<p class="text-sm text-muted-foreground">No events recorded in this period.</p>
				{:else}
					<div class="max-h-80 overflow-auto">
						<Table.Root>
							<Table.Header>
								<Table.Row>
									<Table.Head>Event</Table.Head>
									<Table.Head class="hidden sm:table-cell">Page</Table.Head>
									<Table.Head class="text-end">Count</Table.Head>
								</Table.Row>
							</Table.Header>
							<Table.Body>
								{#each data.events as e (e.id)}
									<Table.Row>
										<Table.Cell class="w-full max-w-0 truncate" title={e.name ?? e.id}>
											{e.name ?? 'Unnamed event'}
										</Table.Cell>
										<Table.Cell
											class="hidden max-w-40 truncate text-muted-foreground sm:table-cell"
										>
											{e.page ?? '—'}
										</Table.Cell>
										<Table.Cell class="text-end tabular-nums">{formatCount(e.count)}</Table.Cell>
									</Table.Row>
								{/each}
							</Table.Body>
						</Table.Root>
					</div>
				{/if}
			</Section>
		</div>

		<Section
			held={summary}
			title="How far visitors scroll"
			description="Share of page views reaching each depth, {scope}."
			skeleton={120}
		>
			{@const s = summary.data!}
			{#if s.scroll.length === 0}
				<p class="text-sm text-muted-foreground">No scroll data in this period.</p>
			{:else}
				<dl class="grid gap-3 sm:grid-cols-3">
					{#each s.scroll as d (d.pageviewSharePercent)}
						<div class="rounded-lg border p-3">
							<dt class="text-sm text-muted-foreground">
								{d.pageviewSharePercent}% of page views reach
							</dt>
							<dd class="text-lg font-semibold">
								{formatCount(d.depthPixels)} px
								{#if s.windowHeight}
									<span class="text-sm font-normal text-muted-foreground">
										· {(d.depthPixels / s.windowHeight).toFixed(1)} screens
									</span>
								{/if}
							</dd>
						</div>
					{/each}
				</dl>
				{#if s.windowHeight}
					<p class="pt-3 text-xs text-muted-foreground">
						A screen is the average browser window, {formatCount(Math.round(s.windowHeight))} px tall.
					</p>
				{/if}
			{/if}
		</Section>
	{/if}
</div>

<Sheet.Root open={flow !== null} onOpenChange={(o) => !o && (flow = null)}>
	<Sheet.Content class="w-full overflow-y-auto sm:max-w-md">
		<Sheet.Header>
			<Sheet.Title>{flow?.title || 'Page'}</Sheet.Title>
			<Sheet.Description>
				The pages seen just before and just after this one, by sessions, {scope}.
			</Sheet.Description>
		</Sheet.Header>
		<div class="flex flex-col gap-6 px-4 pb-6">
			{#if flowQ?.error}
				<p class="text-sm text-destructive" role="alert">{errorMessage(flowQ.error)}</p>
			{:else if !flowQ?.current}
				<Skeleton class="h-40 w-full" />
				<Skeleton class="h-40 w-full" />
			{:else}
				{#each [{ key: 'previous', title: 'Came from' }, { key: 'next', title: 'Went on to' }] as const as part (part.key)}
					<section class="flex flex-col gap-2">
						<h3 class="text-sm font-medium">{part.title}</h3>
						{#if flowQ.current[part.key].length}
							<BarList
								label="{part.title}, by sessions"
								format={formatCount}
								rows={flowQ.current[part.key].map((p, i) => ({
									key: `${p.pageId}:${i}`,
									label: p.title || 'Untitled page',
									value: p.count
								}))}
							/>
						{:else}
							<p class="text-sm text-muted-foreground">Nothing recorded.</p>
						{/if}
					</section>
				{/each}
			{/if}
		</div>
	</Sheet.Content>
</Sheet.Root>
