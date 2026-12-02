<script lang="ts">
	import { eventValue } from '#lib/utils.js';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import * as ToggleGroup from '#lib/components/ui/toggle-group/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { formatDate, timeAgo } from '#lib/time.js';
	import { RealtimeConnection, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { download, threadsToCsv, threadsToMarkdown } from '#lib/review/export.js';
	import {
		PRIORITIES,
		PRIORITY_LABEL,
		STATUS_CLASS,
		STATUS_LABEL,
		pageLabel,
		type CanvasThread,
		type ThreadStatus
	} from '#lib/review/types.js';
	import { listThreads, openProject, updateThread } from '#lib/remote/review.remote.js';

	const siteId = $derived(page.params.siteId!);
	const projectId = $derived(page.params.projectId!);
	const project = $derived(openProject({ siteId, projectId }));
	const threads = $derived(listThreads({ siteId, projectId }));

	let hub = $state<RealtimeConnection | null>(null);
	$effect(() => {
		const conn = new RealtimeConnection(`review:${projectId}`, () => {});
		hub = conn;
		return () => conn.close();
	});
	live(
		() => hub,
		() => [topics.reviewThreads(projectId)],
		() => threads.refresh()
	);

	// Filters live in the URL, so a filtered inbox can be shared.
	const params = $derived(page.url.searchParams);
	const view = $derived(params.get('view') === 'board' ? 'board' : 'list');
	const status = $derived(params.get('status') ?? 'unresolved');
	const pageFilter = $derived(params.get('page') ?? '');
	const label = $derived(params.get('label') ?? '');
	const assignee = $derived(params.get('assignee') ?? '');
	const priority = $derived(params.get('priority') ?? '');
	const round = $derived(params.get('round') ?? 'current');
	let search = $state(page.url.searchParams.get('q') ?? '');

	function setParam(key: string, value: string, fallback = '') {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a throwaway copy, not state
		const next = new URLSearchParams(page.url.search);
		if (value === fallback) next.delete(key);
		else next.set(key, value);
		const query = next.toString();
		void goto(`${page.url.pathname}${query ? `?${query}` : ''}`, { replace: true, reset: false });
	}

	const p = $derived(project.current);
	const all = $derived(threads.current ?? []);
	const pages = $derived(
		[...new Map(all.map((t) => [t.pagePath, pageLabel(t)])).entries()].sort((a, b) =>
			a[1].localeCompare(b[1])
		)
	);
	const labels = $derived([...new Set(all.flatMap((t) => t.labels))].sort());
	const me = $derived(p?.me.id ?? '');
	/** Every filter except status (the board shows statuses as columns). */
	function matches(t: CanvasThread, q: string) {
		if (round === 'current' ? t.round !== p?.round : round !== 'all' && t.round !== Number(round))
			return false;
		if (pageFilter && t.pagePath !== pageFilter) return false;
		if (label && !t.labels.includes(label)) return false;
		if (priority && t.priority !== priority) return false;
		if (assignee === 'none' && t.assignee) return false;
		if (assignee === 'me' && t.assignee?.id !== me) return false;
		if (assignee && assignee !== 'none' && assignee !== 'me' && t.assignee?.id !== assignee)
			return false;
		if (
			q &&
			!String(t.number).includes(q) &&
			!t.comments.some((c) => c.body.toLowerCase().includes(q))
		)
			return false;
		return true;
	}
	const filtered = $derived(all.filter((t) => matches(t, search.trim().toLowerCase())));
	const shown = $derived(
		view === 'board'
			? filtered
			: filtered.filter((t) =>
					status === 'unresolved'
						? t.status !== 'resolved'
						: status === 'all' || t.status === status
				)
	);

	const linkFor = (t: CanvasThread) =>
		`${page.url.origin}/s/${siteId}/review/${projectId}?thread=${t.id}`;
	const open = (t: CanvasThread) => goto(`/s/${siteId}/review/${projectId}?thread=${t.id}`);
	const fileName = (ext: string) =>
		`${(p?.project.name ?? 'review').replace(/[^\w-]+/g, '-').toLowerCase()}-comments.${ext}`;

	async function move(t: CanvasThread, to: ThreadStatus) {
		if (t.status === to) return;
		try {
			await updateThread({ siteId, projectId, threadId: t.id, status: to });
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}

	const COLUMNS: ThreadStatus[] = ['open', 'in_progress', 'resolved'];
	let dragging = $state<string | null>(null);
	let over = $state<ThreadStatus | null>(null);
	const overdue = (t: CanvasThread) =>
		!!t.dueAt && t.status !== 'resolved' && new Date(t.dueAt).getTime() < Date.now();
</script>

<PageHeader
	title="Inbox"
	crumbs={[
		{ label: 'Review', href: `/s/${siteId}/review` },
		{ label: p?.project.name ?? 'Review', href: `/s/${siteId}/review/${projectId}` }
	]}
>
	{#snippet actions()}
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Button size="sm" variant="outline" {...props} disabled={!threads.current}>
						<Icon name="DownloadIcon" />Export
					</Button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content align="end" class="w-52">
				<DropdownMenu.Item
					onSelect={() => download(fileName('csv'), threadsToCsv(shown, linkFor), 'text/csv')}
				>
					CSV ({shown.length} shown)
				</DropdownMenu.Item>
				<DropdownMenu.Item
					onSelect={() =>
						download(
							fileName('md'),
							threadsToMarkdown(p?.project.name ?? 'Review', shown, linkFor),
							'text/markdown'
						)}
				>
					Markdown ({shown.length} shown)
				</DropdownMenu.Item>
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	{/snippet}
</PageHeader>

<div class="flex flex-col gap-4 p-4 md:p-6">
	<div class="flex flex-wrap items-center gap-2">
		<ToggleGroup.Root
			type="single"
			variant="outline"
			size="sm"
			value={view}
			onValueChange={(v: string) => {
				if (v) setParam('view', v, 'list');
			}}
			aria-label="View"
		>
			<ToggleGroup.Item value="list"><Icon name="ListIcon" />List</ToggleGroup.Item>
			<ToggleGroup.Item value="board"><Icon name="LayoutDashboardIcon" />Board</ToggleGroup.Item>
		</ToggleGroup.Root>
		<Input
			class="h-8 w-48"
			placeholder="Search comments"
			aria-label="Search comments"
			bind:value={search}
			onchange={() => setParam('q', search.trim())}
		/>
		{#if view === 'list'}
			<NativeSelect.Root
				class="h-8 w-auto"
				aria-label="Status"
				value={status}
				onchange={(e: Event) => setParam('status', eventValue(e), 'unresolved')}
			>
				<NativeSelect.Option value="unresolved">Not resolved</NativeSelect.Option>
				<NativeSelect.Option value="open">Open</NativeSelect.Option>
				<NativeSelect.Option value="in_progress">In progress</NativeSelect.Option>
				<NativeSelect.Option value="resolved">Resolved</NativeSelect.Option>
				<NativeSelect.Option value="all">Any status</NativeSelect.Option>
			</NativeSelect.Root>
		{/if}
		<NativeSelect.Root
			class="h-8 w-auto"
			aria-label="Assignee"
			value={assignee}
			onchange={(e: Event) => setParam('assignee', eventValue(e))}
		>
			<NativeSelect.Option value="">Anyone</NativeSelect.Option>
			<NativeSelect.Option value="me">Assigned to me</NativeSelect.Option>
			<NativeSelect.Option value="none">Unassigned</NativeSelect.Option>
			{#each p?.people ?? [] as person (person.id)}
				<NativeSelect.Option value={person.id}>{person.name}</NativeSelect.Option>
			{/each}
		</NativeSelect.Root>
		<NativeSelect.Root
			class="h-8 w-auto"
			aria-label="Priority"
			value={priority}
			onchange={(e: Event) => setParam('priority', eventValue(e))}
		>
			<NativeSelect.Option value="">Any priority</NativeSelect.Option>
			{#each PRIORITIES as pr (pr)}
				<NativeSelect.Option value={pr}>{PRIORITY_LABEL[pr]}</NativeSelect.Option>
			{/each}
		</NativeSelect.Root>
		{#if pages.length > 1}
			<NativeSelect.Root
				class="h-8 w-auto max-w-48"
				aria-label="Page"
				value={pageFilter}
				onchange={(e: Event) => setParam('page', eventValue(e))}
			>
				<NativeSelect.Option value="">All pages</NativeSelect.Option>
				{#each pages as [path, label] (path)}
					<NativeSelect.Option value={path}>{label}</NativeSelect.Option>
				{/each}
			</NativeSelect.Root>
		{/if}
		{#if labels.length}
			<NativeSelect.Root
				class="h-8 w-auto"
				aria-label="Label"
				value={label}
				onchange={(e: Event) => setParam('label', eventValue(e))}
			>
				<NativeSelect.Option value="">Any label</NativeSelect.Option>
				{#each labels as l (l)}
					<NativeSelect.Option value={l}>{l}</NativeSelect.Option>
				{/each}
			</NativeSelect.Root>
		{/if}
		{#if p && p.rounds.length}
			<NativeSelect.Root
				class="h-8 w-auto"
				aria-label="Round"
				value={round}
				onchange={(e: Event) => setParam('round', eventValue(e), 'current')}
			>
				<NativeSelect.Option value="current">Round {p.round} (current)</NativeSelect.Option>
				{#each [...p.rounds].reverse() as r (r.number)}
					<NativeSelect.Option value={String(r.number)}>
						Round {r.number}{r.name ? `: ${r.name}` : ''}
					</NativeSelect.Option>
				{/each}
				<NativeSelect.Option value="all">All rounds</NativeSelect.Option>
			</NativeSelect.Root>
		{/if}
	</div>

	{#if threads.error || project.error}
		<p class="text-sm text-destructive">{errorMessage(threads.error ?? project.error)}</p>
	{:else if !threads.current || !p}
		<Skeleton class="h-64 w-full" />
	{:else if view === 'list'}
		{#if shown.length === 0}
			<p class="rounded-lg border p-8 text-center text-sm text-muted-foreground">
				No comments match these filters.
			</p>
		{:else}
			<div class="overflow-x-auto rounded-lg border">
				<Table.Root>
					<Table.Header>
						<Table.Row>
							<Table.Head class="w-12">#</Table.Head>
							<Table.Head>Comment</Table.Head>
							<Table.Head>Page</Table.Head>
							<Table.Head>Status</Table.Head>
							<Table.Head>Assignee</Table.Head>
							<Table.Head>Due</Table.Head>
							<Table.Head class="text-end">Updated</Table.Head>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each shown as t (t.id)}
							<Table.Row class="cursor-pointer" onclick={() => open(t)}>
								<Table.Cell class="font-medium">
									<a href="/s/{siteId}/review/{projectId}?thread={t.id}" class="hover:underline">
										{t.number}
									</a>
								</Table.Cell>
								<Table.Cell class="max-w-md">
									<p class="line-clamp-2 text-sm">{t.comments[0]?.body ?? ''}</p>
									<p class="flex flex-wrap items-center gap-1 pt-1 text-xs text-muted-foreground">
										{t.author}
										{#if t.guest}<Badge variant="secondary" class="text-[0.6rem]">Guest</Badge>{/if}
										{#if t.visibility === 'internal'}
											<Badge variant="outline" class="text-[0.6rem]">Team only</Badge>
										{/if}
										{#if t.priority !== 'none'}
											<Badge
												variant={t.priority === 'urgent' ? 'destructive' : 'outline'}
												class="text-[0.6rem]"
											>
												{PRIORITY_LABEL[t.priority]}
											</Badge>
										{/if}
										{#each t.labels as l (l)}
											<Badge variant="secondary" class="text-[0.6rem]">{l}</Badge>
										{/each}
										{#if t.comments.length > 1}
											<span>
												· {t.comments.length - 1}
												{t.comments.length === 2 ? 'reply' : 'replies'}
											</span>
										{/if}
									</p>
								</Table.Cell>
								<Table.Cell class="max-w-40 truncate font-mono text-xs">{pageLabel(t)}</Table.Cell>
								<Table.Cell>
									<span
										class={[
											'rounded px-1.5 py-0.5 text-[0.65rem] whitespace-nowrap',
											STATUS_CLASS[t.status]
										]}
									>
										{STATUS_LABEL[t.status]}
									</span>
								</Table.Cell>
								<Table.Cell class="text-sm">{t.assignee?.name ?? ''}</Table.Cell>
								<Table.Cell class={['text-sm whitespace-nowrap', overdue(t) && 'text-destructive']}>
									{t.dueAt ? formatDate(t.dueAt) : ''}
								</Table.Cell>
								<Table.Cell class="text-end text-xs whitespace-nowrap text-muted-foreground">
									{timeAgo(t.updatedAt)}
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			</div>
		{/if}
	{:else}
		<div class="grid gap-4 md:grid-cols-3">
			{#each COLUMNS as column (column)}
				{@const items = shown.filter((t) => t.status === column)}
				<section
					class={[
						'flex min-h-48 flex-col gap-2 rounded-lg border bg-muted/30 p-2',
						over === column && 'ring-2 ring-primary'
					]}
					aria-label={STATUS_LABEL[column]}
					ondragover={(e) => {
						if (!dragging) return;
						e.preventDefault();
						over = column;
					}}
					ondragleave={() => over === column && (over = null)}
					ondrop={(e) => {
						e.preventDefault();
						const t = all.find((x) => x.id === dragging);
						dragging = null;
						over = null;
						if (t) void move(t, column);
					}}
				>
					<h2 class="flex items-center gap-2 px-1 text-sm font-medium">
						<span class={['size-2 rounded-full', STATUS_CLASS[column]]}></span>
						{STATUS_LABEL[column]}
						<span class="text-muted-foreground">{items.length}</span>
					</h2>
					{#each items as t (t.id)}
						<article
							class={[
								'flex cursor-grab flex-col gap-1.5 rounded-md border bg-card p-2 text-sm shadow-xs',
								dragging === t.id && 'opacity-50'
							]}
							draggable="true"
							ondragstart={(e) => {
								dragging = t.id;
								e.dataTransfer?.setData('text/plain', t.id);
							}}
							ondragend={() => {
								dragging = null;
								over = null;
							}}
						>
							<div class="flex items-center gap-2 text-xs">
								<a
									href="/s/{siteId}/review/{projectId}?thread={t.id}"
									class="font-medium hover:underline"
								>
									#{t.number}
								</a>
								<span class="truncate font-mono text-muted-foreground">{pageLabel(t)}</span>
								<NativeSelect.Root
									class="ms-auto h-6 w-auto py-0 text-[0.65rem]"
									aria-label={`Status of #${t.number}`}
									value={t.status}
									onchange={(e: Event) => move(t, eventValue(e) as ThreadStatus)}
								>
									{#each COLUMNS as c (c)}
										<NativeSelect.Option value={c}>{STATUS_LABEL[c]}</NativeSelect.Option>
									{/each}
								</NativeSelect.Root>
							</div>
							<p class="line-clamp-3">{t.comments[0]?.body ?? ''}</p>
							<div class="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
								{#if t.priority !== 'none'}
									<Badge
										variant={t.priority === 'urgent' ? 'destructive' : 'outline'}
										class="text-[0.6rem]"
									>
										{PRIORITY_LABEL[t.priority]}
									</Badge>
								{/if}
								{#each t.labels as l (l)}
									<Badge variant="secondary" class="text-[0.6rem]">{l}</Badge>
								{/each}
								{#if t.dueAt}
									<span class={overdue(t) ? 'text-destructive' : ''}>
										Due {formatDate(t.dueAt)}
									</span>
								{/if}
								{#if t.assignee}<span class="ms-auto">{t.assignee.name}</span>{/if}
							</div>
						</article>
					{/each}
				</section>
			{/each}
		</div>
	{/if}
</div>
