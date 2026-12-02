<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import Choice from '#lib/components/analytics/choice.svelte';
	import { Held } from '#lib/held.svelte.js';
	import { errorMessage } from '#lib/errors.js';
	import { clock, formatDate, timeAgo } from '#lib/time.js';
	import { OPTIMIZATION_STATUS_LABEL, OPTIMIZATION_TYPE_LABEL } from '#lib/analytics.js';
	import { optimizations } from '#lib/remote/analytics.remote.js';

	const siteId = $derived(page.params.siteId!);
	const status = $derived(page.url.searchParams.get('show') === 'all' ? 'all' : 'current');
	const listQ = $derived(optimizations({ siteId, status }));
	const list = new Held(
		() => listQ,
		() => siteId
	);

	function show(value: 'current' | 'all') {
		void goto(`/s/${siteId}/optimize${value === 'all' ? '?show=all' : ''}`, {
			replace: true,
			reset: false
		});
	}
</script>

<PageHeader
	title="Optimize"
	description="Results of the site's A/B tests and personalizations, from Webflow Optimize."
/>

<div class="flex flex-col gap-4 p-4 md:p-6">
	<div class="flex flex-wrap items-center gap-x-4 gap-y-2">
		<Choice
			label="Show"
			options={[
				{ value: 'current', label: 'Current' },
				{ value: 'all', label: 'Including archived' }
			]}
			value={status}
			onchange={(v: string | null) => show(v === 'all' ? 'all' : 'current')}
		/>
		{#if list.data}
			<span class="text-xs text-muted-foreground sm:ms-auto">
				Updated {timeAgo(list.data.updatedAt, clock.now)}
			</span>
		{/if}
	</div>

	{#if list.error}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="FlaskConicalIcon" /></Empty.Media>
				<Empty.Title>Optimize unavailable</Empty.Title>
				<Empty.Description>{errorMessage(list.error)}</Empty.Description>
			</Empty.Header>
			<Empty.Content>
				<Button variant="outline" size="sm" onclick={() => void listQ.refresh()}>Try again</Button>
			</Empty.Content>
		</Empty.Root>
	{:else if !list.data}
		<div class="flex flex-col gap-2">
			{#each { length: 4 } as _, i (i)}<Skeleton class="h-14 w-full" />{/each}
		</div>
	{:else if list.data.optimizations.length === 0}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="FlaskConicalIcon" /></Empty.Media>
				<Empty.Title>No optimizations</Empty.Title>
				<Empty.Description>
					Tests and personalizations are set up in Webflow Optimize.
					{#if list.data.hidden}
						{list.data.hidden} archived {list.data.hidden === 1 ? 'one is' : 'ones are'} hidden.
					{/if}
				</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else}
		<div class="overflow-x-auto rounded-lg border transition-opacity" class:opacity-60={list.stale}>
			<Table.Root>
				<Table.Header>
					<Table.Row>
						<Table.Head>Name</Table.Head>
						<Table.Head>Status</Table.Head>
						<Table.Head class="hidden sm:table-cell">Goal</Table.Head>
						<Table.Head class="hidden text-end md:table-cell">Variations</Table.Head>
						<Table.Head class="hidden lg:table-cell">Started</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each list.data.optimizations as o (o.id)}
						<Table.Row class="relative">
							<Table.Cell class="w-full max-w-0">
								<a
									href="/s/{siteId}/optimize/{encodeURIComponent(o.id)}"
									class="block truncate font-medium after:absolute after:inset-0"
									title={o.name}
								>
									{o.name}
								</a>
								<span class="text-xs text-muted-foreground">
									{OPTIMIZATION_TYPE_LABEL[o.type] ?? o.type}
								</span>
							</Table.Cell>
							<Table.Cell>
								<Badge variant={o.status === 'live' ? 'default' : 'outline'}>
									{OPTIMIZATION_STATUS_LABEL[o.status] ?? o.status}
								</Badge>
							</Table.Cell>
							<Table.Cell class="hidden max-w-48 truncate sm:table-cell">
								{o.goal ?? '—'}
							</Table.Cell>
							<Table.Cell class="hidden text-end tabular-nums md:table-cell">
								{o.variations}
							</Table.Cell>
							<Table.Cell class="hidden whitespace-nowrap lg:table-cell">
								{o.startedAt ? formatDate(o.startedAt) : 'Not started'}
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		</div>
		{#if list.data.hidden && status === 'current'}
			<p class="text-xs text-muted-foreground">
				{list.data.hidden} archived or switched-off {list.data.hidden === 1
					? 'optimization is'
					: 'optimizations are'} hidden.
			</p>
		{/if}
	{/if}
</div>
