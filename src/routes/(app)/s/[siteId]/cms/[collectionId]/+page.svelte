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
	import SyncAlert from '#lib/components/cms/sync-alert.svelte';
	import SyncButton from '#lib/components/cms/sync-button.svelte';
	import { STATUS_LABELS, type ItemStatus } from '#lib/cms/types.js';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics, type PresenceEntry } from '#lib/realtime/protocol.js';
	import { itemAction, listCollections, listItems } from '#lib/remote/cms.remote.js';
	import { exportItems } from '#lib/remote/cms-csv.remote.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import { SvelteSet } from 'svelte/reactivity';
	import { toast } from 'svelte-sonner';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { clock, formatDateTime, timeAgo } from '#lib/time.js';

	type Status = 'all' | ItemStatus;
	type Sort = 'name' | 'updated' | 'published' | 'created';
	const FILTERS: Status[] = ['all', 'published', 'changes', 'draft', 'queued', 'archived'];
	const SORTS: Sort[] = ['name', 'updated', 'published', 'created'];

	const siteId = $derived(page.params.siteId!);
	const collectionId = $derived(page.params.collectionId!);

	// Filters live in the URL, so links and the back button keep them.
	const params = $derived(page.url.searchParams);
	const status = $derived<Status>(
		FILTERS.includes(params.get('status') as Status) ? (params.get('status') as Status) : 'all'
	);
	const sort = $derived<Sort>(
		SORTS.includes(params.get('sort') as Sort) ? (params.get('sort') as Sort) : 'updated'
	);
	const dir = $derived<'asc' | 'desc'>(params.get('dir') === 'asc' ? 'asc' : 'desc');
	const pageNo = $derived(Math.max(1, Math.floor(Number(params.get('page'))) || 1));
	const query = $derived(params.get('q') ?? '');

	const collections = $derived(listCollections(siteId));
	const collection = $derived(collections.current?.collections.find((c) => c.id === collectionId));
	const items = $derived(
		listItems({ siteId, collectionId, search: query, status, sort, dir, page: pageNo })
	);

	// Keep the last page on screen while the next one loads, instead of flashing skeletons.
	let previous: { collectionId: string; data: NonNullable<typeof items.current> } | null = null;
	const shown = $derived.by(() => {
		const current = items.current;
		if (current) {
			previous = { collectionId, data: current };
			return current;
		}
		return previous?.collectionId === collectionId ? previous.data : undefined;
	});

	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.collection(siteId, collectionId), topics.roles(siteId)],
		() => items.refresh()
	);

	/** Who is looking at which item right now. */
	const viewers = $derived.by(() => {
		const byItem: Record<string, PresenceEntry[]> = {};
		const site = realtime.site;
		const prefix = `/s/${siteId}/cms/${collectionId}/`;
		for (const p of site?.presence ?? []) {
			if (p.userId === site?.userId || !p.location?.startsWith(prefix)) continue;
			const list = (byItem[p.location.slice(prefix.length).split('/')[0]] ??= []);
			if (!list.some((x) => x.userId === p.userId)) list.push(p);
		}
		return byItem;
	});

	function setParams(patch: Record<string, string | number | null>) {
		const next = new URL(page.url.href);
		for (const [key, value] of Object.entries(patch)) {
			if (value === null || value === '') next.searchParams.delete(key);
			else next.searchParams.set(key, String(value));
		}
		void goto(next, { replace: true, reset: false });
	}

	// The search box follows the URL, but typing overrides it until the URL catches up.
	let search = $derived(query);
	let timer: ReturnType<typeof setTimeout> | undefined;
	function onSearch(value: string) {
		search = value;
		clearTimeout(timer);
		timer = setTimeout(() => setParams({ q: value.trim() || null, page: null }), 200);
	}
	// Leaving (e.g. opening an item mid-typing) must not bring the list back.
	onDestroy(() => clearTimeout(timer));

	function sortBy(column: Sort) {
		const nextDir =
			sort === column ? (dir === 'asc' ? 'desc' : 'asc') : column === 'name' ? 'asc' : 'desc';
		const isDefault = column === 'updated' && nextDir === 'desc';
		setParams({ sort: isDefault ? null : column, dir: isDefault ? null : nextDir, page: null });
	}

	// Bulk actions on selected rows (the current page's).
	const access = $derived(collection?.rights);
	const canSelect = $derived(!!access && (access.archive || access.publish || access.delete));
	const selected = new SvelteSet<string>();
	$effect(() => {
		// A different page, filter or collection starts a fresh selection.
		void page.url.href;
		selected.clear();
	});
	const pageIds = $derived(shown?.items.map((i) => i.id) ?? []);
	const allSelected = $derived(pageIds.length > 0 && pageIds.every((id) => selected.has(id)));
	let bulkBusy = $state(false);
	let confirmBulkDelete = $state(false);
	type BulkAction = 'publish' | 'unpublish' | 'archive' | 'unarchive' | 'delete';
	async function bulk(action: BulkAction) {
		bulkBusy = true;
		const ids = [...selected];
		try {
			const { errors, requested } = await itemAction({
				siteId,
				collectionId,
				itemIds: ids,
				action
			});
			if (requested) {
				toast.success(
					`Sent ${requested} ${requested === 1 ? 'request' : 'requests'} for approval.`
				);
				selected.clear();
				return;
			}
			const done = {
				publish: 'Published',
				unpublish: 'Unpublished',
				archive: 'Archived',
				unarchive: 'Restored',
				delete: 'Deleted'
			}[action];
			if (errors.length) toast.warning(`${done} with problems: ${errors.join(' ')}`);
			else toast.success(`${done} ${ids.length} ${ids.length === 1 ? 'item' : 'items'}.`);
			selected.clear();
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			bulkBusy = false;
			confirmBulkDelete = false;
		}
	}

	// CSV: export what the list shows (its filter and search); import from the import screen.
	const canImport = $derived(
		!!access && (access.create || access.edit) && access.writeMode !== 'approval'
	);
	let exporting = $state(false);
	async function exportCsv() {
		exporting = true;
		try {
			// A byte-order mark so Excel reads the file as UTF-8.
			const parts: string[] = ['\ufeff'];
			let filename = 'items.csv';
			for (let n = 1; ; n++) {
				const chunk = await exportItems({ siteId, collectionId, search: query, status, page: n });
				parts.push(chunk.csv);
				filename = chunk.filename;
				if (chunk.done) break;
			}
			const url = URL.createObjectURL(new Blob(parts, { type: 'text/csv;charset=utf-8' }));
			const a = document.createElement('a');
			a.href = url;
			a.download = filename;
			a.click();
			setTimeout(() => URL.revokeObjectURL(url), 10_000);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			exporting = false;
		}
	}

	const pages = $derived(shown ? Math.max(1, Math.ceil(shown.total / shown.perPage)) : 1);
	const initials = (name: string) =>
		name
			.split(/\s+/)
			.map((p) => p[0])
			.join('')
			.slice(0, 2)
			.toUpperCase();
</script>

{#snippet sortHeader(column: Sort, label: string, className = '')}
	<Table.Head
		class={className}
		aria-sort={sort === column ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
	>
		<button
			type="button"
			class="-ms-2 inline-flex items-center gap-1 rounded-md px-2 py-1 hover:bg-muted"
			onclick={() => sortBy(column)}
		>
			{label}
			{#if sort === column}
				{#if dir === 'asc'}
					<Icon name="ArrowUpIcon" class="size-3.5" />
				{:else}
					<Icon name="ArrowDownIcon" class="size-3.5" />
				{/if}
			{:else}
				<Icon name="ArrowUpDownIcon" class="size-3.5 opacity-40" />
			{/if}
		</button>
	</Table.Head>
{/snippet}

<PageHeader
	title={collection?.displayName ?? 'Collection'}
	crumbs={[{ label: 'CMS', href: `/s/${siteId}/cms` }]}
>
	{#snippet actions()}
		{#if collections.current?.canSync}
			<SyncButton {siteId} sync={collections.current.sync} />
		{/if}
		{#if collection}
			<DropdownMenu.Root>
				<DropdownMenu.Trigger>
					{#snippet child({ props })}
						<Button {...props} size="sm" variant="ghost" disabled={exporting}>
							{#if exporting}<Spinner />{:else}<Icon name="TableIcon" />{/if}
							<span class="hidden sm:inline">CSV</span>
						</Button>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.Content align="end" class="w-60">
					<DropdownMenu.Item onSelect={exportCsv} disabled={!shown?.total}>
						<Icon name="DownloadIcon" />
						{status === 'all' && !query
							? 'Export all items'
							: `Export ${shown?.total ?? ''} ${shown?.total === 1 ? 'item' : 'items'}`}
					</DropdownMenu.Item>
					{#if canImport}
						<DropdownMenu.Item onSelect={() => goto(`/s/${siteId}/cms/${collectionId}/import`)}>
							<Icon name="UploadIcon" />Import from a CSV file…
						</DropdownMenu.Item>
					{/if}
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		{/if}
		{#if collection?.rights.create}
			<Button size="sm" href="/s/{siteId}/cms/{collectionId}/new">
				<Icon name="PlusIcon" />New {collection.singularName.toLowerCase()}
			</Button>
		{/if}
	{/snippet}
</PageHeader>
<div class="@container flex flex-col gap-4 p-4 md:p-6">
	{#if collections.current}
		<SyncAlert {siteId} sync={collections.current.sync} canSync={collections.current.canSync} />
	{/if}
	<div class="flex flex-col gap-3 @5xl:flex-row @5xl:items-center">
		<InputGroup.Root class="@5xl:max-w-xs">
			<InputGroup.Addon><Icon name="SearchIcon" /></InputGroup.Addon>
			<InputGroup.Input
				type="search"
				placeholder="Search by name or slug"
				aria-label="Search items"
				value={search}
				oninput={(e: Event) => onSearch((e.currentTarget as HTMLInputElement).value)}
			/>
			{#if items.loading && shown}
				<InputGroup.Addon align="inline-end"><Spinner /></InputGroup.Addon>
			{/if}
		</InputGroup.Root>
		<div class="-mx-1 flex gap-1 overflow-x-auto px-1" role="group" aria-label="Filter by status">
			{#each FILTERS as f (f)}
				{@const count = shown ? (f === 'all' ? shown.counts.all : shown.counts[f]) : null}
				{#if f === 'all' || f === status || !shown || count}
					<Button
						variant={status === f ? 'secondary' : 'ghost'}
						size="sm"
						aria-pressed={status === f}
						onclick={() => setParams({ status: f === 'all' ? null : f, page: null })}
					>
						{f === 'all' ? 'All' : STATUS_LABELS[f]}
						{#if count !== null}
							<span class="text-muted-foreground tabular-nums">{count}</span>
						{/if}
					</Button>
				{/if}
			{/each}
		</div>
	</div>

	{#if items.error && !shown}
		<p class="text-sm text-destructive">{errorMessage(items.error)}</p>
	{:else if shown && shown.total === 0}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon">
					{#if query}
						<Icon name="SearchIcon" />
					{:else if status === 'all' && collections.current?.sync.status === 'running'}
						<Spinner />
					{:else}
						<Icon name="DatabaseIcon" />
					{/if}
				</Empty.Media>
				{#if query}
					<Empty.Title>No items match “{query}”</Empty.Title>
					<Empty.Description>Try another name or slug.</Empty.Description>
				{:else if status !== 'all'}
					<Empty.Title>No {STATUS_LABELS[status].toLowerCase()} items</Empty.Title>
				{:else if collections.current?.sync.status === 'running'}
					<Empty.Title>Copying items from Webflow</Empty.Title>
					<Empty.Description>
						They appear here as soon as this collection finishes.
					</Empty.Description>
				{:else}
					<Empty.Title>No items yet</Empty.Title>
					<Empty.Description>This collection is empty in Webflow.</Empty.Description>
				{/if}
			</Empty.Header>
		</Empty.Root>
	{:else}
		{#if selected.size}
			<div
				class="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-lg border bg-background p-2 shadow-sm"
				role="toolbar"
				aria-label="Selected items"
			>
				<span class="px-1 text-sm font-medium">{selected.size} selected</span>
				{#if access?.publish}
					<Button size="sm" disabled={bulkBusy} onclick={() => bulk('publish')}>
						<Icon name="SendIcon" />Publish
					</Button>
					<Button size="sm" variant="outline" disabled={bulkBusy} onclick={() => bulk('unpublish')}>
						<Icon name="EyeOffIcon" />Unpublish
					</Button>
				{/if}
				{#if access?.archive}
					<Button size="sm" variant="outline" disabled={bulkBusy} onclick={() => bulk('archive')}>
						<Icon name="ArchiveIcon" />Archive
					</Button>
					{#if status === 'archived'}
						<Button
							size="sm"
							variant="outline"
							disabled={bulkBusy}
							onclick={() => bulk('unarchive')}
						>
							<Icon name="ArchiveRestoreIcon" />Restore
						</Button>
					{/if}
				{/if}
				{#if access?.delete}
					<Button
						size="sm"
						variant="outline"
						class="text-destructive"
						disabled={bulkBusy}
						onclick={() => (confirmBulkDelete = true)}
					>
						<Icon name="Trash2Icon" />Delete
					</Button>
				{/if}
				{#if bulkBusy}<Spinner />{/if}
				<Button size="sm" variant="ghost" class="ms-auto" onclick={() => selected.clear()}>
					Clear
				</Button>
			</div>
		{/if}
		<div class="overflow-hidden rounded-lg border">
			<Table.Root>
				<Table.Header>
					<Table.Row>
						{#if canSelect}
							<Table.Head class="w-10">
								<Checkbox
									aria-label="Select all on this page"
									checked={allSelected}
									indeterminate={!allSelected && pageIds.some((id) => selected.has(id))}
									onCheckedChange={(checked) => {
										for (const id of pageIds) {
											if (checked) selected.add(id);
											else selected.delete(id);
										}
									}}
								/>
							</Table.Head>
						{/if}
						{@render sortHeader('name', 'Name')}
						<Table.Head class="hidden w-40 sm:table-cell">Status</Table.Head>
						{@render sortHeader('updated', 'Updated', 'hidden w-36 sm:table-cell')}
						{@render sortHeader('published', 'Published', 'hidden w-36 lg:table-cell')}
						<Table.Head class="w-16"><span class="sr-only">People viewing</span></Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#if shown}
						{#each shown.items as item (item.id)}
							{@const here = viewers[item.id] ?? []}
							<Table.Row
								class="relative cursor-pointer"
								data-state={selected.has(item.id) ? 'selected' : undefined}
							>
								{#if canSelect}
									<Table.Cell class="relative z-10">
										<Checkbox
											aria-label="Select {item.name}"
											checked={selected.has(item.id)}
											onCheckedChange={(checked) => {
												if (checked) selected.add(item.id);
												else selected.delete(item.id);
											}}
										/>
									</Table.Cell>
								{/if}
								<Table.Cell>
									<div class="flex items-center gap-3">
										<div
											class="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted"
										>
											{#if item.thumb}
												<img
													src={item.thumb}
													alt=""
													loading="lazy"
													class="size-full object-cover"
												/>
											{:else}
												<Icon name="FileTextIcon" class="size-4 text-muted-foreground" />
											{/if}
										</div>
										<div class="min-w-0">
											<a
												href="/s/{siteId}/cms/{collectionId}/{item.id}"
												class="block truncate font-medium after:absolute after:inset-0 focus-visible:outline-none"
											>
												{item.name || 'Untitled'}
											</a>
											<p class="truncate text-xs text-muted-foreground">{item.slug}</p>
											<StatusBadge status={item.status} class="mt-1 sm:hidden" />
										</div>
									</div>
								</Table.Cell>
								<Table.Cell class="hidden sm:table-cell">
									<StatusBadge status={item.status} />
								</Table.Cell>
								<Table.Cell
									class="hidden text-muted-foreground sm:table-cell"
									title={formatDateTime(item.lastUpdated)}
								>
									{timeAgo(item.lastUpdated, clock.now)}
								</Table.Cell>
								<Table.Cell
									class="hidden text-muted-foreground lg:table-cell"
									title={formatDateTime(item.lastPublished)}
								>
									{item.lastPublished ? timeAgo(item.lastPublished, clock.now) : '—'}
								</Table.Cell>
								<Table.Cell>
									<div class="flex justify-end -space-x-1.5">
										{#each here.slice(0, 3) as person (person.userId)}
											<span
												class="flex size-6 items-center justify-center rounded-full text-[0.625rem] font-semibold text-white ring-2 ring-background"
												style="background:{person.color}"
												title="{person.name} is viewing this"
											>
												{initials(person.name)}
											</span>
										{/each}
									</div>
								</Table.Cell>
							</Table.Row>
						{/each}
					{:else}
						{#each { length: 8 } as _, i (i)}
							<Table.Row>
								{#if canSelect}<Table.Cell><Skeleton class="size-4" /></Table.Cell>{/if}
								<Table.Cell>
									<div class="flex items-center gap-3">
										<Skeleton class="size-9 rounded-md" />
										<div class="flex flex-col gap-1.5">
											<Skeleton class="h-4 w-48" /><Skeleton class="h-3 w-24" />
										</div>
									</div>
								</Table.Cell>
								<Table.Cell class="hidden sm:table-cell"><Skeleton class="h-5 w-24" /></Table.Cell>
								<Table.Cell class="hidden sm:table-cell"><Skeleton class="h-4 w-20" /></Table.Cell>
								<Table.Cell class="hidden lg:table-cell"><Skeleton class="h-4 w-20" /></Table.Cell>
								<Table.Cell></Table.Cell>
							</Table.Row>
						{/each}
					{/if}
				</Table.Body>
			</Table.Root>
		</div>
		{#if shown && pages > 1}
			<div class="flex items-center justify-between gap-2 text-sm text-muted-foreground">
				<span class="tabular-nums">
					{(shown.page - 1) * shown.perPage + 1}–{Math.min(shown.total, shown.page * shown.perPage)} of
					{shown.total}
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

<AlertDialog.Root bind:open={confirmBulkDelete}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>
				Delete {selected.size}
				{selected.size === 1 ? 'item' : 'items'}?
			</AlertDialog.Title>
			<AlertDialog.Description>
				They are removed from the live site and from Webflow. This can't be undone.
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
			<AlertDialog.Action variant="destructive" disabled={bulkBusy} onclick={() => bulk('delete')}>
				Delete
			</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
