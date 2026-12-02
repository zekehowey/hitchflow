<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import { getMySites } from '#lib/remote/app.remote.js';
	import { siteLanguages } from '#lib/remote/translations.remote.js';
	import { untrack } from 'svelte';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import LengthMeter from '#lib/components/pages/length-meter.svelte';
	import SearchPreview from '#lib/components/pages/search-preview.svelte';
	import SocialPreview from '#lib/components/pages/social-preview.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { eventValue } from '#lib/utils.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import {
		DESCRIPTION_IDEAL,
		SCHEMA_TEMPLATES,
		TITLE_IDEAL,
		descriptionHealth,
		effective,
		titleHealth
	} from '#lib/pages/seo.js';
	import {
		getPage,
		updatePage,
		updateSchemaMarkup,
		type PageView
	} from '#lib/remote/pages.remote.js';

	const siteId = $derived(page.params.siteId!);
	const pageId = $derived(page.params.pageId!);
	const data = $derived(getPage({ siteId, pageId }));
	// Languages the page can be translated into (Webflow Localization).
	const mySites = getMySites();
	const multilingual = $derived(
		(mySites.current?.find((x) => x.id === siteId)?.languages ?? 0) > 0
	);
	const languagesQuery = $derived(multilingual ? siteLanguages(siteId) : null);
	const languages = $derived(languagesQuery?.current?.locales.filter((l) => !l.primary) ?? []);
	const realtime = getRealtime();

	type Form = Pick<
		PageView,
		| 'title'
		| 'slug'
		| 'seoTitle'
		| 'seoDescription'
		| 'ogTitle'
		| 'ogTitleCopied'
		| 'ogDescription'
		| 'ogDescriptionCopied'
	>;
	const FIELDS: (keyof Form)[] = [
		'title',
		'slug',
		'seoTitle',
		'seoDescription',
		'ogTitle',
		'ogTitleCopied',
		'ogDescription',
		'ogDescriptionCopied'
	];
	const pick = (p: PageView): Form =>
		Object.fromEntries(FIELDS.map((f) => [f, p[f]])) as unknown as Form;

	let form = $state<Form | null>(null);
	let base = $state<Form | null>(null);
	let schema = $state('');
	let schemaBase = $state('');
	let saving = $state(false);
	let conflict = $state<{ fields: (keyof Form)[]; current: PageView } | null>(null);
	let changedElsewhere = $state(false);

	// The form starts from the page once; later changes by others are offered, not forced.
	$effect(() => {
		const current = data.current;
		if (!current) return;
		untrack(() => {
			if (!form) {
				form = pick(current.page);
				base = pick(current.page);
				schema = current.schema.text;
				schemaBase = current.schema.text;
			} else if (FIELDS.some((f) => current.page[f] !== base![f])) {
				changedElsewhere = true;
			}
		});
	});
	live(
		() => realtime.site,
		() => [topics.pages(siteId)],
		() => data.refresh()
	);

	const changed = $derived(form && base ? FIELDS.filter((f) => form![f] !== base![f]) : []);
	const preview = $derived(form ? effective(form) : null);

	function reload() {
		const current = data.current;
		if (!current) return;
		form = pick(current.page);
		base = pick(current.page);
		changedElsewhere = false;
		conflict = null;
	}

	async function save(event?: SubmitEvent) {
		event?.preventDefault();
		if (!form || !base || saving) return;
		saving = true;
		try {
			if (changed.length) {
				const changes = Object.fromEntries(changed.map((f) => [f, form![f]]));
				const baseValues = Object.fromEntries(changed.map((f) => [f, base![f]]));
				const result = await updatePage({ siteId, pageId, changes, base: baseValues });
				if (!result.ok) {
					conflict = { fields: result.conflicts, current: result.current };
					return;
				}
				base = pick(result.page);
				form = { ...form, ...pick(result.page) };
				changedElsewhere = false;
			}
			if (schema !== schemaBase) {
				await updateSchemaMarkup({ siteId, pageId, jsonLd: schema });
				schemaBase = schema;
			}
			toast.success('Saved to Webflow. Publish the site to make it live.');
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			saving = false;
		}
	}

	/** Keep my values for the conflicting fields: save over theirs. */
	function keepMine() {
		if (!conflict || !base) return;
		base = {
			...base,
			...Object.fromEntries(conflict.fields.map((f) => [f, conflict!.current[f]]))
		};
		conflict = null;
		void save();
	}
	function takeTheirs() {
		if (!conflict || !form || !base) return;
		const theirs = Object.fromEntries(conflict.fields.map((f) => [f, conflict!.current[f]]));
		form = { ...form, ...theirs };
		base = { ...base, ...theirs };
		conflict = null;
	}

	const schemaError = $derived.by(() => {
		if (!schema.trim()) return null;
		try {
			const parsed: unknown = JSON.parse(schema.replace(/^\s*<script[^>]*>|<\/script>\s*$/gi, ''));
			return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
				? null
				: 'Use one JSON object.';
		} catch (e) {
			return e instanceof Error ? e.message : 'Not valid JSON.';
		}
	});
	function useTemplate(name: string) {
		const p = data.current;
		if (!name || !p) return;
		const url = `https://${p.domain ?? 'example.com'}${p.page.path}`;
		schema = JSON.stringify(
			SCHEMA_TEMPLATES[name]({ name: form?.title ?? p.page.title, url }),
			null,
			2
		);
	}

	const LABELS: Record<keyof Form, string> = {
		title: 'Page title',
		slug: 'Address',
		seoTitle: 'Search title',
		seoDescription: 'Meta description',
		ogTitle: 'Social title',
		ogTitleCopied: 'Social title',
		ogDescription: 'Social description',
		ogDescriptionCopied: 'Social description'
	};
</script>

<PageHeader
	title={data.current?.page.title ?? 'Page'}
	crumbs={[{ label: 'Pages & SEO', href: `/s/${siteId}/pages` }]}
>
	{#snippet actions()}
		{#if languages.length}
			<DropdownMenu.Root>
				<DropdownMenu.Trigger>
					{#snippet child({ props })}
						<Button {...props} size="sm" variant="ghost">
							<Icon name="LanguagesIcon" /><span class="hidden sm:inline">Translate</span>
						</Button>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.Content align="end" class="w-52">
					<DropdownMenu.Label>Translate into</DropdownMenu.Label>
					{#each languages as l (l.tag)}
						<DropdownMenu.Item
							onSelect={() => goto(`/s/${siteId}/translations/${l.tag}/page/${pageId}`)}
						>
							{l.displayName}
							{#if !l.canEdit}<Icon name="LockIcon" class="ms-auto size-3.5" />{/if}
						</DropdownMenu.Item>
					{/each}
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		{/if}
		{#if form && data.current && !data.current.canEdit}
			<Badge variant="outline" class="gap-1">
				<Icon name="LockIcon" class="size-3" />Read-only
			</Badge>
		{:else if form}
			<Button
				size="sm"
				onclick={() => save()}
				disabled={saving || (!changed.length && schema === schemaBase) || !!schemaError}
			>
				<Icon name="SaveIcon" />{saving ? 'Saving…' : 'Save'}
			</Button>
		{/if}
	{/snippet}
</PageHeader>

<div class="flex flex-col gap-4 p-4 md:p-6">
	{#if data.error}
		<p class="text-sm text-destructive">{errorMessage(data.error)}</p>
	{:else if !data.current || !form}
		<Skeleton class="h-96 w-full" />
	{:else}
		{@const p = data.current.page}
		{#if conflict}
			<div
				class="flex flex-col gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm"
				role="alert"
			>
				<p>
					Someone else changed {conflict.fields.map((f) => LABELS[f]).join(', ')} while you were editing.
				</p>
				<div class="flex gap-2">
					<Button size="sm" variant="outline" onclick={takeTheirs}>Use theirs</Button>
					<Button size="sm" onclick={keepMine}>Save mine over it</Button>
				</div>
			</div>
		{:else if changedElsewhere}
			<div
				class="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/50 p-3 text-sm"
				role="status"
			>
				Someone else saved this page.
				{#if !changed.length}
					<Button size="sm" variant="outline" onclick={reload}>Show their changes</Button>
				{:else}
					<span class="text-muted-foreground">Saving checks your changes against theirs.</span>
				{/if}
			</div>
		{/if}
		<div class="flex flex-wrap gap-1.5">
			{#if p.draft}<Badge variant="secondary">Draft</Badge>{/if}
			{#if p.archived}<Badge variant="secondary">Archived</Badge>{/if}
			{#if p.kind === 'template'}<Badge variant="outline">Collection template</Badge>{/if}
			<span class="font-mono text-xs text-muted-foreground">{p.path}</span>
		</div>
		<div class="grid gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
			<form class="flex flex-col gap-4" onsubmit={save}>
				<!-- A role limited to other languages reads the original's settings. -->
				<fieldset class="contents" disabled={!data.current.canEdit}>
					<Card.Root>
						<Card.Header><Card.Title>Page</Card.Title></Card.Header>
						<Card.Content>
							<Field.Group>
								<Field.Field>
									<Field.Label for="page-title">Page title</Field.Label>
									<Input id="page-title" bind:value={form.title} maxlength={256} required />
									<Field.Description>The name in Webflow's page list.</Field.Description>
								</Field.Field>
								<Field.Field>
									<Field.Label for="page-slug">Address</Field.Label>
									<div class="flex items-center gap-1">
										<span class="font-mono text-sm text-muted-foreground">
											{p.path.replace(/[^/]*$/, '')}
										</span>
										<Input
											id="page-slug"
											class="font-mono"
											bind:value={form.slug}
											disabled={p.slugLocked}
											pattern="[a-z0-9]+(-[a-z0-9]+)*"
										/>
									</div>
									<Field.Description>
										{p.slugLocked
											? 'The home page, collection templates and utility pages keep their address.'
											: 'Changing it breaks links to the old address unless you add a redirect in Webflow.'}
									</Field.Description>
								</Field.Field>
							</Field.Group>
						</Card.Content>
					</Card.Root>

					<Card.Root>
						<Card.Header><Card.Title>Search</Card.Title></Card.Header>
						<Card.Content>
							<Field.Group>
								<Field.Field>
									<div class="flex items-center justify-between">
										<Field.Label for="seo-title">Search title</Field.Label>
										<LengthMeter
											length={(form.seoTitle || form.title).length}
											ideal={TITLE_IDEAL}
											health={titleHealth(form.seoTitle || form.title)}
										/>
									</div>
									<Input id="seo-title" bind:value={form.seoTitle} placeholder={form.title} />
								</Field.Field>
								<Field.Field>
									<div class="flex items-center justify-between">
										<Field.Label for="seo-description">Meta description</Field.Label>
										<LengthMeter
											length={form.seoDescription.length}
											ideal={DESCRIPTION_IDEAL}
											health={descriptionHealth(form.seoDescription)}
										/>
									</div>
									<Textarea id="seo-description" bind:value={form.seoDescription} rows={3} />
								</Field.Field>
							</Field.Group>
						</Card.Content>
					</Card.Root>

					<Card.Root>
						<Card.Header>
							<Card.Title>Social sharing</Card.Title>
							<Card.Description>
								Shown when the page is shared on social networks and chat apps.
							</Card.Description>
						</Card.Header>
						<Card.Content>
							<Field.Group>
								<Field.Field orientation="horizontal">
									<Switch id="og-title-copied" bind:checked={form.ogTitleCopied} />
									<Field.Label for="og-title-copied">Same title as search</Field.Label>
								</Field.Field>
								{#if !form.ogTitleCopied}
									<Field.Field>
										<Field.Label for="og-title">Social title</Field.Label>
										<Input
											id="og-title"
											bind:value={form.ogTitle}
											placeholder={preview?.searchTitle}
										/>
									</Field.Field>
								{/if}
								<Field.Field orientation="horizontal">
									<Switch id="og-description-copied" bind:checked={form.ogDescriptionCopied} />
									<Field.Label for="og-description-copied">Same description as search</Field.Label>
								</Field.Field>
								{#if !form.ogDescriptionCopied}
									<Field.Field>
										<Field.Label for="og-description">Social description</Field.Label>
										<Textarea id="og-description" bind:value={form.ogDescription} rows={2} />
									</Field.Field>
								{/if}
							</Field.Group>
						</Card.Content>
					</Card.Root>

					<Card.Root>
						<Card.Header>
							<Card.Title>Schema markup</Card.Title>
							<Card.Description>
								Structured data (JSON-LD) that helps search engines understand the page.
								{#if !data.current.schema.available}
									Webflow's schema markup API is in beta and isn't available for this site's token.
								{/if}
							</Card.Description>
						</Card.Header>
						<Card.Content>
							<Field.Group>
								<Field.Field>
									<div class="flex items-center justify-between gap-2">
										<Field.Label for="schema">JSON-LD</Field.Label>
										<NativeSelect.Root
											class="h-8 w-auto text-xs"
											aria-label="Start from a template"
											value=""
											onchange={(e: Event) => useTemplate(eventValue(e))}
											disabled={!data.current.schema.available}
										>
											<NativeSelect.Option value="">Start from…</NativeSelect.Option>
											{#each Object.keys(SCHEMA_TEMPLATES) as name (name)}
												<NativeSelect.Option value={name}>{name}</NativeSelect.Option>
											{/each}
										</NativeSelect.Root>
									</div>
									<Textarea
										id="schema"
										class="font-mono text-xs"
										rows={10}
										bind:value={schema}
										spellcheck={false}
										disabled={!data.current.schema.available}
										placeholder={'{ "@context": "https://schema.org", "@type": "Organization", … }'}
										aria-invalid={!!schemaError}
									/>
									{#if schemaError}<Field.Error>{schemaError}</Field.Error>{/if}
								</Field.Field>
							</Field.Group>
						</Card.Content>
					</Card.Root>
				</fieldset>
				{#if data.current.text?.length}
					<Card.Root>
						<Card.Header>
							<Card.Title>Text on this page</Card.Title>
							<Card.Description>
								Read only: Webflow lets apps change page text only in secondary languages. Change it
								in the Designer, or suggest a change through Review.{languages.length
									? ' Translate it with Translate, above.'
									: ''}
							</Card.Description>
						</Card.Header>
						<Card.Content>
							<ul class="flex flex-col gap-1.5 text-sm">
								{#each data.current.text as node (node.id)}
									<li class="rounded-md bg-muted/50 px-2 py-1">{node.text}</li>
								{/each}
							</ul>
						</Card.Content>
					</Card.Root>
				{/if}
			</form>

			<aside class="flex flex-col gap-4 xl:sticky xl:top-4 xl:self-start" aria-label="Previews">
				<div class="flex flex-col gap-1.5">
					<span class="text-xs font-medium text-muted-foreground">Search result</span>
					<SearchPreview
						domain={data.current.domain}
						path={p.path}
						title={preview?.searchTitle ?? ''}
						description={preview?.searchDescription ?? ''}
					/>
				</div>
				<div class="flex flex-col gap-1.5">
					<span class="text-xs font-medium text-muted-foreground">Social card</span>
					<SocialPreview
						domain={data.current.domain}
						title={preview?.ogTitle ?? ''}
						description={preview?.ogDescription ?? ''}
					/>
				</div>
			</aside>
		</div>
	{/if}
</div>
