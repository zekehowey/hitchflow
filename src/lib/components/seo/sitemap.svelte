<!--
	Which static pages and CMS items are listed in the site's sitemap.xml (Webflow's sitemap beta),
	per language. Each switch saves straight away; several can be changed at once.
-->
<script lang="ts">
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { errorMessage } from '#lib/errors.js';
	import { Held } from '#lib/held.svelte.js';
	import { sitemapEntries, setSitemapEntries } from '#lib/remote/seo-settings.remote.js';

	let {
		siteId,
		canEdit,
		address,
		locales,
		collections,
		publishHref
	}: {
		siteId: string;
		canEdit: boolean;
		address: string | null;
		locales: { id: string; cmsLocaleId: string; tag: string; name: string; primary: boolean }[];
		collections: { id: string; name: string; slug: string }[];
		publishHref: string | null;
	} = $props();

	/** '' for static pages, else a collection id. */
	let target = $state('');
	/** '' for the primary language, else a locale tag. */
	let language = $state('');
	let search = $state('');
	let shown = $state(100);

	const locale = $derived(locales.find((l) => !l.primary && l.tag === language) ?? null);
	const collection = $derived(collections.find((c) => c.id === target) ?? null);
	const args = $derived({
		siteId,
		collectionId: collection?.id ?? null,
		localeId: locale ? (collection ? locale.cmsLocaleId : locale.id) : null
	});
	const entriesQ = $derived(sitemapEntries(args));
	const held = new Held(
		() => entriesQ,
		() => `${siteId}:${args.collectionId}:${args.localeId}`
	);

	/** Switches flipped here and not yet back from Webflow, by id. */
	let pending = $state<Record<string, boolean>>({});
	const entries = $derived(
		(held.data?.entries ?? []).map((e) => ({ ...e, included: pending[e.id] ?? e.included }))
	);
	const filtered = $derived.by(() => {
		const q = search.trim().toLowerCase();
		return q
			? entries.filter((e) => e.name.toLowerCase().includes(q) || e.slug.toLowerCase().includes(q))
			: entries;
	});
	const includedCount = $derived(entries.filter((e) => e.included).length);
	let bulkBusy = $state(false);

	const path = (slug: string) =>
		collection ? `/${collection.slug}/${slug}` : slug ? `/${slug}` : '/';
	const prefix = $derived(locale ? `/${locale.tag.toLowerCase()}` : '');

	async function set(changes: { id: string; included: boolean }[]) {
		if (!changes.length) return;
		pending = { ...pending, ...Object.fromEntries(changes.map((c) => [c.id, c.included])) };
		try {
			await setSitemapEntries({ ...args, entries: changes });
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			const ids = changes.map((c) => c.id);
			pending = Object.fromEntries(Object.entries(pending).filter(([id]) => !ids.includes(id)));
		}
	}

	async function setAll(included: boolean) {
		const changes = filtered
			.filter((e) => e.included !== included)
			.map((e) => ({ id: e.id, included }));
		if (!changes.length) return;
		bulkBusy = true;
		await set(changes);
		bulkBusy = false;
		toast.success(
			`${included ? 'Listed' : 'Left out'} ${changes.length} ${changes.length === 1 ? (collection ? 'item' : 'page') : collection ? 'items' : 'pages'}.`
		);
	}

	function choose() {
		search = '';
		shown = 100;
		pending = {};
	}
</script>

<Card.Root>
	<Card.Header>
		<Card.Title>Sitemap</Card.Title>
		<Card.Description>
			Which pages Webflow lists in the site's sitemap.xml, the map search engines read. Leaving a
			page out doesn't hide it; use robots.txt or the page's settings for that.
		</Card.Description>
	</Card.Header>
	<Card.Content class="grid gap-4">
		<div class="grid gap-3 sm:grid-cols-3">
			<Field.Field>
				<Field.Label for="sitemap-target">Show</Field.Label>
				<NativeSelect.Root id="sitemap-target" bind:value={target} onchange={choose}>
					<NativeSelect.Option value="">Static pages</NativeSelect.Option>
					{#if collections.length}
						<NativeSelect.OptGroup label="CMS items">
							{#each collections as c (c.id)}
								<NativeSelect.Option value={c.id}>{c.name}</NativeSelect.Option>
							{/each}
						</NativeSelect.OptGroup>
					{/if}
				</NativeSelect.Root>
			</Field.Field>
			{#if locales.length > 1}
				<Field.Field>
					<Field.Label for="sitemap-language">Language</Field.Label>
					<NativeSelect.Root id="sitemap-language" bind:value={language} onchange={choose}>
						{#each locales as l (l.tag)}
							<NativeSelect.Option value={l.primary ? '' : l.tag}>{l.name}</NativeSelect.Option>
						{/each}
					</NativeSelect.Root>
				</Field.Field>
			{/if}
			<Field.Field>
				<Field.Label for="sitemap-search">Search</Field.Label>
				<Input
					id="sitemap-search"
					type="search"
					placeholder="Name or address"
					bind:value={search}
					oninput={() => (shown = 100)}
				/>
			</Field.Field>
		</div>

		{#if held.error}
			<div class="flex flex-col items-start gap-2 text-sm" role="alert">
				<p class="text-destructive">{errorMessage(held.error)}</p>
				<Button size="sm" variant="outline" onclick={() => void entriesQ.refresh()}>
					Try again
				</Button>
			</div>
		{:else if !held.data}
			<Skeleton class="h-64 w-full" />
		{:else}
			<div class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
				<span class="me-auto" role="status">
					{includedCount} of {entries.length} listed{search.trim()
						? ` · ${filtered.length} match “${search.trim()}”`
						: ''}
				</span>
				{#if canEdit && filtered.length}
					<Button size="sm" variant="outline" disabled={bulkBusy} onclick={() => void setAll(true)}>
						{#if bulkBusy}<Spinner />{/if}
						List {search.trim() ? 'these' : 'all'}
					</Button>
					<Button
						size="sm"
						variant="outline"
						disabled={bulkBusy}
						onclick={() => void setAll(false)}
					>
						Leave {search.trim() ? 'these' : 'all'} out
					</Button>
				{/if}
			</div>
			{#if filtered.length}
				<div
					class="overflow-x-auto rounded-lg border transition-opacity"
					class:opacity-60={held.stale}
				>
					<Table.Root>
						<Table.Header>
							<Table.Row>
								<Table.Head class="w-14">Listed</Table.Head>
								<Table.Head>{collection ? 'Item' : 'Page'}</Table.Head>
								<Table.Head class="hidden sm:table-cell">Address</Table.Head>
							</Table.Row>
						</Table.Header>
						<Table.Body>
							{#each filtered.slice(0, shown) as e (e.id)}
								<Table.Row>
									<Table.Cell>
										<Switch
											checked={e.included}
											disabled={!canEdit || e.id in pending}
											aria-label="List {e.name} in the sitemap"
											onCheckedChange={(on: boolean) => void set([{ id: e.id, included: on }])}
										/>
									</Table.Cell>
									<Table.Cell class="max-w-64 truncate font-medium" title={e.name}>
										{e.name}
									</Table.Cell>
									<Table.Cell class="hidden max-w-72 font-mono text-xs break-all sm:table-cell">
										{#if address}
											<a
												class="underline-offset-2 hover:underline"
												href="{address}{prefix}{path(e.slug)}"
												target="_blank"
												rel="noopener noreferrer"
											>
												{prefix}{path(e.slug)}
											</a>
										{:else}
											{prefix}{path(e.slug)}
										{/if}
									</Table.Cell>
								</Table.Row>
							{/each}
						</Table.Body>
					</Table.Root>
				</div>
				{#if filtered.length > shown}
					<Button
						size="sm"
						variant="outline"
						class="justify-self-start"
						onclick={() => (shown += 200)}
					>
						Show more ({filtered.length - shown} left)
					</Button>
				{/if}
			{:else}
				<p class="text-sm text-muted-foreground">
					{entries.length ? `Nothing matches “${search.trim()}”.` : 'Nothing to list here.'}
				</p>
			{/if}
			<p class="text-xs text-muted-foreground">
				Draft and archived pages are never listed. sitemap.xml changes the next time the site is
				published.
				{#if publishHref}<a class="underline underline-offset-2" href={publishHref}>Publish</a>{/if}
			</p>
		{/if}
	</Card.Content>
</Card.Root>
