<script lang="ts">
	import { page } from '$app/state';
	import { replaceState } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { formatDateTime, timeAgo } from '#lib/time.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import {
		addWebflowWebhook,
		customFonts,
		deleteFont,
		deleteGoogleTag,
		deleteWebflowWebhook,
		googleTags,
		renameSite,
		saveGoogleTag,
		siteDetails,
		updateFont,
		webflowWebhooks
	} from '#lib/remote/site-settings.remote.js';

	const siteId = $derived(page.params.siteId!);
	const details = $derived(siteDetails(siteId));
	const fonts = $derived(customFonts(siteId));
	const tags = $derived(googleTags(siteId));
	const hooks = $derived(webflowWebhooks(siteId));

	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.settings(siteId)],
		() => {
			void fonts.refresh();
			void tags.refresh();
			void hooks.refresh();
		}
	);

	const TABS = ['general', 'fonts', 'google-tags', 'webhooks'] as const;
	type Tab = (typeof TABS)[number];
	const fromUrl = page.url.searchParams.get('tab');
	let tab = $state<Tab>(TABS.includes(fromUrl as Tab) ? (fromUrl as Tab) : 'general');
	function showTab(next: string) {
		tab = next as Tab;
		const url = new URL(page.url.href);
		if (tab === 'general') url.searchParams.delete('tab');
		else url.searchParams.set('tab', tab);
		void replaceState(url, page.state);
	}

	// ------------------------------------------------------------------ rename (Enterprise)
	let renaming = $state(false);
	let newName = $state('');
	let renameBusy = $state(false);
	let renameError = $state('');
	function startRename(current: string) {
		newName = current;
		renameError = '';
		renaming = true;
	}
	async function saveName(event: SubmitEvent) {
		event.preventDefault();
		renameBusy = true;
		renameError = '';
		try {
			await renameSite({ siteId, name: newName });
			renaming = false;
			toast.success('Site renamed.');
		} catch (e) {
			renameError = errorMessage(e);
		} finally {
			renameBusy = false;
		}
	}

	async function copy(text: string) {
		try {
			await navigator.clipboard.writeText(text);
			toast.success('Copied.');
		} catch {
			toast.error('Copy it from the page instead.');
		}
	}

	// ------------------------------------------------------------------ fonts
	type Font = NonNullable<typeof fonts.current>['fonts'][number];
	const WEIGHTS: Record<number, string> = {
		100: 'Thin',
		200: 'Extra light',
		300: 'Light',
		400: 'Regular',
		500: 'Medium',
		600: 'Semibold',
		700: 'Bold',
		800: 'Extra bold',
		900: 'Black'
	};
	const DISPLAYS = {
		swap: 'Swap: show a fallback, then the font',
		auto: 'Auto: the browser decides',
		block: 'Block: wait briefly for the font',
		fallback: 'Fallback: wait very briefly',
		optional: 'Optional: use the font only if it loads fast'
	} as const;
	type Display = keyof typeof DISPLAYS;
	const styleName = (f: { weight: number; italic: boolean }) =>
		`${f.weight} ${WEIGHTS[f.weight] ?? ''}${f.italic ? ' italic' : ''}`.trim();

	const families = $derived(
		Object.entries(Object.groupBy(fonts.current?.fonts ?? [], (f) => f.fontFamily)) as [
			string,
			Font[]
		][]
	);

	// Each font previews in itself, loaded from Webflow's copy.
	// Not reactive state: which fonts were already handed to the browser.
	const loaded: Record<string, true> = {};
	$effect(() => {
		for (const f of fonts.current?.fonts ?? []) {
			if (loaded[f.id] || typeof FontFace === 'undefined') continue;
			loaded[f.id] = true;
			const face = new FontFace(`hf-preview-${f.id}`, `url(${JSON.stringify(f.hostedUrl)})`);
			face
				.load()
				.then((ready) => document.fonts.add(ready))
				.catch(() => {});
		}
	});

	let fontOpen = $state(false);
	let editingFont = $state<Font | null>(null);
	let fontFile = $state<File | null>(null);
	let fontFamily = $state('');
	let fontWeight = $state('400');
	let fontItalic = $state(false);
	let fontDisplay = $state<Display>('swap');
	let fontBusy = $state(false);

	/** Guesses the family, weight and style from a file name like Inter-SemiBoldItalic.woff2. */
	function guessFrom(name: string) {
		const base = name.replace(/\.[^.]+$/, '');
		const [family, style = ''] = base.split(/[-_](?=[^-_]*$)/);
		const s = style.toLowerCase();
		const weight =
			Object.entries({
				100: /thin|hairline/,
				200: /extra ?light|ultra ?light/,
				300: /light/,
				500: /medium/,
				600: /semi ?bold|demi ?bold/,
				700: /bold/,
				800: /extra ?bold|ultra ?bold/,
				900: /black|heavy/
			}).find(([, re]) => re.test(s.replace(/italic|oblique/, '')))?.[0] ?? '400';
		const named = /thin|light|medium|bold|black|heavy|regular|italic|oblique/.test(s);
		return {
			family: (named ? family : base).replace(/([a-z])([A-Z])/g, '$1 $2').trim(),
			weight: s.includes('extrabold') || s.includes('extra bold') ? '800' : weight,
			italic: /italic|oblique/.test(s)
		};
	}

	function startFont(font: Font | null = null) {
		editingFont = font;
		fontFile = null;
		fontFamily = font?.fontFamily ?? '';
		fontWeight = String(font?.weight ?? 400);
		fontItalic = font?.italic ?? false;
		fontDisplay = (font?.fontDisplay as Display) ?? 'swap';
		fontOpen = true;
	}

	function pickFile(e: Event & { currentTarget: HTMLInputElement }) {
		fontFile = e.currentTarget.files?.[0] ?? null;
		if (fontFile && !editingFont && !fontFamily) {
			const guess = guessFrom(fontFile.name);
			fontFamily = guess.family;
			fontWeight = guess.weight;
			fontItalic = guess.italic;
		}
	}

	async function upload(fields: Record<string, string>, file: File) {
		const form = new FormData();
		form.set('siteId', siteId);
		for (const [key, value] of Object.entries(fields)) form.set(key, value);
		form.set('file', file);
		const response = await fetch('/api/fonts', { method: 'POST', body: form });
		const body = (await response.json().catch(() => ({}))) as { message?: string };
		if (!response.ok) throw new Error(body.message ?? `Upload failed (${response.status}).`);
	}

	async function saveFont(e: SubmitEvent) {
		e.preventDefault();
		fontBusy = true;
		try {
			if (editingFont) {
				await updateFont({
					siteId,
					fontId: editingFont.id,
					fontFamily,
					weight: Number(fontWeight) as 400,
					italic: fontItalic,
					fontDisplay
				});
				if (fontFile) await upload({ fontId: editingFont.id }, fontFile);
				toast.success('Font saved.');
			} else {
				if (!fontFile) return;
				await upload(
					{
						fontFamily,
						weight: fontWeight,
						italic: String(fontItalic),
						fontDisplay
					},
					fontFile
				);
				toast.success(`${fontFamily} added. Use it in the Designer's typography settings.`);
			}
			fontOpen = false;
			void fonts.refresh();
		} catch (err) {
			toast.error(errorMessage(err));
		} finally {
			fontBusy = false;
		}
	}

	function removeFont(font: Font) {
		const name = `${font.fontFamily} ${styleName(font)}`;
		if (!confirm(`Delete ${name}? Text set in it falls back to another font.`)) return;
		deleteFont({ siteId, fontId: font.id, name })
			.then(() => toast.success('Font deleted.'))
			.catch((err) => toast.error(errorMessage(err)));
	}

	// ------------------------------------------------------------------ Google tags
	type Tag = NonNullable<typeof tags.current>['tags'][number];
	let tagOpen = $state(false);
	let editingTag = $state<Tag | null>(null);
	let tagId = $state('');
	let tagName = $state('');
	let tagBusy = $state(false);

	function startTag(tag: Tag | null = null) {
		editingTag = tag;
		tagId = tag?.tagId ?? '';
		tagName = tag?.displayName ?? '';
		tagOpen = true;
	}

	async function saveTag(e: SubmitEvent) {
		e.preventDefault();
		tagBusy = true;
		try {
			await saveGoogleTag({ siteId, tagId, displayName: tagName });
			toast.success(
				editingTag ? 'Tag renamed.' : 'Tag added. It goes live when the site is published.'
			);
			tagOpen = false;
		} catch (err) {
			toast.error(errorMessage(err));
		} finally {
			tagBusy = false;
		}
	}

	function removeTag(tag: Tag) {
		if (!confirm(`Remove ${tag.tagId} (${tag.displayName})?`)) return;
		deleteGoogleTag({ siteId, tagId: tag.tagId })
			.then(() => toast.success('Tag removed. Publish the site to take it off the pages.'))
			.catch((err) => toast.error(errorMessage(err)));
	}

	// ------------------------------------------------------------------ Webflow webhooks
	type Hook = NonNullable<typeof hooks.current>['hooks'][number];
	const TRIGGERS: Record<string, string> = {
		form_submission: 'Form submitted',
		site_publish: 'Site published',
		page_created: 'Page created',
		page_metadata_updated: 'Page settings changed',
		page_deleted: 'Page deleted',
		collection_item_created: 'CMS item created',
		collection_item_changed: 'CMS item changed',
		collection_item_deleted: 'CMS item deleted',
		collection_item_published: 'CMS item published',
		collection_item_unpublished: 'CMS item unpublished',
		comment_created: 'Webflow comment added',
		ecomm_new_order: 'New order',
		ecomm_order_changed: 'Order changed',
		ecomm_inventory_changed: 'Inventory changed',
		branch_created: 'Branch created',
		branch_merged: 'Branch merged',
		branch_deleted: 'Branch deleted'
	};
	const triggerLabel = (t: string) => TRIGGERS[t] ?? t;
	let hookOpen = $state(false);
	let hookTrigger = $state('form_submission');
	let hookUrl = $state('');
	let hookBusy = $state(false);

	async function addHook(e: SubmitEvent) {
		e.preventDefault();
		hookBusy = true;
		try {
			await addWebflowWebhook({
				siteId,
				triggerType: hookTrigger as 'form_submission',
				url: hookUrl
			});
			toast.success('Webhook added.');
			hookOpen = false;
			hookUrl = '';
		} catch (err) {
			toast.error(errorMessage(err));
		} finally {
			hookBusy = false;
		}
	}

	function removeHook(hook: Hook) {
		const warning = hook.ours
			? `This webhook keeps the CMS here up to date (${triggerLabel(hook.triggerType)}). Without it, those changes arrive only with the next sync. Delete it anyway?`
			: `Delete the ${triggerLabel(hook.triggerType)} webhook to ${hook.url}?`;
		if (!confirm(warning)) return;
		deleteWebflowWebhook({ siteId, webhookId: hook.id })
			.then(() => toast.success('Webhook deleted.'))
			.catch((err) => toast.error(errorMessage(err)));
	}
</script>

{#snippet problem(text: string)}
	<p class="rounded-md border border-dashed p-4 text-sm text-muted-foreground">{text}</p>
{/snippet}

<PageHeader title="Site settings" />

<div class="flex max-w-4xl flex-col gap-6 p-4 md:p-6">
	<Tabs.Root value={tab} onValueChange={showTab}>
		<Tabs.List class="max-w-full overflow-x-auto">
			<Tabs.Trigger value="general">General</Tabs.Trigger>
			<Tabs.Trigger value="fonts">Fonts</Tabs.Trigger>
			<Tabs.Trigger value="google-tags">Google tags</Tabs.Trigger>
			<Tabs.Trigger value="webhooks">Webhooks</Tabs.Trigger>
		</Tabs.List>

		<!-- ------------------------------------------------------------ general -->
		<Tabs.Content value="general" class="flex flex-col gap-4 pt-2">
			{#if details.error}
				<p class="text-sm text-destructive">{errorMessage(details.error)}</p>
			{:else if !details.current}
				<Skeleton class="h-48 w-full rounded-xl" />
			{:else if details.current.problem}
				{@render problem(details.current.problem)}
			{:else}
				{@const d = details.current}
				<Card.Root>
					<Card.Header>
						<Card.Title>{d.name}</Card.Title>
						<Card.Description>
							{d.canRename
								? "The site's plan, domains and languages are changed in Webflow."
								: "The site's name, plan, domains and languages are changed in Webflow."}
						</Card.Description>
						{#if d.shortName || d.canRename}
							<Card.Action class="flex flex-wrap justify-end gap-2">
								{#if d.canRename}
									<Button size="sm" variant="outline" onclick={() => startRename(d.name ?? '')}>
										<Icon name="PencilIcon" />Rename
									</Button>
								{/if}
								{#if d.shortName}
									<Button
										size="sm"
										variant="outline"
										href="https://webflow.com/dashboard/sites/{d.shortName}/general"
										target="_blank"
										rel="noopener noreferrer"
									>
										<Icon name="ExternalLinkIcon" />Webflow settings
									</Button>
								{/if}
							</Card.Action>
						{/if}
					</Card.Header>
					<Card.Content>
						<dl class="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[auto_1fr]">
							<dt class="text-muted-foreground">Webflow site ID</dt>
							<dd class="flex items-center gap-1">
								<code class="font-mono text-xs break-all">{d.webflowSiteId}</code>
								<Button
									size="icon-xs"
									variant="ghost"
									aria-label="Copy the site ID"
									onclick={() => copy(d.webflowSiteId!)}
								>
									<Icon name="CopyIcon" />
								</Button>
							</dd>
							{#if d.stagingUrl}
								<dt class="text-muted-foreground">Staging address</dt>
								<dd>
									<a
										class="underline underline-offset-2"
										href={d.stagingUrl}
										target="_blank"
										rel="noopener noreferrer"
									>
										{d.stagingUrl.replace('https://', '')}
									</a>
								</dd>
							{/if}
							{#if d.plan}
								<dt class="text-muted-foreground">Hosting plan</dt>
								<dd>{d.plan}</dd>
							{/if}
							<dt class="text-muted-foreground">Data region</dt>
							<dd>{d.region?.toUpperCase()}</dd>
							{#if d.timeZone}
								<dt class="text-muted-foreground">Time zone</dt>
								<dd>{d.timeZone}</dd>
							{/if}
							<dt class="text-muted-foreground">Last published</dt>
							<dd title={formatDateTime(d.lastPublished)}>
								{d.lastPublished ? timeAgo(d.lastPublished) : 'Never'}
							</dd>
							{#if d.lastUpdated}
								<dt class="text-muted-foreground">Last changed in Webflow</dt>
								<dd title={formatDateTime(d.lastUpdated)}>{timeAgo(d.lastUpdated)}</dd>
							{/if}
							{#if d.locales?.length}
								<dt class="text-muted-foreground">Languages</dt>
								<dd class="flex flex-wrap gap-1">
									{#each d.locales as locale, i (i)}
										<Badge variant={locale.primary ? 'secondary' : 'outline'}>
											{locale.name}{locale.tag ? ` (${locale.tag})` : ''}
										</Badge>
									{/each}
								</dd>
							{/if}
						</dl>
					</Card.Content>
				</Card.Root>
				<Card.Root>
					<Card.Header>
						<Card.Title>Custom domains</Card.Title>
						<Card.Description>
							Where the site is published, besides its staging address.
						</Card.Description>
					</Card.Header>
					<Card.Content>
						{#if d.domains?.length}
							<ul class="flex flex-col divide-y text-sm">
								{#each d.domains as domain (domain.id)}
									<li
										class="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
									>
										<a
											class="flex items-center gap-2 font-medium underline-offset-2 hover:underline"
											href="https://{domain.url}"
											target="_blank"
											rel="noopener noreferrer"
										>
											<Icon name="GlobeIcon" class="size-4 text-muted-foreground" />{domain.url}
										</a>
										<span
											class="text-xs text-muted-foreground"
											title={formatDateTime(domain.lastPublished)}
										>
											{domain.lastPublished
												? `Published ${timeAgo(domain.lastPublished)}`
												: 'Not published yet'}
										</span>
									</li>
								{/each}
							</ul>
						{:else}
							<p class="text-sm text-muted-foreground">
								No custom domains. Add them in Webflow's site settings under Publishing.
							</p>
						{/if}
					</Card.Content>
				</Card.Root>
			{/if}
		</Tabs.Content>

		<!-- ------------------------------------------------------------ fonts -->
		<Tabs.Content value="fonts" class="flex flex-col gap-4 pt-2">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<p class="text-sm text-muted-foreground">
					Fonts uploaded here appear in the Designer's font list for this site.
				</p>
				<Button
					size="sm"
					onclick={() => startFont()}
					disabled={!fonts.current || !!fonts.current.problem}
				>
					<Icon name="UploadIcon" />Upload font
				</Button>
			</div>
			{#if fonts.error}
				<p class="text-sm text-destructive">{errorMessage(fonts.error)}</p>
			{:else if !fonts.current}
				<Skeleton class="h-40 w-full rounded-xl" />
			{:else if fonts.current.problem}
				{@render problem(fonts.current.problem)}
			{:else if !families.length}
				<Empty.Root class="border">
					<Empty.Header>
						<Empty.Media variant="icon"><Icon name="TypeIcon" /></Empty.Media>
						<Empty.Title>No custom fonts</Empty.Title>
						<Empty.Description>
							Upload WOFF2, WOFF, TTF or OTF files, one per weight and style.
						</Empty.Description>
					</Empty.Header>
					<Empty.Content>
						<Button size="sm" onclick={() => startFont()}>
							<Icon name="UploadIcon" />Upload font
						</Button>
					</Empty.Content>
				</Empty.Root>
			{:else}
				{#each families as [family, styles] (family)}
					<Card.Root>
						<Card.Header>
							<Card.Title>{family}</Card.Title>
							<Card.Description>
								{styles.length}
								{styles.length === 1 ? 'style' : 'styles'}
							</Card.Description>
						</Card.Header>
						<Card.Content class="flex flex-col divide-y">
							{#each styles as font (font.id)}
								<div class="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 first:pt-0 last:pb-0">
									<div class="flex min-w-0 flex-1 flex-col">
										<span
											class="truncate text-lg"
											style:font-family="hf-preview-{font.id}, system-ui"
											style:font-weight={font.weight}
											style:font-style={font.italic ? 'italic' : 'normal'}
										>
											The quick brown fox jumps over the lazy dog
										</span>
										<span class="text-xs text-muted-foreground">
											{styleName(font)} · {font.format} · {font.fileName} · display {font.fontDisplay}
										</span>
									</div>
									<div class="flex gap-1">
										<Button size="sm" variant="ghost" onclick={() => startFont(font)}>
											<Icon name="PencilIcon" />Edit
										</Button>
										<Button
											size="icon-sm"
											variant="ghost"
											class="text-destructive"
											aria-label="Delete {family} {styleName(font)}"
											onclick={() => removeFont(font)}
										>
											<Icon name="Trash2Icon" />
										</Button>
									</div>
								</div>
							{/each}
						</Card.Content>
					</Card.Root>
				{/each}
			{/if}
		</Tabs.Content>

		<!-- ------------------------------------------------------------ Google tags -->
		<Tabs.Content value="google-tags" class="flex flex-col gap-4 pt-2">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<p class="text-sm text-muted-foreground">
					Google Analytics, Google Ads and Floodlight tags Webflow adds to every page when the site
					is published.
				</p>
				<Button
					size="sm"
					onclick={() => startTag()}
					disabled={!tags.current ||
						!!tags.current.problem ||
						!tags.current.canEdit ||
						tags.current.tags.length >= tags.current.max}
				>
					<Icon name="PlusIcon" />Add tag
				</Button>
			</div>
			{#if tags.error}
				<p class="text-sm text-destructive">{errorMessage(tags.error)}</p>
			{:else if !tags.current}
				<Skeleton class="h-32 w-full rounded-xl" />
			{:else if tags.current.problem}
				{@render problem(tags.current.problem)}
			{:else if !tags.current.tags.length}
				<Empty.Root class="border">
					<Empty.Header>
						<Empty.Title>No Google tags</Empty.Title>
						<Empty.Description>
							Add a tag ID from Google Analytics (G-…), Google tag (GT-…), Google Ads (AW-…) or
							Floodlight (DC-…).
						</Empty.Description>
					</Empty.Header>
					{#if tags.current.canEdit}
						<Empty.Content>
							<Button size="sm" onclick={() => startTag()}><Icon name="PlusIcon" />Add tag</Button>
						</Empty.Content>
					{/if}
				</Empty.Root>
			{:else}
				<Card.Root class="py-0">
					<Table.Root>
						<Table.Header>
							<Table.Row>
								<Table.Head>Tag ID</Table.Head>
								<Table.Head>Name</Table.Head>
								<Table.Head class="w-0"><span class="sr-only">Actions</span></Table.Head>
							</Table.Row>
						</Table.Header>
						<Table.Body>
							{#each tags.current.tags as tag (tag.tagId)}
								<Table.Row>
									<Table.Cell class="font-mono text-xs">{tag.tagId}</Table.Cell>
									<Table.Cell>{tag.displayName}</Table.Cell>
									<Table.Cell>
										<div class="flex justify-end gap-1">
											{#if tags.current.canEdit}
												<Button
													size="icon-sm"
													variant="ghost"
													aria-label="Rename {tag.tagId}"
													onclick={() => startTag(tag)}
												>
													<Icon name="PencilIcon" />
												</Button>
											{/if}
											<Button
												size="icon-sm"
												variant="ghost"
												class="text-destructive"
												aria-label="Remove {tag.tagId}"
												onclick={() => removeTag(tag)}
											>
												<Icon name="Trash2Icon" />
											</Button>
										</div>
									</Table.Cell>
								</Table.Row>
							{/each}
						</Table.Body>
					</Table.Root>
				</Card.Root>
				<p class="text-xs text-muted-foreground">
					{tags.current.tags.length} of {tags.current.max} tags. Changes go live when the site is published.
					{#if !tags.current.canEdit}
						Adding tags needs the custom code right, since a tag adds Google's script to every page.
					{/if}
				</p>
			{/if}
		</Tabs.Content>

		<!-- ------------------------------------------------------------ webhooks -->
		<Tabs.Content value="webhooks" class="flex flex-col gap-4 pt-2">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<p class="text-sm text-muted-foreground">
					Webhooks Webflow sends when things change on the site. For review activity, use
					<a class="underline underline-offset-2" href="/s/{siteId}/integrations">Integrations</a>.
				</p>
				<Button
					size="sm"
					onclick={() => (hookOpen = true)}
					disabled={!hooks.current || !!hooks.current.problem}
				>
					<Icon name="PlusIcon" />Add webhook
				</Button>
			</div>
			{#if hooks.error}
				<p class="text-sm text-destructive">{errorMessage(hooks.error)}</p>
			{:else if !hooks.current}
				<Skeleton class="h-32 w-full rounded-xl" />
			{:else if hooks.current.problem}
				{@render problem(hooks.current.problem)}
			{:else if !hooks.current.hooks.length}
				<Empty.Root class="border">
					<Empty.Header>
						<Empty.Media variant="icon"><Icon name="WebhookIcon" /></Empty.Media>
						<Empty.Title>No webhooks</Empty.Title>
						<Empty.Description>
							Webflow lists only webhooks created through its API here; ones added in Webflow's site
							settings don't appear.
						</Empty.Description>
					</Empty.Header>
				</Empty.Root>
			{:else}
				<Card.Root class="py-0">
					<Table.Root>
						<Table.Header>
							<Table.Row>
								<Table.Head>Event</Table.Head>
								<Table.Head>Address</Table.Head>
								<Table.Head>Last sent</Table.Head>
								<Table.Head class="w-0"><span class="sr-only">Actions</span></Table.Head>
							</Table.Row>
						</Table.Header>
						<Table.Body>
							{#each hooks.current.hooks as hook (hook.id)}
								<Table.Row>
									<Table.Cell>
										<div class="flex flex-wrap items-center gap-2">
											{triggerLabel(hook.triggerType)}
											{#if hook.ours}<Badge variant="secondary">Live updates</Badge>{/if}
										</div>
									</Table.Cell>
									<Table.Cell class="max-w-64 truncate font-mono text-xs" title={hook.url}>
										{hook.url}
									</Table.Cell>
									<Table.Cell
										class="text-xs text-muted-foreground"
										title={formatDateTime(hook.lastTriggered)}
									>
										{hook.lastTriggered ? timeAgo(hook.lastTriggered) : 'Not yet'}
									</Table.Cell>
									<Table.Cell>
										<Button
											size="icon-sm"
											variant="ghost"
											class="text-destructive"
											aria-label="Delete the {triggerLabel(hook.triggerType)} webhook"
											onclick={() => removeHook(hook)}
										>
											<Icon name="Trash2Icon" />
										</Button>
									</Table.Cell>
								</Table.Row>
							{/each}
						</Table.Body>
					</Table.Root>
				</Card.Root>
			{/if}
		</Tabs.Content>
	</Tabs.Root>
</div>

<Dialog.Root bind:open={fontOpen}>
	<Dialog.Content class="sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>
				{editingFont ? `Edit ${editingFont.fontFamily} ${styleName(editingFont)}` : 'Upload font'}
			</Dialog.Title>
			<Dialog.Description>
				{editingFont
					? 'Change how the Designer lists it, or replace its file.'
					: 'One file per weight and style. Make sure the font’s licence allows web use.'}
			</Dialog.Description>
		</Dialog.Header>
		<form onsubmit={saveFont}>
			<Field.Group>
				<Field.Field>
					<Field.Label for="font-file">
						{editingFont ? 'New file (optional)' : 'Font file'}
					</Field.Label>
					<Input
						id="font-file"
						type="file"
						accept=".woff2,.woff,.ttf,.otf,font/woff2,font/woff,font/ttf,font/otf"
						onchange={pickFile}
						required={!editingFont}
					/>
					<Field.Description>WOFF2, WOFF, TTF or OTF, up to 10 MB.</Field.Description>
				</Field.Field>
				<Field.Field>
					<Field.Label for="font-family">Family</Field.Label>
					<Input
						id="font-family"
						bind:value={fontFamily}
						maxlength={100}
						required
						placeholder="e.g. Inter"
					/>
				</Field.Field>
				<div class="grid gap-4 sm:grid-cols-2">
					<Field.Field>
						<Field.Label for="font-weight">Weight</Field.Label>
						<NativeSelect.Root id="font-weight" bind:value={fontWeight}>
							{#each Object.entries(WEIGHTS) as [value, label] (value)}
								<NativeSelect.Option {value}>{value} {label}</NativeSelect.Option>
							{/each}
						</NativeSelect.Root>
					</Field.Field>
					<Field.Field>
						<Field.Label for="font-display">Loading</Field.Label>
						<NativeSelect.Root id="font-display" bind:value={fontDisplay}>
							{#each Object.entries(DISPLAYS) as [value, label] (value)}
								<NativeSelect.Option {value}>{label}</NativeSelect.Option>
							{/each}
						</NativeSelect.Root>
					</Field.Field>
				</div>
				<Field.Field orientation="horizontal">
					<Checkbox
						id="font-italic"
						checked={fontItalic}
						onCheckedChange={(on: boolean) => (fontItalic = on)}
					/>
					<Field.Label for="font-italic" class="font-normal">Italic</Field.Label>
				</Field.Field>
				<Dialog.Footer>
					<Button
						type="submit"
						disabled={fontBusy || !fontFamily.trim() || (!editingFont && !fontFile)}
					>
						{#if fontBusy}<Spinner />{/if}
						{editingFont ? 'Save' : 'Upload'}
					</Button>
				</Dialog.Footer>
			</Field.Group>
		</form>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={renaming}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Rename site</Dialog.Title>
			<Dialog.Description>
				The new name shows in Webflow's dashboard and here. The site's addresses don't change.
			</Dialog.Description>
		</Dialog.Header>
		<form onsubmit={saveName}>
			<Field.Group>
				<Field.Field data-invalid={renameError ? true : undefined}>
					<Field.Label for="site-name">Name</Field.Label>
					<Input
						id="site-name"
						bind:value={newName}
						maxlength={255}
						required
						aria-invalid={renameError ? true : undefined}
					/>
					{#if renameError}<Field.Error>{renameError}</Field.Error>{/if}
				</Field.Field>
				<Dialog.Footer>
					<Button type="submit" disabled={renameBusy || !newName.trim()}>
						{#if renameBusy}<Spinner />{/if}
						Rename
					</Button>
				</Dialog.Footer>
			</Field.Group>
		</form>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={tagOpen}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>{editingTag ? `Rename ${editingTag.tagId}` : 'Add Google tag'}</Dialog.Title>
			<Dialog.Description>
				Find the ID in Google Analytics under Admin → Data streams, or in Google Ads under Tools →
				Google tag.
			</Dialog.Description>
		</Dialog.Header>
		<form onsubmit={saveTag}>
			<Field.Group>
				<Field.Field>
					<Field.Label for="tag-id">Tag ID</Field.Label>
					<Input
						id="tag-id"
						bind:value={tagId}
						placeholder="G-ABC123XYZ"
						class="font-mono uppercase"
						readonly={!!editingTag}
						required
					/>
				</Field.Field>
				<Field.Field>
					<Field.Label for="tag-name">Name</Field.Label>
					<Input
						id="tag-name"
						bind:value={tagName}
						maxlength={100}
						placeholder="e.g. Marketing analytics"
						required
					/>
				</Field.Field>
				<Dialog.Footer>
					<Button type="submit" disabled={tagBusy || !tagId.trim() || !tagName.trim()}>
						{#if tagBusy}<Spinner />{/if}
						{editingTag ? 'Save' : 'Add tag'}
					</Button>
				</Dialog.Footer>
			</Field.Group>
		</form>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={hookOpen}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Add Webflow webhook</Dialog.Title>
			<Dialog.Description>
				Webflow sends a POST to this address each time the event happens. Webflow lets only app
				tokens create webhooks; with a site token, add them in Webflow's site settings.
			</Dialog.Description>
		</Dialog.Header>
		<form onsubmit={addHook}>
			<Field.Group>
				<Field.Field>
					<Field.Label for="webhook-trigger">Event</Field.Label>
					<NativeSelect.Root id="webhook-trigger" bind:value={hookTrigger}>
						{#each hooks.current?.triggers ?? [] as trigger (trigger)}
							<NativeSelect.Option value={trigger}>{triggerLabel(trigger)}</NativeSelect.Option>
						{/each}
					</NativeSelect.Root>
				</Field.Field>
				<Field.Field>
					<Field.Label for="webhook-url">Address</Field.Label>
					<Input
						id="webhook-url"
						type="url"
						bind:value={hookUrl}
						placeholder="https://example.com/webflow"
						required
					/>
				</Field.Field>
				<Dialog.Footer>
					<Button type="submit" disabled={hookBusy || !hookUrl.trim()}>
						{#if hookBusy}<Spinner />{/if}
						Add webhook
					</Button>
				</Dialog.Footer>
			</Field.Group>
		</form>
	</Dialog.Content>
</Dialog.Root>
