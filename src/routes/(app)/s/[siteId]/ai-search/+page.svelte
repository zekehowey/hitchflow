<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import * as Alert from '#lib/components/ui/alert/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import * as Sheet from '#lib/components/ui/sheet/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import Section from '#lib/components/analytics/section.svelte';
	import Choice from '#lib/components/analytics/choice.svelte';
	import TimeSeries from '#lib/components/charts/time-series.svelte';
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
		ENGINE_LABEL,
		ENGINES,
		formatCount,
		formatPercent,
		formatPoints,
		isRange,
		PRIORITIES,
		PRIORITY_LABEL,
		RANGE_LABEL,
		RANGES,
		ruleLabel,
		type Engine,
		type Priority
	} from '#lib/analytics.js';
	import { getSite } from '#lib/remote/app.remote.js';
	import {
		aeoAnswer,
		aeoAnswers,
		aeoBotPages,
		aeoCitations,
		aeoPromptList,
		aeoRecommendationList,
		aeoSummary
	} from '#lib/remote/analytics.remote.js';

	const siteId = $derived(page.params.siteId!);
	const site = $derived(getSite(siteId));
	const hasRecommendations = $derived(!!site.current?.analytics?.recommendations);
	const params = $derived(page.url.searchParams);
	const range = $derived.by(() => {
		const r = params.get('range');
		return isRange(r) ? r : DEFAULT_RANGE;
	});
	const engine = $derived.by(() => {
		const e = params.get('engine');
		return (ENGINES as readonly string[]).includes(e ?? '') ? (e as Engine) : null;
	});
	type Tab = 'overview' | 'prompts' | 'recommendations';
	const tab = $derived.by((): Tab => {
		const t = params.get('tab');
		if (t === 'prompts') return t;
		if (t === 'recommendations' && hasRecommendations) return t;
		return 'overview';
	});
	const REC_FILTERS = ['active', 'applied', 'dismissed'] as const;
	type RecFilter = (typeof REC_FILTERS)[number];
	const recStatus = $derived.by((): RecFilter => {
		const s = params.get('status');
		return (REC_FILTERS as readonly string[]).includes(s ?? '') ? (s as RecFilter) : 'active';
	});
	const tz = browserTimeZone();
	const args = $derived({ siteId, range, tz, engine });
	const scope = $derived(
		`${RANGE_LABEL[range].toLowerCase()}${engine ? `, ${ENGINE_LABEL[engine]} only` : ''}`
	);

	// One analytics request at a time: each section asks once the one before has its answer.
	const summaryQ = $derived(tab === 'overview' ? aeoSummary(args) : null);
	const summary = new Held(
		() => summaryQ,
		() => siteId
	);
	const citationsQ = $derived(summaryQ?.ready ? aeoCitations(args) : null);
	const citations = new Held(
		() => citationsQ,
		() => siteId
	);
	const botsQ = $derived(citations.done ? aeoBotPages({ siteId, range, tz }) : null);
	const bots = new Held(
		() => botsQ,
		() => siteId
	);
	const promptsQ = $derived(
		tab === 'prompts' ? aeoPromptList({ siteId, status: 'current' }) : null
	);
	const prompts = new Held(
		() => promptsQ,
		() => siteId
	);
	const recsQ = $derived(
		tab === 'recommendations' ? aeoRecommendationList({ siteId, status: recStatus }) : null
	);
	const recs = new Held(
		() => recsQ,
		() => siteId
	);

	// The answers sheet: one question's answers (or all), then one answer in full.
	let sheet = $state<{ promptId: string | null; text: string } | null>(null);
	let cursors = $state<string[]>([]);
	let answerId = $state<string | null>(null);
	const answersQ = $derived(
		sheet ? aeoAnswers({ ...args, promptId: sheet.promptId, cursor: cursors.at(-1) ?? null }) : null
	);
	const answerQ = $derived(sheet && answerId ? aeoAnswer({ siteId, answerId }) : null);
	function openAnswers(promptId: string | null, text: string) {
		cursors = [];
		answerId = null;
		sheet = { promptId, text };
	}

	function set(next: Record<string, string | null>) {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a throwaway copy
		const p = new URLSearchParams(page.url.search);
		for (const [name, value] of Object.entries(next)) {
			if (value === null) p.delete(name);
			else p.set(name, value);
		}
		const q = p.toString();
		void goto(`/s/${siteId}/ai-search${q ? `?${q}` : ''}`, { replace: true, reset: false });
	}

	const compared = $derived(comparedTo(range));

	/** A cited address as a link, only when it's an ordinary web address. */
	function webLink(raw: string): { href: string; host: string; path: string } | null {
		try {
			const u = new URL(raw);
			if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
			return {
				href: u.href,
				host: u.hostname.replace(/^www\./, ''),
				path: u.pathname === '/' ? '' : u.pathname
			};
		} catch {
			return null;
		}
	}

	const PRIORITY_VARIANT: Record<Priority, 'destructive' | 'default' | 'secondary' | 'outline'> = {
		critical: 'destructive',
		high: 'default',
		medium: 'secondary',
		low: 'outline'
	};
</script>

<PageHeader
	title="AI search"
	description="How answer engines like ChatGPT and Claude talk about and cite the site."
/>

<div class="flex flex-col gap-4 p-4 md:p-6">
	<Tabs.Root
		value={tab}
		onValueChange={(v: string) => set({ tab: v === 'overview' ? null : v, status: null })}
	>
		<Tabs.List>
			<Tabs.Trigger value="overview">Overview</Tabs.Trigger>
			<Tabs.Trigger value="prompts">Questions</Tabs.Trigger>
			{#if hasRecommendations}
				<Tabs.Trigger value="recommendations">Recommendations</Tabs.Trigger>
			{/if}
		</Tabs.List>
	</Tabs.Root>

	{#if tab !== 'recommendations'}
		<div class="flex flex-wrap items-center gap-x-4 gap-y-2">
			{#if tab === 'overview'}
				<Choice
					label="Date range"
					options={(Object.keys(RANGES) as (keyof typeof RANGES)[]).map((r) => ({
						value: r,
						label: RANGE_LABEL[r]
					}))}
					value={range}
					onchange={(r: string | null) => set({ range: r === DEFAULT_RANGE ? null : r })}
				/>
			{/if}
			<Choice
				label="Answer engine"
				options={[
					{ value: null, label: 'All engines' },
					...ENGINES.map((e) => ({ value: e, label: ENGINE_LABEL[e] }))
				]}
				value={engine}
				onchange={(e: string | null) => set({ engine: e })}
			/>
			{#if tab === 'overview' && summary.data}
				<span
					class="text-xs text-muted-foreground sm:ms-auto"
					title="Reports are kept for 15 minutes. Fetched {formatDateTime(summary.data.updatedAt)}"
				>
					Updated {timeAgo(summary.data.updatedAt, clock.now)}
				</span>
			{/if}
		</div>
	{/if}

	{#if tab === 'overview'}
		{#if summaryQ?.error && !summary.data}
			<Empty.Root class="border">
				<Empty.Header>
					<Empty.Media variant="icon"><Icon name="SparklesIcon" /></Empty.Media>
					<Empty.Title>AI search unavailable</Empty.Title>
					<Empty.Description>{errorMessage(summaryQ.error)}</Empty.Description>
				</Empty.Header>
				<Empty.Content>
					<Button variant="outline" size="sm" onclick={() => void summaryQ?.refresh()}>
						Try again
					</Button>
				</Empty.Content>
			</Empty.Root>
		{:else}
			{#if summary.data?.brandMissing}
				<Alert.Root>
					<Icon name="InfoIcon" />
					<Alert.Title>Visibility needs the organization’s name</Alert.Title>
					<Alert.Description>
						Webflow counts how often answers mention you by name. Add the organization’s name in the
						site’s AEO settings in Webflow; bot visits and citations work without it.
					</Alert.Description>
				</Alert.Root>
			{/if}

			<div class="grid gap-3 transition-opacity sm:grid-cols-2" class:opacity-60={summary.stale}>
				{#if summary.data}
					{@const s = summary.data}
					<StatTile
						label="Visibility"
						value={s.visibility === null ? '—' : formatPercent(s.visibility)}
						delta={s.visibility !== null && s.visibilityBefore !== null
							? s.visibility - s.visibilityBefore
							: null}
						formatDelta={formatPoints}
						compared={compared ?? undefined}
						hint={s.brandMissing
							? 'Needs the organization’s name'
							: s.brandNames.length
								? `Answers mentioning ${s.brandNames.join(' or ')}`
								: undefined}
					/>
					<StatTile
						label="AI bot requests"
						value={formatCount(s.botRequests)}
						delta={change(s.botRequests, s.botRequestsBefore)}
						compared={compared ?? undefined}
						hint="Pages fetched by AI crawlers and agents"
					/>
				{:else}
					<Skeleton class="h-28 w-full rounded-lg" />
					<Skeleton class="h-28 w-full rounded-lg" />
				{/if}
			</div>

			{#if !summary.data?.brandMissing}
				<Section
					held={summary}
					title="Visibility over time"
					description="Share of answers that mention {summary.data?.brandNames.length
						? summary.data.brandNames.join(' or ')
						: 'you'}, {scope}."
				>
					{@const s = summary.data!}
					<TimeSeries
						label="Visibility, {scope}"
						format={(v: number) => formatPercent(v, 1)}
						tickFormat={(v: number) => formatPercent(v)}
						max={Math.min(1, Math.max(0.1, ...s.series.map((p) => p.value)) * 1.1)}
						granularity={s.granularity}
						series={[
							{
								key: 'visibility',
								label: 'Visibility',
								points: s.series.map((p) => ({ date: p.date, value: p.value }))
							}
						]}
					/>
				</Section>
			{/if}

			<div class="grid gap-4 xl:grid-cols-2">
				<Section
					held={summary}
					title="Topics"
					description="Questions are grouped by topic. Visibility is how often answers mention you; cited is how often they link to the site."
					skeleton={180}
				>
					{@const s = summary.data!}
					{#if s.topics.length === 0}
						<p class="text-sm text-muted-foreground">No answers in this period yet.</p>
					{:else}
						<Table.Root>
							<Table.Header>
								<Table.Row>
									<Table.Head>Topic</Table.Head>
									<Table.Head class="text-end">Visibility</Table.Head>
									<Table.Head class="text-end">Cited</Table.Head>
								</Table.Row>
							</Table.Header>
							<Table.Body>
								{#each s.topics as t (t.id)}
									<Table.Row>
										<Table.Cell class="w-full max-w-0 truncate" title={t.name}>
											{t.name}
										</Table.Cell>
										<Table.Cell class="text-end tabular-nums">
											{t.visibility === null ? '—' : formatPercent(t.visibility)}
										</Table.Cell>
										<Table.Cell class="text-end tabular-nums">
											{t.citationRate === null ? '—' : formatPercent(t.citationRate)}
										</Table.Cell>
									</Table.Row>
								{/each}
							</Table.Body>
						</Table.Root>
					{/if}
				</Section>

				<Section
					held={citations}
					title="Most cited sources"
					description="Share of all citations in answers, {scope}."
					skeleton={260}
				>
					{@const c = citations.data!}
					{@const own = summary.data?.domains ?? []}
					{#if c.domains.length === 0}
						<p class="text-sm text-muted-foreground">No citations in this period.</p>
					{:else}
						<BarList
							label="Cited domains by share of citations"
							format={(v: number) => formatPercent(v, 1)}
							rows={c.domains.map((d) => ({
								key: d.domain,
								label: d.domain,
								detail: own.includes(d.domain)
									? 'your site'
									: d.distinctPaths
										? `${d.distinctPaths} pages`
										: null,
								value: d.share
							}))}
						/>
						{@const mine = c.domains.filter((d) => d.paths.length)}
						{#each mine as d (d.domain)}
							<div class="mt-4 flex flex-col gap-1">
								<h3 class="text-sm font-medium">Your most cited pages on {d.domain}</h3>
								<ul class="flex flex-col gap-1 text-sm">
									{#each d.paths as p (p.path)}
										<li class="flex justify-between gap-3">
											<span class="min-w-0 truncate" title={p.path}>
												{p.title ?? p.path}
												{#if p.title}<span class="text-xs text-muted-foreground">
														· {p.path}
													</span>{/if}
											</span>
											<span class="shrink-0 tabular-nums">{formatPercent(p.share, 1)}</span>
										</li>
									{/each}
								</ul>
							</div>
						{/each}
					{/if}
				</Section>
			</div>

			<div class="grid gap-4 xl:grid-cols-2">
				<Section
					held={citations}
					title="Answers citing competitors instead"
					description="Recent answers that linked to {citations.data?.competitorDomains.join(
						', '
					) || 'a competitor'} but not to you."
					skeleton={220}
				>
					{@const c = citations.data!}
					{#if c.competitorAnswers.length === 0}
						<p class="text-sm text-muted-foreground">None in this period.</p>
					{:else}
						<ul class="flex flex-col divide-y">
							{#each c.competitorAnswers as a, i (i)}
								<li class="flex flex-col gap-1 py-2.5">
									<span class="text-sm font-medium">{a.prompt ?? 'A tracked question'}</span>
									<span class="text-xs text-muted-foreground">
										{[a.engine, timeAgo(a.at, clock.now), a.topic].filter(Boolean).join(' · ')}
									</span>
									<span class="flex flex-wrap gap-x-3 gap-y-1 text-xs">
										{#each a.citations as raw (raw)}
											{@const link = webLink(raw)}
											{#if link}
												<a
													href={link.href}
													target="_blank"
													rel="noopener noreferrer nofollow"
													class="underline-offset-4 hover:underline"
													title={link.href}
												>
													{link.host}
												</a>
											{/if}
										{/each}
									</span>
								</li>
							{/each}
						</ul>
					{/if}
				</Section>

				<Section
					held={bots}
					title="Pages AI bots read most"
					description="Requests from AI crawlers and agents, {RANGE_LABEL[range].toLowerCase()}."
					skeleton={220}
				>
					{@const b = bots.data!}
					{#if b.pages.length === 0}
						<p class="text-sm text-muted-foreground">No AI bot visits in this period.</p>
					{:else}
						<BarList
							label="Pages by AI bot requests"
							format={formatCount}
							rows={b.pages.map((p, i) => ({
								key: `${p.pageId ?? 'other'}:${p.itemSlug ?? ''}:${i}`,
								label: p.title ?? 'Other files and pages',
								detail: p.itemSlug ? `/${p.itemSlug}` : null,
								value: p.requests
							}))}
						/>
					{/if}
				</Section>
			</div>
		{/if}
	{:else if tab === 'prompts'}
		<Section
			held={prompts}
			title="Questions Webflow asks"
			description="Every day Webflow asks the answer engines these questions and records what they say. Choose one to read the answers."
			skeleton={300}
		>
			{#snippet actions()}
				<Button size="sm" variant="outline" onclick={() => openAnswers(null, 'All questions')}>
					Recent answers
				</Button>
			{/snippet}
			{@const data = prompts.data!}
			{#if data.prompts.length === 0}
				<p class="text-sm text-muted-foreground">
					No questions yet. They’re set up in Webflow’s AEO settings.
				</p>
			{:else}
				<ul class="flex flex-col divide-y">
					{#each data.prompts as p (p.id)}
						<li>
							<button
								type="button"
								class="flex w-full items-center gap-3 rounded-md px-2 py-2.5 text-start hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
								onclick={() => openAnswers(p.id, p.text)}
							>
								<span class="min-w-0 flex-1">
									<span class="block text-sm font-medium">{p.text}</span>
									<span class="block text-xs text-muted-foreground">
										{[p.topic, p.lastRunAt ? `asked ${timeAgo(p.lastRunAt, clock.now)}` : null]
											.filter(Boolean)
											.join(' · ')}
									</span>
								</span>
								{#if p.status !== 'active'}
									<Badge variant="outline" class="capitalize">{p.status}</Badge>
								{/if}
								<Icon name="ChevronRightIcon" class="size-4 text-muted-foreground" />
							</button>
						</li>
					{/each}
				</ul>
			{/if}
		</Section>
	{:else}
		<div class="flex flex-wrap items-center gap-x-4 gap-y-2">
			<Choice
				label="Status"
				options={[
					{ value: 'active', label: 'To do' },
					{ value: 'applied', label: 'Applied' },
					{ value: 'dismissed', label: 'Dismissed' }
				]}
				value={recStatus}
				onchange={(s: string | null) => set({ status: s === 'active' ? null : s })}
			/>
			<span class="text-xs text-muted-foreground sm:ms-auto">
				Read-only here: apply or dismiss recommendations in Webflow.
			</span>
		</div>
		{#if recs.error && !recs.data}
			<Empty.Root class="border">
				<Empty.Header>
					<Empty.Media variant="icon"><Icon name="LightbulbIcon" /></Empty.Media>
					<Empty.Title>Recommendations unavailable</Empty.Title>
					<Empty.Description>{errorMessage(recs.error)}</Empty.Description>
				</Empty.Header>
			</Empty.Root>
		{:else if !recs.data}
			<Skeleton class="h-24 w-full" />
			{#each { length: 3 } as _, i (i)}<Skeleton class="h-32 w-full" />{/each}
		{:else}
			{@const data = recs.data}
			<div class="flex flex-col gap-4 transition-opacity" class:opacity-60={recs.stale}>
				<div class="flex flex-wrap items-center gap-2 text-sm">
					<span class="font-medium">{data.summary.active} to do</span>
					{#each PRIORITIES as p (p)}
						{#if data.summary.activeByPriority[p]}
							<Badge variant={PRIORITY_VARIANT[p]}>
								{data.summary.activeByPriority[p]}
								{PRIORITY_LABEL[p].toLowerCase()}
							</Badge>
						{/if}
					{/each}
					<span class="text-muted-foreground">
						· {data.summary.applied} applied · {data.summary.dismissed} dismissed
					</span>
				</div>
				{#if data.items.length === 0}
					<Empty.Root class="border">
						<Empty.Header>
							<Empty.Media variant="icon"><Icon name="CircleCheckIcon" /></Empty.Media>
							<Empty.Title>Nothing here</Empty.Title>
							<Empty.Description>
								{recStatus === 'active'
									? 'No recommendations to work on right now.'
									: `No ${recStatus} recommendations.`}
							</Empty.Description>
						</Empty.Header>
					</Empty.Root>
				{:else}
					{#each data.items as r (r.id)}
						<Card.Root>
							<Card.Header>
								<Card.Title class="flex flex-wrap items-center gap-2">
									{ruleLabel(r.rule)}
									<Badge variant={PRIORITY_VARIANT[r.priority]}>{PRIORITY_LABEL[r.priority]}</Badge>
								</Card.Title>
								<Card.Description>
									{#if r.page}
										{#if data.canOpenPages}
											<a href="/s/{siteId}/pages/{r.page.id}" class="underline underline-offset-4">
												{r.page.title ?? 'A page'}
											</a>
										{:else}
											{r.page.title ?? 'A page'}
										{/if}
										{#if r.page.path}<span> · {r.page.path}</span>{/if}
									{:else if r.target?.kind === 'asset'}
										An image or file
									{:else if r.target?.kind === 'cms_item'}
										A CMS item
									{:else}
										The whole site
									{/if}
									· {timeAgo(r.at, clock.now)}
								</Card.Description>
							</Card.Header>
							<Card.Content class="flex flex-col gap-3 text-sm">
								{#if r.evidence}<p>{r.evidence}</p>{/if}
								{#if r.proposal}
									<div class="flex flex-col gap-1">
										<span class="text-xs font-medium text-muted-foreground">
											{r.proposal.label}
										</span>
										<pre
											class="max-h-60 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap">{r
												.proposal.value}</pre>
									</div>
								{/if}
								{#if r.action}<p class="text-muted-foreground">{r.action}</p>{/if}
							</Card.Content>
						</Card.Root>
					{/each}
				{/if}
			</div>
		{/if}
	{/if}
</div>

<Sheet.Root
	open={sheet !== null}
	onOpenChange={(o) => {
		if (!o) {
			sheet = null;
			answerId = null;
		}
	}}
>
	<Sheet.Content class="w-full overflow-y-auto sm:max-w-lg">
		<Sheet.Header>
			<Sheet.Title>{sheet?.text ?? ''}</Sheet.Title>
			<Sheet.Description>
				{answerId ? 'The full answer.' : `Answers, newest first, ${scope}.`}
			</Sheet.Description>
		</Sheet.Header>
		<div class="flex flex-col gap-3 px-4 pb-6">
			{#if answerId}
				<Button variant="ghost" size="sm" class="self-start" onclick={() => (answerId = null)}>
					<Icon name="ArrowLeftIcon" />All answers
				</Button>
				{#if answerQ?.error}
					<p class="text-sm text-destructive" role="alert">{errorMessage(answerQ.error)}</p>
				{:else if !answerQ?.current}
					<Skeleton class="h-64 w-full" />
				{:else}
					{@const a = answerQ.current}
					<div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
						<span class="font-medium text-foreground">{a.engine}</span>
						<span>{formatDateTime(a.at)}</span>
						{#if a.mentions.length}
							<Badge variant="secondary">Mentions {a.mentions.join(', ')}</Badge>
						{/if}
					</div>
					{#if a.prompt}<p class="text-sm font-medium">{a.prompt}</p>{/if}
					<p class="text-sm whitespace-pre-wrap">{a.text ?? 'No answer text.'}</p>
					{#if !a.full}
						<p class="text-xs text-muted-foreground">Webflow only kept the start of this answer.</p>
					{/if}
					{#if a.citations.length}
						<div class="flex flex-col gap-1">
							<span class="text-xs font-medium text-muted-foreground">Sources</span>
							<ul class="flex flex-col gap-1 text-sm">
								{#each a.citations as raw (raw)}
									{@const link = webLink(raw)}
									{#if link}
										<li class="truncate">
											<a
												href={link.href}
												target="_blank"
												rel="noopener noreferrer nofollow"
												class="underline-offset-4 hover:underline"
												title={link.href}
											>
												{link.host}<span class="text-muted-foreground">{link.path}</span>
											</a>
										</li>
									{/if}
								{/each}
							</ul>
						</div>
					{/if}
				{/if}
			{:else if answersQ?.error}
				<p class="text-sm text-destructive" role="alert">{errorMessage(answersQ.error)}</p>
			{:else if !answersQ?.current}
				{#each { length: 4 } as _, i (i)}<Skeleton class="h-24 w-full" />{/each}
			{:else if answersQ.current.answers.length === 0}
				<p class="text-sm text-muted-foreground">No answers in this period.</p>
			{:else}
				{@const list = answersQ.current}
				<ul class="flex flex-col gap-2">
					{#each list.answers as a (a.id)}
						<li>
							<button
								type="button"
								class="flex w-full flex-col gap-1 rounded-lg border p-3 text-start hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
								onclick={() => (answerId = a.id)}
							>
								<span class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
									<span class="font-medium text-foreground">{a.engine}</span>
									<span>{timeAgo(a.at, clock.now)}</span>
									{#if a.mentions.length}
										<Badge variant="secondary">Mentions you</Badge>
									{/if}
									{#if !a.ok}<Badge variant="outline">Didn’t finish</Badge>{/if}
								</span>
								{#if !sheet?.promptId && a.prompt}
									<span class="text-sm font-medium">{a.prompt}</span>
								{/if}
								{#if a.preview}
									<span class="line-clamp-3 text-sm text-muted-foreground">{a.preview}</span>
								{/if}
							</button>
						</li>
					{/each}
				</ul>
				<div class="flex justify-between gap-2">
					<Button
						variant="outline"
						size="sm"
						disabled={cursors.length === 0}
						onclick={() => (cursors = cursors.slice(0, -1))}
					>
						<Icon name="ChevronLeftIcon" />Newer
					</Button>
					<Button
						variant="outline"
						size="sm"
						disabled={!list.nextCursor}
						onclick={() => list.nextCursor && (cursors = [...cursors, list.nextCursor])}
					>
						Older<Icon name="ChevronRightIcon" />
					</Button>
				</div>
			{/if}
		</div>
	</Sheet.Content>
</Sheet.Root>
