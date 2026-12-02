<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { SvelteMap } from 'svelte/reactivity';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import * as ToggleGroup from '#lib/components/ui/toggle-group/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import LengthMeter from '#lib/components/pages/length-meter.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { timeAgo } from '#lib/time.js';
	import { eventValue } from '#lib/utils.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import {
		DESCRIPTION_IDEAL,
		TITLE_IDEAL,
		descriptionHealth,
		titleHealth
	} from '#lib/pages/seo.js';
	import { listPages, updatePages, type PageView } from '#lib/remote/pages.remote.js';

	const siteId = $derived(page.params.siteId!);
	const pages = $derived(listPages(siteId));
	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.pages(siteId)],
		() => pages.refresh()
	);

	const view = $derived(page.url.searchParams.get('view') === 'seo' ? 'seo' : 'list');
	let search = $state('');
	let showArchived = $state(false);

	const shown = $derived(
		(pages.current?.pages ?? []).filter((p) => {
			if (p.archived && !showArchived) return false;
			const q = search.trim().toLowerCase();
			return (
				!q ||
				p.title.toLowerCase().includes(q) ||
				p.path.toLowerCase().includes(q) ||
				p.seoTitle.toLowerCase().includes(q)
			);
		})
	);
	const depth = (p: PageView) => Math.max(0, p.path.split('/').filter(Boolean).length - 1);
	const issues = (p: PageView) =>
		[
			titleHealth(p.seoTitle || p.title) !== 'good' ? 'title' : null,
			descriptionHealth(p.seoDescription) !== 'good' ? 'description' : null
		].filter(Boolean);

	// ---- the bulk SEO table: edits kept per page with the values they started from
	type Edit = { seoTitle?: string; seoDescription?: string };
	const edits = new SvelteMap<string, Edit>();
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never shown
	const bases = new Map<string, { seoTitle: string; seoDescription: string }>();
	const problems = new SvelteMap<string, string>();
	let saving = $state(false);

	function edit(p: PageView, field: keyof Edit, value: string) {
		if (!bases.has(p.id))
			bases.set(p.id, { seoTitle: p.seoTitle, seoDescription: p.seoDescription });
		const next = { ...edits.get(p.id), [field]: value };
		const base = bases.get(p.id)!;
		if ((next.seoTitle ?? base.seoTitle) === base.seoTitle) delete next.seoTitle;
		if ((next.seoDescription ?? base.seoDescription) === base.seoDescription)
			delete next.seoDescription;
		if (Object.keys(next).length) edits.set(p.id, next);
		else edits.delete(p.id);
		problems.delete(p.id);
	}
	const value = (p: PageView, field: keyof Edit) => edits.get(p.id)?.[field] ?? p[field];

	async function saveAll() {
		saving = true;
		try {
			const { results } = await updatePages({
				siteId,
				edits: [...edits].map(([pageId, changes]) => ({
					pageId,
					changes,
					base: bases.get(pageId) ?? {}
				}))
			});
			for (const r of results) {
				if (r.ok) {
					edits.delete(r.pageId);
					bases.delete(r.pageId);
				} else {
					problems.set(
						r.pageId,
						r.conflicts?.length
							? 'Someone else changed this page. Their version is shown; your edit is kept here.'
							: (r.error ?? 'Not saved.')
					);
				}
			}
			const saved = results.filter((r) => r.ok).length;
			if (saved) toast.success(`Saved ${saved} ${saved === 1 ? 'page' : 'pages'}.`);
			if (saved < results.length)
				toast.error(`${results.length - saved} not saved. See the marked rows.`);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			saving = false;
		}
	}

	const kindLabel: Record<PageView['kind'], string | null> = {
		home: 'Home',
		page: null,
		template: 'Collection template',
		utility: 'Utility'
	};
</script>

<PageHeader
	title="Pages & SEO"
	description="Page titles, addresses, search and social previews, and schema markup."
>
	{#snippet actions()}
		{#if view === 'seo' && edits.size}
			<Button size="sm" variant="ghost" onclick={() => (edits.clear(), problems.clear())}>
				Discard
			</Button>
			<Button size="sm" onclick={saveAll} disabled={saving}>
				{saving ? 'Saving…' : `Save ${edits.size} ${edits.size === 1 ? 'page' : 'pages'}`}
			</Button>
		{/if}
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
				if (v) void goto(v === 'seo' ? '?view=seo' : '?', { replace: true, reset: false });
			}}
			aria-label="View"
		>
			<ToggleGroup.Item value="list"><Icon name="ListIcon" />Pages</ToggleGroup.Item>
			<ToggleGroup.Item value="seo"><Icon name="SearchIcon" />SEO table</ToggleGroup.Item>
		</ToggleGroup.Root>
		<Input
			class="h-8 w-56"
			placeholder="Search pages"
			aria-label="Search pages"
			bind:value={search}
		/>
		<label class="flex items-center gap-1.5 text-sm text-muted-foreground">
			<Checkbox bind:checked={showArchived} /> Archived
		</label>
	</div>

	{#if pages.error}
		<p class="text-sm text-destructive">{errorMessage(pages.error)}</p>
	{:else if !pages.current}
		<Skeleton class="h-80 w-full" />
	{:else if !pages.current.available}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="LockIcon" /></Empty.Media>
				<Empty.Title>Pages aren't available</Empty.Title>
				<Empty.Description>
					This site's Webflow token can't read pages. Reconnect it with the pages:read and
					pages:write scopes.
				</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else if view === 'list'}
		<div class="overflow-x-auto rounded-lg border">
			<Table.Root>
				<Table.Header>
					<Table.Row>
						<Table.Head>Page</Table.Head>
						<Table.Head>Search title</Table.Head>
						<Table.Head>SEO</Table.Head>
						<Table.Head class="text-end">Updated</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each shown as p (p.id)}
						{@const problemsFound = issues(p)}
						<Table.Row>
							<Table.Cell>
								<a
									href="/s/{siteId}/pages/{p.id}"
									class="flex flex-col hover:underline"
									style:padding-inline-start="{depth(p) * 1}rem"
								>
									<span class="flex items-center gap-2 font-medium">
										<Icon
											name={p.kind === 'template'
												? 'DatabaseIcon'
												: p.kind === 'home'
													? 'GlobeIcon'
													: 'FileTextIcon'}
											class="size-4 text-muted-foreground"
										/>
										{p.title}
										{#if kindLabel[p.kind]}<Badge variant="outline" class="text-[0.6rem]">
												{kindLabel[p.kind]}
											</Badge>{/if}
										{#if p.draft}<Badge variant="secondary" class="text-[0.6rem]">Draft</Badge>{/if}
										{#if p.archived}<Badge variant="secondary" class="text-[0.6rem]">
												Archived
											</Badge>{/if}
									</span>
									<span class="font-mono text-xs text-muted-foreground">{p.path}</span>
								</a>
							</Table.Cell>
							<Table.Cell class="max-w-72 truncate text-sm">{p.seoTitle || p.title}</Table.Cell>
							<Table.Cell>
								{#if problemsFound.length}
									<span class="text-xs text-amber-700 dark:text-amber-400">
										Check {problemsFound.join(' and ')}
									</span>
								{:else}
									<span class="text-xs text-emerald-700 dark:text-emerald-400">Looks good</span>
								{/if}
							</Table.Cell>
							<Table.Cell class="text-end text-xs whitespace-nowrap text-muted-foreground">
								{timeAgo(p.lastUpdated)}
							</Table.Cell>
						</Table.Row>
					{:else}
						<Table.Row>
							<Table.Cell colspan={4} class="p-8 text-center text-sm text-muted-foreground">
								No pages match.
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		</div>
	{:else}
		<p class="text-sm text-muted-foreground">
			Edit search titles and descriptions for many pages, then save them together. Aim for up to
			{TITLE_IDEAL} characters for titles and {DESCRIPTION_IDEAL} for descriptions.
		</p>
		<div class="overflow-x-auto rounded-lg border">
			<Table.Root>
				<Table.Header>
					<Table.Row>
						<Table.Head class="w-56">Page</Table.Head>
						<Table.Head>Search title</Table.Head>
						<Table.Head>Meta description</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each shown.filter((p) => p.kind !== 'utility') as p (p.id)}
						{@const title = value(p, 'seoTitle')}
						{@const description = value(p, 'seoDescription')}
						<Table.Row
							class={[edits.has(p.id) && 'bg-primary/5', problems.has(p.id) && 'bg-destructive/5']}
						>
							<Table.Cell class="align-top">
								<a href="/s/{siteId}/pages/{p.id}" class="font-medium hover:underline">{p.title}</a>
								<p class="font-mono text-xs text-muted-foreground">{p.path}</p>
								{#if problems.has(p.id)}
									<p class="pt-1 text-xs text-destructive">{problems.get(p.id)}</p>
								{/if}
							</Table.Cell>
							<Table.Cell class="min-w-64 align-top">
								<Input
									value={title}
									placeholder={p.title}
									aria-label={`Search title for ${p.title}`}
									disabled={!pages.current.canEdit}
									oninput={(e: Event) => edit(p, 'seoTitle', eventValue(e))}
								/>
								<div class="flex justify-end pt-1">
									<LengthMeter
										length={(title || p.title).length}
										ideal={TITLE_IDEAL}
										health={titleHealth(title || p.title)}
									/>
								</div>
							</Table.Cell>
							<Table.Cell class="min-w-80 align-top">
								<Textarea
									value={description}
									rows={2}
									aria-label={`Meta description for ${p.title}`}
									disabled={!pages.current.canEdit}
									oninput={(e: Event) => edit(p, 'seoDescription', eventValue(e))}
								/>
								<div class="flex justify-end pt-1">
									<LengthMeter
										length={description.length}
										ideal={DESCRIPTION_IDEAL}
										health={descriptionHealth(description)}
									/>
								</div>
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		</div>
	{/if}
</div>
