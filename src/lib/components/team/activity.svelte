<!--
	The site's activity log in Webflow: what changed in the Designer, the CMS and publishing, who
	changed it (a person, Webflow AI, an app or Webflow itself), newest first, by day. Filters apply
	to what's loaded; older pages load on request.
-->
<script lang="ts">
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { clock, formatDateTime, timeAgo } from '#lib/time.js';
	import { siteActivity } from '#lib/remote/webflow-team.remote.js';
	import {
		ACTIVITY_GROUPS,
		ACTIVITY_PAGE,
		actorLabel,
		eventGroup,
		eventLabel,
		viaLabel,
		type ActivityEvent
	} from '#lib/webflow-team.js';

	let { siteId }: { siteId: string } = $props();

	const first = $derived(siteActivity({ siteId, offset: 0 }));
	/** Offsets of older pages the person asked for. */
	let more = $state<number[]>([]);
	const older = $derived(more.map((offset) => siteActivity({ siteId, offset })));
	const total = $derived(first.current?.total ?? null);
	const events = $derived.by(() => {
		const all = [first, ...older].flatMap((q) => q.current?.events ?? []);
		return all.filter((e, i) => all.findIndex((x) => x.id === e.id) === i);
	});
	const loadingMore = $derived(older.some((q) => !q.ready && !q.error));
	const moreError = $derived(older.find((q) => q.error)?.error);
	const nextOffset = $derived(ACTIVITY_PAGE * (more.length + 1));
	const hasMore = $derived(
		total !== null
			? nextOffset < total
			: (older.at(-1) ?? first).current?.events.length === ACTIVITY_PAGE
	);

	let kind = $state('');
	let who = $state('');
	let search = $state('');
	const people = $derived(
		events
			.map((e) => actorLabel(e))
			.filter((p, i, all) => all.indexOf(p) === i)
			.sort((a, b) => a.localeCompare(b))
	);
	const shown = $derived.by(() => {
		const q = search.trim().toLowerCase();
		return events.filter(
			(e) =>
				(!kind || eventGroup(e.event) === kind) &&
				(!who || actorLabel(e) === who) &&
				(!q ||
					(e.resourceName ?? '').toLowerCase().includes(q) ||
					eventLabel(e).toLowerCase().includes(q))
		);
	});
	const filtering = $derived(!!(kind || who || search.trim()));

	/** Events by day, in the viewer's time zone. */
	const days = $derived.by(() => {
		const out: { key: string; label: string; events: ActivityEvent[] }[] = [];
		const today = new Date(clock.now);
		const yesterday = new Date(clock.now - 86_400_000);
		const key = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
		for (const e of shown) {
			const d = new Date(e.createdOn);
			const k = key(d);
			let day = out.at(-1);
			if (day?.key !== k) {
				day = {
					key: k,
					label:
						k === key(today)
							? 'Today'
							: k === key(yesterday)
								? 'Yesterday'
								: d.toLocaleDateString(undefined, {
										weekday: 'short',
										month: 'short',
										day: 'numeric',
										year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric'
									}),
					events: []
				};
				out.push(day);
			}
			day.events.push(e);
		}
		return out;
	});

	const sentence = (e: ActivityEvent) => {
		const label = eventLabel(e);
		return label.charAt(0).toLowerCase() + label.slice(1);
	};
	const time = (iso: string) =>
		new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
	const SOURCE_BADGES: Record<string, string> = {
		WEBFLOW_AI: 'Webflow AI',
		WEBFLOW_MCP: 'App',
		SYSTEM: 'Automatic'
	};

	function refresh() {
		more = [];
		void first.refresh();
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title>Activity in Webflow</Card.Title>
		<Card.Description>
			What changed in Webflow and who changed it: designs, pages, the CMS, languages and publishing,
			newest first.
		</Card.Description>
		<Card.Action>
			<Button size="sm" variant="outline" disabled={!first.ready && !first.error} onclick={refresh}>
				<Icon name="RefreshCwIcon" />Refresh
			</Button>
		</Card.Action>
	</Card.Header>
	<Card.Content class="grid gap-4">
		<div class="grid gap-3 sm:grid-cols-3">
			<Field.Field>
				<Field.Label for="activity-kind">What</Field.Label>
				<NativeSelect.Root id="activity-kind" bind:value={kind}>
					<NativeSelect.Option value="">Everything</NativeSelect.Option>
					{#each ACTIVITY_GROUPS as g (g.id)}
						<NativeSelect.Option value={g.id}>{g.label}</NativeSelect.Option>
					{/each}
					<NativeSelect.Option value="other">Other</NativeSelect.Option>
				</NativeSelect.Root>
			</Field.Field>
			<Field.Field>
				<Field.Label for="activity-who">Who</Field.Label>
				<NativeSelect.Root id="activity-who" bind:value={who}>
					<NativeSelect.Option value="">Everyone</NativeSelect.Option>
					{#each people as p (p)}
						<NativeSelect.Option value={p}>{p}</NativeSelect.Option>
					{/each}
				</NativeSelect.Root>
			</Field.Field>
			<Field.Field>
				<Field.Label for="activity-search">Search</Field.Label>
				<Input
					id="activity-search"
					type="search"
					placeholder="Page, item or style"
					bind:value={search}
				/>
			</Field.Field>
		</div>

		{#if first.error}
			<div class="flex flex-col items-start gap-2 text-sm" role="alert">
				<p class="text-destructive">{errorMessage(first.error)}</p>
				<Button size="sm" variant="outline" onclick={refresh}>Try again</Button>
			</div>
		{:else if !first.ready}
			<div class="grid gap-3">
				{#each [1, 2, 3, 4, 5, 6] as i (i)}<Skeleton class="h-10 w-full" />{/each}
			</div>
		{:else}
			<p class="text-sm text-muted-foreground" role="status">
				{#if filtering}
					{shown.length} of the {events.length} latest changes match.
				{:else}
					The latest {events.length} of {total ?? events.length} changes.
				{/if}
			</p>
			{#if days.length}
				<div class="grid gap-5">
					{#each days as day (day.key)}
						<section class="grid gap-1" aria-label={day.label}>
							<h3 class="text-xs font-medium text-muted-foreground">{day.label}</h3>
							<ul class="divide-y rounded-lg border">
								{#each day.events as e (e.id)}
									{@const via = viaLabel(e)}
									<li class="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2.5 text-sm">
										<time
											class="w-16 shrink-0 text-xs text-muted-foreground tabular-nums"
											datetime={e.createdOn}
											title="{formatDateTime(e.createdOn)} · {timeAgo(e.createdOn, clock.now)}"
										>
											{time(e.createdOn)}
										</time>
										<span class="min-w-0 flex-1 break-words">
											<span class="font-medium">{actorLabel(e)}</span>
											<span class="text-muted-foreground">{sentence(e)}</span>
											{#if e.resourceName}“{e.resourceName}”{/if}
											{#if e.previousValue && e.newValue}
												<span class="text-muted-foreground">
													({e.previousValue} → {e.newValue})
												</span>
											{/if}
											{#if via}<span class="text-muted-foreground">{via}</span>{/if}
										</span>
										{#if !e.user?.displayName && e.source && SOURCE_BADGES[e.source]}
											<Badge variant="outline">{SOURCE_BADGES[e.source]}</Badge>
										{/if}
									</li>
								{/each}
							</ul>
						</section>
					{/each}
				</div>
			{:else}
				<p class="text-sm text-muted-foreground">
					{events.length
						? 'No changes match. Load older ones to look further back.'
						: 'Nothing has changed in Webflow yet.'}
				</p>
			{/if}
			{#if moreError}
				<p class="text-sm text-destructive" role="alert">{errorMessage(moreError)}</p>
			{/if}
			{#if hasMore}
				<Button
					size="sm"
					variant="outline"
					class="justify-self-start"
					disabled={loadingMore}
					onclick={() => (more = [...more, nextOffset])}
				>
					{#if loadingMore}<Spinner />{/if}
					Load older
				</Button>
			{/if}
		{/if}
	</Card.Content>
</Card.Root>
