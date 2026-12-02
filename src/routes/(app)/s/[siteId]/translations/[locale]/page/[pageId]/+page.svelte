<script lang="ts">
	import { untrack } from 'svelte';
	import { beforeNavigate, goto } from '$app/navigation';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import StringField from '#lib/components/translations/string-field.svelte';
	import { StringsEditor } from '#lib/translations/strings-editor.svelte.js';
	import { stringLabel } from '#lib/static-content.js';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { getMySites } from '#lib/remote/app.remote.js';
	import { pageTranslation, savePageTranslation } from '#lib/remote/static-translations.remote.js';

	const siteId = $derived(page.params.siteId!);
	const pageId = $derived(page.params.pageId!);
	const locale = $derived(page.params.locale!);

	const result = $derived(pageTranslation({ siteId, pageId, locale }));
	const data = $derived(result.current);
	const canEdit = $derived(!!data?.rights.edit);
	const mySites = getMySites();
	const canPublish = $derived(!!mySites.current?.find((x) => x.id === siteId)?.can.publishSite);

	type SettingKey = 'title' | 'slug' | 'seoTitle' | 'seoDescription' | 'ogTitle' | 'ogDescription';
	/** Page settings a translation has; social ones only when the original sets its own. */
	const settings = $derived.by(() => {
		if (!data) return [];
		const o = data.settings.original;
		const list: { key: SettingKey; label: string; hint?: string }[] = [
			{ key: 'title', label: 'Page title', hint: "The name in Webflow's page list." }
		];
		if (!data.page.slugLocked) {
			list.push({
				key: 'slug',
				label: 'Address',
				hint: "The last part of the page's address in this language. Changing it needs Webflow's Advanced or Enterprise localization."
			});
		}
		list.push(
			{ key: 'seoTitle', label: 'Search title' },
			{ key: 'seoDescription', label: 'Search description' }
		);
		if (!o.ogTitleCopied) list.push({ key: 'ogTitle', label: 'Social title' });
		if (!o.ogDescriptionCopied) list.push({ key: 'ogDescription', label: 'Social description' });
		return list;
	});
	const settingValues = (s: Record<SettingKey, unknown>) =>
		Object.fromEntries(
			(['title', 'slug', 'seoTitle', 'seoDescription', 'ogTitle', 'ogDescription'] as const).map(
				(k) => [k, typeof s[k] === 'string' ? s[k] : '']
			)
		);

	// One pair of editors per page and language; later data from Webflow flows into them.
	let meta = $state<StringsEditor | null>(null);
	let texts = $state<StringsEditor | null>(null);
	let editorFor = '';
	$effect(() => {
		const current = data;
		const key = `${pageId}/${locale}`;
		untrack(() => {
			if (!current) return;
			const metaValues = settingValues(current.settings.translation);
			const textValues = Object.fromEntries(current.strings.map((s) => [s.key, s.value]));
			if (editorFor !== key || !meta || !texts) {
				meta = new StringsEditor(metaValues);
				texts = new StringsEditor(textValues);
				editorFor = key;
			} else {
				meta.receive(metaValues);
				texts.receive(textValues);
			}
		});
	});
	const dirty = $derived(!!meta?.dirty || !!texts?.dirty);
	const untranslated = $derived(
		data
			? data.strings.filter((s) => s.original.trim() && texts?.draft[s.key] === s.original).length
			: 0
	);

	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.pages(siteId), topics.roles(siteId)],
		() => result.refresh()
	);

	let saving = $state(false);
	async function save() {
		if (!data || !meta || !texts || saving || !dirty) return;
		if (meta.hasConflicts || texts.hasConflicts) {
			toast.error('Choose which version to keep for the highlighted texts first.');
			return;
		}
		const m = meta.changes();
		const t = texts.changes();
		const changed: Record<string, string | boolean> = { ...m.values };
		if ('title' in changed && !String(changed.title).trim()) {
			toast.error('Give the page a title.');
			return;
		}
		// A custom social text stops following the search text.
		if ('ogTitle' in changed) changed.ogTitleCopied = false;
		if ('ogDescription' in changed) changed.ogDescriptionCopied = false;
		saving = true;
		try {
			const res = await savePageTranslation({
				siteId,
				pageId,
				locale,
				settings: Object.keys(changed).length ? changed : undefined,
				settingsBase: m.base,
				strings: t.values,
				stringsBase: t.base,
				force: [...m.force, ...t.force]
			});
			if (res.ok) {
				meta.saved(m.values);
				texts.saved(t.values);
				toast.success(
					`Saved. ${data.language.displayName} visitors see it after the next site publish.`
				);
			} else {
				meta.conflict(res.settings.map((c) => ({ key: c.field, theirs: String(c.theirs) })));
				texts.conflict(res.strings);
				toast.warning('Someone else changed some of these texts. Choose which version to keep.');
			}
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			saving = false;
		}
	}

	beforeNavigate((nav) => {
		if (
			dirty &&
			!saving &&
			nav.type !== 'leave' &&
			!confirm('Leave without saving your changes?')
		) {
			nav.cancel();
		}
	});
	function onKeydown(event: KeyboardEvent) {
		if ((event.metaKey || event.ctrlKey) && event.key === 's') {
			event.preventDefault();
			if (canEdit && dirty) void save();
		}
	}
	function switchLanguage(tag: string) {
		if (tag && tag !== locale) void goto(`/s/${siteId}/translations/${tag}/page/${pageId}`);
	}
	const liveUrl = $derived(
		data?.domain
			? `https://${data.domain.replace(/^https?:\/\//, '')}/${data.language.subdirectory}${
					data.page.path === '/' ? '' : data.page.path
				}`
			: null
	);
</script>

<svelte:window
	onkeydown={onKeydown}
	onbeforeunload={(e: BeforeUnloadEvent) => {
		if (dirty) e.preventDefault();
	}}
/>

<PageHeader
	title={data?.page.title ?? (result.error ? 'Page' : '…')}
	crumbs={[
		{ label: 'Translations', href: `/s/${siteId}/translations?lang=${locale}` },
		{
			label: data ? `Pages · ${data.language.displayName}` : 'Pages',
			href: `/s/${siteId}/translations?lang=${locale}#pages`
		}
	]}
>
	{#snippet actions()}
		{#if data}
			{#if canEdit}
				<Button size="sm" disabled={!dirty || saving} onclick={save} title="Save (Ctrl+S)">
					{#if saving}<Spinner />{:else}<Icon name="SaveIcon" />{/if}Save
				</Button>
			{:else}
				<Badge variant="outline" class="gap-1">
					<Icon name="LockIcon" class="size-3" />Read-only
				</Badge>
			{/if}
		{/if}
	{/snippet}
</PageHeader>

<div class="p-4 md:p-6">
	{#if result.error}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="TriangleAlertIcon" /></Empty.Media>
				<Empty.Title>Page unavailable</Empty.Title>
				<Empty.Description>{errorMessage(result.error)}</Empty.Description>
			</Empty.Header>
			<Empty.Content>
				<Button variant="outline" href="/s/{siteId}/translations">
					<Icon name="ArrowLeftIcon" />Back to Translations
				</Button>
			</Empty.Content>
		</Empty.Root>
	{:else}
		<div class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
			<div class="flex min-w-0 flex-col gap-6">
				<Card.Root>
					<Card.Header>
						<Card.Title>Page settings</Card.Title>
						<Card.Description>
							{#if data}The page's name, address and search details in {data.language
									.displayName}.{:else}<Skeleton class="h-4 w-64" />{/if}
						</Card.Description>
					</Card.Header>
					<Card.Content>
						{#if data && meta}
							<div class="flex flex-col gap-4">
								{#each settings as s, i (s.key)}
									{#if i > 0}<Separator />{/if}
									<StringField
										editor={meta}
										key={s.key}
										id="setting-{s.key}"
										label={s.label}
										detail={s.hint}
										original={String(data.settings.original[s.key] ?? '')}
										html={false}
										{canEdit}
										sourceLabel={data.primaryLanguage}
										lang={locale}
									/>
								{/each}
							</div>
						{:else}
							<div class="flex flex-col gap-4">
								{#each { length: 3 } as _, i (i)}
									<div class="grid gap-2">
										<Skeleton class="h-4 w-24" /><Skeleton class="h-14 w-full" /><Skeleton
											class="h-9 w-full"
										/>
									</div>
								{/each}
							</div>
						{/if}
					</Card.Content>
				</Card.Root>

				<Card.Root>
					<Card.Header>
						<Card.Title>Text on this page</Card.Title>
						<Card.Description>
							Headings, paragraphs, buttons, form fields and the text in components placed on this
							page. Text inside a component that is the same on every page is translated with the
							component.
						</Card.Description>
						{#if data && untranslated}
							<Card.Action>
								<Badge variant="outline" class="font-normal">{untranslated} not translated</Badge>
							</Card.Action>
						{/if}
					</Card.Header>
					<Card.Content>
						{#if data && texts}
							{#if !data.strings.length}
								<p class="text-sm text-muted-foreground">
									This page has no text of its own to translate.
								</p>
							{:else}
								<div class="flex flex-col gap-4">
									{#each data.strings as s, i (s.key)}
										{#if i > 0}<Separator />{/if}
										<StringField
											editor={texts}
											key={s.key}
											id="text-{i}"
											label={stringLabel(s)}
											detail={s.component ??
												(['placeholder', 'choice', 'button', 'waiting', 'search'].includes(s.kind)
													? 'Form'
													: null)}
											original={s.original}
											html={s.html}
											{canEdit}
											sourceLabel={data.primaryLanguage}
											lang={locale}
										/>
									{/each}
								</div>
							{/if}
						{:else}
							<div class="flex flex-col gap-4">
								{#each { length: 4 } as _, i (i)}
									<div class="grid gap-2">
										<Skeleton class="h-4 w-24" /><Skeleton class="h-12 w-full" /><Skeleton
											class="h-9 w-full"
										/>
									</div>
								{/each}
							</div>
						{/if}
					</Card.Content>
				</Card.Root>
			</div>

			<div class="flex flex-col gap-4 lg:sticky lg:top-4">
				<Card.Root>
					<Card.Header><Card.Title>Translation</Card.Title></Card.Header>
					<Card.Content class="flex flex-col gap-4 text-sm">
						{#if data && data.languages.length > 1}
							<div class="grid gap-1.5">
								<label for="translation-language" class="text-muted-foreground">Language</label>
								<NativeSelect.Root
									id="translation-language"
									value={locale}
									onchange={(e: Event) =>
										switchLanguage((e.currentTarget as HTMLSelectElement).value)}
								>
									{#each data.languages as l (l.tag)}
										<NativeSelect.Option value={l.tag}>{l.displayName}</NativeSelect.Option>
									{/each}
								</NativeSelect.Root>
							</div>
						{/if}
						{#if data?.rights.why}
							<p class="flex items-start gap-1.5 text-muted-foreground">
								<Icon name="LockIcon" class="mt-0.5 size-3.5 shrink-0" />{data.rights.why}
							</p>
						{/if}
						{#if liveUrl}
							<div class="grid gap-1">
								<span class="text-muted-foreground">Address in {data?.language.displayName}</span>
								<a
									href={liveUrl}
									target="_blank"
									rel="noopener noreferrer"
									class="truncate font-mono text-xs underline-offset-4 hover:underline"
								>
									{liveUrl.replace(/^https:\/\//, '')}
								</a>
							</div>
						{/if}
						<p class="text-muted-foreground">
							Saved translations go live when the site is next published.
						</p>
						<div class="flex flex-wrap gap-2">
							{#if canPublish}
								<Button size="sm" variant="outline" href="/s/{siteId}/publish">
									<Icon name="SendIcon" />Publish
								</Button>
							{/if}
							<Button size="sm" variant="ghost" href="/s/{siteId}/pages/{pageId}">
								<Icon name="FileTextIcon" />Pages & SEO
							</Button>
						</div>
					</Card.Content>
				</Card.Root>
				{#if dirty}
					<Button
						variant="ghost"
						size="sm"
						class="self-start"
						onclick={() => (meta?.discard(), texts?.discard())}
					>
						<Icon name="Undo2Icon" />Discard my changes
					</Button>
				{/if}
			</div>
		</div>
	{/if}
</div>
