<script lang="ts">
	import { onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import * as Table from '#lib/components/ui/table/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as InputGroup from '#lib/components/ui/input-group/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import StatusBadge from '#lib/components/cms/status-badge.svelte';
	import TranslationBadge from '#lib/components/cms/translation-badge.svelte';
	import { TRANSLATION_STATES, type TranslationState } from '#lib/locales.js';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { translationItems } from '#lib/remote/translations.remote.js';
	import { clock, formatDateTime, timeAgo } from '#lib/time.js';

	type Filter = 'all' | TranslationState;
	const FILTERS: Filter[] = ['all', 'untranslated', 'partial', 'outdated', 'translated'];

	const siteId = $derived(page.params.siteId!);
	const collectionId = $derived(page.params.collectionId!);
	const locale = $derived(page.params.locale!);

	const params = $derived(page.url.searchParams);
	const state = $derived<Filter>(
		FILTERS.includes(params.get('state') as Filter) ? (params.get('state') as Filter) : 'all'
	);
	const pageNo = $derived(Math.max(1, Math.floor(Number(params.get('page'))) || 1));
	const query = $derived(params.get('q') ?? '');

	const items = $derived(
		translationItems({ siteId, collectionId, locale, state, search: query, page: pageNo })
	);
	// Keep the last page on screen while the next one loads.
	let previous: { key: string; data: NonNullable<typeof items.current> } | null = null;
	const shown = $derived.by(() => {
		const key = `${collectionId}/${locale}`;
		const current = items.current;
		if (current) {
			previous = { key, data: current };
			return current;
		}
		return previous?.key === key ? previous.data : undefined;
	});
	const total = $derived(shown ? (state === 'all' ? shown.counts.all : shown.counts[state]) : 0);
	const pages = $derived(shown ? Math.max(1, Math.ceil(total / shown.perPage)) : 1);

	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.collection(siteId, collectionId), topics.cms(siteId), topics.roles(siteId)],
		() => items.refresh()
	);

	function setParams(patch: Record<string, string | number | null>) {
		const next = new URL(page.url.href);
		for (const [key, value] of Object.entries(patch)) {
			if (value === null || value === '') next.searchParams.delete(key);
			else next.searchParams.set(key, String(value));
		}
		void goto(next, { replace: true, reset: false });
	}
	let search = $derived(query);
	let timer: ReturnType<typeof setTimeout> | undefined;
	function onSearch(value: string) {
		search = value;
		clearTimeout(timer);
		timer = setTimeout(() => setParams({ q: value.trim() || null, page: null }), 200);
	}
	onDestroy(() => clearTimeout(timer));
</script>

<PageHeader
	title={shown ? `${shown.collection.displayName} · ${shown.language.displayName}` : 'Translations'}
	crumbs={[{ label: 'Translations', href: `/s/${siteId}/translations?lang=${locale}` }]}
>
	{#snippet actions()}
		<Button size="sm" variant="ghost" href="/s/{siteId}/cms/{collectionId}">
			<Icon name="DatabaseIcon" /><span class="hidden sm:inline">Open in CMS</span>
		</Button>
	{/snippet}
</PageHeader>

<div class="@container flex flex-col gap-4 p-4 md:p-6">
	{#if shown && !shown.language.canEdit}
		<p class="flex items-center gap-1.5 text-sm text-muted-foreground">
			<Icon name="LockIcon" class="size-3.5" />Your role can read {shown.language.displayName} but not
			change it.
		</p>
	{/if}
	<div class="flex flex-col gap-3 @5xl:flex-row @5xl:items-center">
		<InputGroup.Root class="@5xl:max-w-xs">
			<InputGroup.Addon><Icon name="SearchIcon" /></InputGroup.Addon>
			<InputGroup.Input
				type="search"
				placeholder="Search by name, in either language"
				aria-label="Search items"
				value={search}
				oninput={(e: Event) => onSearch((e.currentTarget as HTMLInputElement).value)}
			/>
			{#if items.loading && shown}
				<InputGroup.Addon align="inline-end"><Spinner /></InputGroup.Addon>
			{/if}
		</InputGroup.Root>
		<div
			class="-mx-1 flex gap-1 overflow-x-auto px-1"
			role="group"
			aria-label="Filter by translation"
		>
			{#each FILTERS as f (f)}
				{@const count = shown ? (f === 'all' ? shown.counts.all : shown.counts[f]) : null}
				{#if f === 'all' || f === state || !shown || count}
					<Button
						variant={state === f ? 'secondary' : 'ghost'}
						size="sm"
						aria-pressed={state === f}
						onclick={() => setParams({ state: f === 'all' ? null : f, page: null })}
					>
						{f === 'all' ? 'All' : TRANSLATION_STATES[f]}
						{#if count !== null}
							<span class="text-muted-foreground tabular-nums">{count}</span>
						{/if}
					</Button>
				{/if}
			{/each}
		</div>
	</div>

	{#if items.error && !shown}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="TriangleAlertIcon" /></Empty.Media>
				<Empty.Title>Translations unavailable</Empty.Title>
				<Empty.Description>{errorMessage(items.error)}</Empty.Description>
			</Empty.Header>
			<Empty.Content>
				<Button variant="outline" href="/s/{siteId}/translations">
					<Icon name="ArrowLeftIcon" />Back to Translations
				</Button>
			</Empty.Content>
		</Empty.Root>
	{:else if shown && total === 0}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon">
					<Icon name={query ? 'SearchIcon' : 'LanguagesIcon'} />
				</Empty.Media>
				{#if query}
					<Empty.Title>No items match “{query}”</Empty.Title>
				{:else if state !== 'all'}
					<Empty.Title>No items are {TRANSLATION_STATES[state].toLowerCase()}</Empty.Title>
				{:else}
					<Empty.Title>No items in {shown.language.displayName} yet</Empty.Title>
					<Empty.Description>
						Items are copied from Webflow with the next sync of the CMS.
					</Empty.Description>
				{/if}
			</Empty.Header>
		</Empty.Root>
	{:else}
		<div class="overflow-hidden rounded-lg border">
			<Table.Root>
				<Table.Header>
					<Table.Row>
						<Table.Head>Item</Table.Head>
						<Table.Head class="w-44">Translation</Table.Head>
						<Table.Head class="hidden w-40 md:table-cell">Status</Table.Head>
						<Table.Head class="hidden w-36 lg:table-cell">Updated</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#if shown}
						{#each shown.items as item (item.id)}
							<Table.Row class="relative">
								<Table.Cell>
									<a
										href="/s/{siteId}/translations/{locale}/{collectionId}/{item.id}"
										class="block truncate font-medium after:absolute after:inset-0 focus-visible:outline-none"
									>
										{item.name || 'Untitled'}
									</a>
									{#if item.localName && item.localName !== item.name}
										<p class="truncate text-xs text-muted-foreground" lang={locale}>
											{item.localName}
										</p>
									{/if}
								</Table.Cell>
								<Table.Cell>
									<TranslationBadge state={item.state} />
									{#if item.translatable > 1 && item.state !== 'translated'}
										<p class="mt-1 text-xs text-muted-foreground tabular-nums">
											{item.translated} of {item.translatable} fields
										</p>
									{/if}
								</Table.Cell>
								<Table.Cell class="hidden md:table-cell">
									<StatusBadge status={item.status} />
								</Table.Cell>
								<Table.Cell
									class="hidden text-muted-foreground lg:table-cell"
									title={formatDateTime(item.lastUpdated)}
								>
									{timeAgo(item.lastUpdated, clock.now)}
								</Table.Cell>
							</Table.Row>
						{/each}
					{:else}
						{#each { length: 8 } as _, i (i)}
							<Table.Row>
								<Table.Cell><Skeleton class="h-4 w-48" /></Table.Cell>
								<Table.Cell><Skeleton class="h-5 w-28" /></Table.Cell>
								<Table.Cell class="hidden md:table-cell"><Skeleton class="h-5 w-24" /></Table.Cell>
								<Table.Cell class="hidden lg:table-cell"><Skeleton class="h-4 w-20" /></Table.Cell>
							</Table.Row>
						{/each}
					{/if}
				</Table.Body>
			</Table.Root>
		</div>
		{#if shown && pages > 1}
			<div class="flex items-center justify-between gap-2 text-sm text-muted-foreground">
				<span class="tabular-nums">
					{(pageNo - 1) * shown.perPage + 1}–{Math.min(total, pageNo * shown.perPage)} of {total}
				</span>
				<div class="flex items-center gap-1">
					<Button
						variant="outline"
						size="icon-sm"
						aria-label="Previous page"
						disabled={pageNo <= 1}
						onclick={() => setParams({ page: pageNo - 1 > 1 ? pageNo - 1 : null })}
					>
						<Icon name="ChevronLeftIcon" />
					</Button>
					<span class="px-2 tabular-nums">Page {pageNo} of {pages}</span>
					<Button
						variant="outline"
						size="icon-sm"
						aria-label="Next page"
						disabled={pageNo >= pages}
						onclick={() => setParams({ page: pageNo + 1 })}
					>
						<Icon name="ChevronRightIcon" />
					</Button>
				</div>
			</div>
		{/if}
	{/if}
</div>
