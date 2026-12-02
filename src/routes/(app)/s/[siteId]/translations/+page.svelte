<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { TRANSLATION_STATES, type TranslationState } from '#lib/locales.js';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { translationOverview } from '#lib/remote/translations.remote.js';
	import { staticTargets } from '#lib/remote/static-translations.remote.js';
	import { Input } from '#lib/components/ui/input/index.js';

	const siteId = $derived(page.params.siteId!);
	const overview = $derived(translationOverview(siteId));
	const data = $derived(overview.current);

	// The language shown lives in the URL (?lang=fr), so links keep it.
	const lang = $derived(
		data?.languages.find((l) => l.tag === page.url.searchParams.get('lang'))?.tag ??
			data?.languages[0]?.tag ??
			''
	);
	const language = $derived(data?.languages.find((l) => l.tag === lang));
	function pick(tag: string) {
		const next = new URL(page.url.href);
		next.searchParams.set('lang', tag);
		void goto(next, { replace: true, reset: false });
	}

	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.cms(siteId), topics.roles(siteId)],
		() => overview.refresh()
	);

	/** Bar segments, in the order they read best: done, behind, partly, not started. */
	const SEGMENTS: { state: TranslationState; class: string }[] = [
		{ state: 'translated', class: 'bg-emerald-500' },
		{ state: 'outdated', class: 'bg-orange-500' },
		{ state: 'partial', class: 'bg-amber-400' },
		{ state: 'untranslated', class: 'bg-muted-foreground/25' }
	];
	// Pages and components, for roles with Pages & SEO.
	const targetsQuery = $derived(data?.modules.pages ? staticTargets(siteId) : null);
	const targets = $derived(targetsQuery?.current);
	let pageSearch = $state('');
	const pages = $derived(
		(targets?.pages ?? []).filter(
			(p) =>
				!pageSearch.trim() ||
				`${p.title} ${p.path}`.toLowerCase().includes(pageSearch.trim().toLowerCase())
		)
	);
	const KIND_LABEL: Record<string, string> = {
		home: 'Home',
		template: 'Collection template',
		utility: 'Utility'
	};

	const notCopied = $derived(
		!!data &&
			data.collections.some((c) => c.itemCount > 0) &&
			data.collections.every((c) => (c.byLanguage[lang]?.total ?? 0) === 0)
	);
</script>

<PageHeader title="Translations" />

<div class="flex flex-col gap-4 p-4 md:p-6">
	{#if overview.error}
		<p class="text-sm text-destructive">{errorMessage(overview.error)}</p>
	{:else if !data}
		<Skeleton class="h-8 w-64" />
		<div class="grid gap-2">
			{#each [1, 2, 3] as row (row)}<Skeleton class="h-12 w-full" />{/each}
		</div>
	{:else if !data.languages.length}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="LanguagesIcon" /></Empty.Media>
				<Empty.Title>This site is in one language</Empty.Title>
				<Empty.Description>
					Add languages in Webflow's Localization settings to translate the site's CMS items, pages
					and components here.
				</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else}
		<p class="max-w-3xl text-sm text-muted-foreground">
			Translate {[data.modules.cms && 'CMS items', data.modules.pages && 'pages and components']
				.filter(Boolean)
				.join(', ')} from {data.primary ?? 'the primary language'}. Text is translated; images,
			references, options and other settings are the same in every language.
		</p>
		{#if data.languages.length > 1}
			<Tabs.Root value={lang} onValueChange={(v: string) => v && pick(v)}>
				<Tabs.List>
					{#each data.languages as l (l.tag)}
						<Tabs.Trigger value={l.tag}>{l.displayName}</Tabs.Trigger>
					{/each}
				</Tabs.List>
			</Tabs.Root>
		{/if}
		{#if language && !language.canEdit}
			<p class="flex items-center gap-1.5 text-sm text-muted-foreground">
				<Icon name="LockIcon" class="size-3.5" />Your role can read {language.displayName} but not change
				it.
			</p>
		{/if}
		{#if data.modules.cms}
			<h2 class="pt-2 text-base font-medium">CMS</h2>
			{#if notCopied}
				<p
					class="rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-sm"
					role="status"
				>
					{language?.displayName ?? 'This language'} hasn't been copied from Webflow yet. It is copied
					with the next sync of the CMS (every few hours, or Sync now on the CMS page).
				</p>
			{/if}

			<div class="overflow-x-auto rounded-lg border">
				<Table.Root>
					<Table.Header>
						<Table.Row>
							<Table.Head>Collection</Table.Head>
							<Table.Head class="w-[40%] min-w-40">Progress</Table.Head>
							{#each SEGMENTS as segment (segment.state)}
								<Table.Head class="text-end whitespace-nowrap">
									{TRANSLATION_STATES[segment.state]}
								</Table.Head>
							{/each}
						</Table.Row>
					</Table.Header>
					<Table.Body>
						{#each data.collections as c (c.id)}
							{@const counts = c.byLanguage[lang]}
							{@const total = counts?.total ?? 0}
							<Table.Row>
								<Table.Cell class="font-medium">
									<a
										class="underline-offset-4 hover:underline"
										href="/s/{siteId}/translations/{lang}/{c.id}"
									>
										{c.displayName}
									</a>
								</Table.Cell>
								<Table.Cell>
									{#if total}
										<div
											class="flex h-2 w-full overflow-hidden rounded-full bg-muted"
											role="img"
											aria-label="{counts.translated} of {total} translated"
										>
											{#each SEGMENTS as segment (segment.state)}
												{#if counts[segment.state]}
													<div
														class={segment.class}
														style="width: {(counts[segment.state] / total) * 100}%"
													></div>
												{/if}
											{/each}
										</div>
									{:else}
										<span class="text-xs text-muted-foreground">No items</span>
									{/if}
								</Table.Cell>
								{#each SEGMENTS as segment (segment.state)}
									<Table.Cell class="text-end tabular-nums">
										{#if counts?.[segment.state]}
											<a
												class="underline-offset-4 hover:underline"
												href="/s/{siteId}/translations/{lang}/{c.id}?state={segment.state}"
											>
												{counts[segment.state]}
											</a>
										{:else}
											<span class="text-muted-foreground">0</span>
										{/if}
									</Table.Cell>
								{/each}
							</Table.Row>
						{:else}
							<Table.Row>
								<Table.Cell colspan={6} class="text-center text-muted-foreground">
									No collections you can see.
								</Table.Cell>
							</Table.Row>
						{/each}
					</Table.Body>
				</Table.Root>
			</div>
			<div class="flex flex-wrap gap-3 text-xs text-muted-foreground">
				{#each SEGMENTS as segment (segment.state)}
					<span class="flex items-center gap-1.5">
						<span class="size-2 rounded-full {segment.class}"></span>
						{TRANSLATION_STATES[segment.state]}
					</span>
				{/each}
				<Badge variant="outline" class="font-normal">
					“Changed since”: the original was edited after the translation.
				</Badge>
			</div>
		{/if}

		{#if data.modules.pages}
			<section id="pages" aria-labelledby="pages-heading" class="flex scroll-mt-4 flex-col gap-4">
				<div class="flex flex-wrap items-center gap-2 pt-2">
					<h2 class="text-base font-medium" id="pages-heading">Pages</h2>
					<Input
						type="search"
						class="ms-auto h-8 w-56"
						placeholder="Search pages"
						aria-label="Search pages"
						bind:value={pageSearch}
					/>
				</div>
				{#if targetsQuery?.error}
					<p class="text-sm text-destructive">{errorMessage(targetsQuery.error)}</p>
				{:else if !targets}
					<Skeleton class="h-40 w-full" />
				{:else if targets.pages === null}
					<p class="text-sm text-muted-foreground">
						This site's Webflow token can't read pages. Reconnect it with pages:read and
						pages:write.
					</p>
				{:else}
					<div class="overflow-hidden rounded-lg border">
						<Table.Root>
							<Table.Body>
								{#each pages as p (p.id)}
									<Table.Row class="relative">
										<Table.Cell>
											<a
												href="/s/{siteId}/translations/{lang}/page/{p.id}"
												class="font-medium after:absolute after:inset-0"
											>
												{p.title || 'Untitled'}
											</a>
											<p class="font-mono text-xs text-muted-foreground">{p.path}</p>
										</Table.Cell>
										<Table.Cell class="text-end">
											{#if KIND_LABEL[p.kind]}
												<Badge variant="outline" class="font-normal">{KIND_LABEL[p.kind]}</Badge>
											{/if}
											{#if p.draft}<Badge variant="secondary">Draft</Badge>{/if}
										</Table.Cell>
									</Table.Row>
								{:else}
									<Table.Row>
										<Table.Cell class="text-center text-muted-foreground">
											No pages match.
										</Table.Cell>
									</Table.Row>
								{/each}
							</Table.Body>
						</Table.Root>
					</div>
				{/if}
			</section>

			<section
				id="components"
				aria-labelledby="components-heading"
				class="flex scroll-mt-4 flex-col gap-4"
			>
				<h2 class="pt-2 text-base font-medium" id="components-heading">Components</h2>
				{#if !targets}
					<Skeleton class="h-24 w-full" />
				{:else if targets.components === null}
					<p class="text-sm text-muted-foreground">
						This site's Webflow token can't read components. Reconnect it with components:read and
						components:write to translate them.
					</p>
				{:else if !targets.components.length}
					<p class="text-sm text-muted-foreground">This site has no components to translate.</p>
				{:else}
					<div class="overflow-hidden rounded-lg border">
						<Table.Root>
							<Table.Body>
								{#each targets.components as c (c.id)}
									<Table.Row class="relative">
										<Table.Cell>
											<a
												href="/s/{siteId}/translations/{lang}/component/{c.id}"
												class="font-medium after:absolute after:inset-0"
											>
												{c.name}
											</a>
										</Table.Cell>
										<Table.Cell class="text-end text-xs text-muted-foreground">
											{c.group}
										</Table.Cell>
									</Table.Row>
								{/each}
							</Table.Body>
						</Table.Root>
					</div>
				{/if}
			</section>
		{/if}
	{/if}
</div>
