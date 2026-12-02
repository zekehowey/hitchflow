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
	import FieldValue from '#lib/components/cms/field-value.svelte';
	import ItemForm from '#lib/components/cms/item-form.svelte';
	import ItemHistory from '#lib/components/cms/item-history.svelte';
	import SaveButtons from '#lib/components/cms/save-buttons.svelte';
	import StatusBadge from '#lib/components/cms/status-badge.svelte';
	import TranslationBadge from '#lib/components/cms/translation-badge.svelte';
	import { ItemEditor, type SaveMode } from '#lib/cms/editor.svelte.js';
	import { fieldType } from '#lib/cms/fields.js';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics, type PresenceEntry } from '#lib/realtime/protocol.js';
	import { saveItem } from '#lib/remote/cms.remote.js';
	import { itemRequests } from '#lib/remote/approvals.remote.js';
	import { freshenTranslation, getTranslation } from '#lib/remote/translations.remote.js';
	import { clock, formatDateTime, timeAgo } from '#lib/time.js';

	const siteId = $derived(page.params.siteId!);
	const collectionId = $derived(page.params.collectionId!);
	const itemId = $derived(page.params.itemId!);
	const locale = $derived(page.params.locale!);

	const result = $derived(getTranslation({ siteId, collectionId, itemId, locale }));
	const data = $derived(result.current);
	const pending = $derived(itemRequests({ siteId, collectionId, itemId }));
	const access = $derived(
		data?.rights ?? { edit: false, publish: false, writeMode: 'direct', why: null }
	);
	const translatable = $derived(data?.collection.fields.filter((f) => f.translatable) ?? []);
	const shared = $derived(data?.collection.fields.filter((f) => !f.translatable) ?? []);
	const canEdit = $derived(access.edit && !!data?.translation);

	// One editor per item and language; later server data flows into it.
	let editor = $state<ItemEditor | null>(null);
	let editorFor = '';
	$effect(() => {
		const current = data;
		const key = `${collectionId}/${itemId}/${locale}`;
		untrack(() => {
			if (!current?.translation) {
				if (editorFor !== key) editor = null;
				return;
			}
			const fields = current.collection.fields.filter((f) => f.translatable);
			if (editorFor !== key || !editor) {
				editor = new ItemEditor(fields, current.translation.fieldData);
				editorFor = key;
			} else {
				editor.receive(current.translation.fieldData);
			}
		});
	});

	// Start from Webflow's current text in both languages, not just the last sync's.
	let freshened = $state('');
	let freshening = $state(false);
	$effect(() => {
		const key = `${siteId}/${collectionId}/${itemId}/${locale}`;
		if (!data || freshened === key) return;
		freshened = key;
		freshening = true;
		freshenTranslation({ siteId, collectionId, itemId, locale })
			.catch(() => {
				// Best effort: the copy is still shown, and saves check Webflow anyway.
			})
			.finally(() => (freshening = false));
	});

	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.collection(siteId, collectionId), topics.roles(siteId), topics.approvals(siteId)],
		() => Promise.all([result.refresh(), pending.refresh()])
	);

	const others = $derived.by(() => {
		const byField: Record<string, PresenceEntry[]> = {};
		const site = realtime.site;
		for (const p of site?.presence ?? []) {
			if (p.userId === site?.userId || p.location !== page.url.pathname) continue;
			if (!p.focus?.startsWith('field:')) continue;
			const slug = p.focus.slice('field:'.length);
			const list = (byField[slug] ??= []);
			if (!list.some((x) => x.userId === p.userId)) list.push(p);
		}
		return byField;
	});
	function focusField(slug: string | null) {
		realtime.setPresence(page.url.pathname, slug ? `field:${slug}` : null);
	}

	let busy = $state<SaveMode | null>(null);
	async function save(mode: SaveMode) {
		if (!editor || busy) return;
		editor.showErrors = true;
		if (!editor.valid) {
			toast.error('Fix the highlighted fields first.');
			return;
		}
		if (editor.hasConflicts) {
			toast.error('Choose which version to keep for the highlighted fields first.');
			return;
		}
		const changes = editor.changes();
		busy = mode;
		editor.begin(changes.fieldData);
		try {
			const res = await saveItem({
				siteId,
				collectionId,
				itemId,
				locale,
				...changes,
				isDraft: mode === 'draft' ? true : mode === 'save' ? false : undefined,
				publish: mode === 'publish'
			});
			if (res.ok && 'pending' in res) {
				editor.failed();
				editor.discard();
				toast.success('Sent for approval. You will see it here until it is decided.');
				void pending.refresh();
			} else if (res.ok) {
				editor.saved(changes.fieldData);
				toast.success(
					mode === 'publish'
						? `Published in ${data?.language.displayName}.`
						: mode === 'draft'
							? 'Saved as a draft.'
							: 'Saved.'
				);
				void result.refresh();
			} else if (res.reason === 'conflict') {
				editor.failed();
				editor.conflict(res.conflicts);
				toast.warning('Someone else changed some of these fields. Choose which version to keep.');
			} else {
				editor.failed();
				toast.error('This item was deleted in Webflow.');
				void result.refresh();
			}
		} catch (e) {
			editor.failed();
			toast.error(errorMessage(e));
		} finally {
			busy = null;
		}
	}

	beforeNavigate((nav) => {
		if (
			editor?.dirty &&
			!busy &&
			nav.type !== 'leave' &&
			!confirm('Leave without saving your changes?')
		) {
			nav.cancel();
		}
	});
	function onKeydown(event: KeyboardEvent) {
		if ((event.metaKey || event.ctrlKey) && event.key === 's') {
			event.preventDefault();
			if (canEdit && editor?.dirty) void save('save');
		}
	}

	function switchLanguage(tag: string) {
		if (tag && tag !== locale) {
			void goto(`/s/${siteId}/translations/${tag}/${collectionId}/${itemId}`);
		}
	}
	const translationName = $derived(
		(typeof editor?.draft.name === 'string' && editor.draft.name) ||
			(typeof data?.translation?.fieldData.name === 'string' && data.translation.fieldData.name) ||
			''
	);
</script>

<svelte:window
	onkeydown={onKeydown}
	onbeforeunload={(e: BeforeUnloadEvent) => {
		if (editor?.dirty) e.preventDefault();
	}}
/>

<PageHeader
	title={data?.primary.name || (result.error ? 'Translation' : '…')}
	crumbs={[
		{ label: 'Translations', href: `/s/${siteId}/translations?lang=${locale}` },
		{
			label: data ? `${data.collection.displayName} · ${data.language.displayName}` : 'Collection',
			href: `/s/${siteId}/translations/${locale}/${collectionId}`
		}
	]}
>
	{#snippet actions()}
		{#if data && editor}
			{#if canEdit}
				<SaveButtons
					onSave={save}
					{busy}
					canSave={editor.dirty}
					canPublish={access.publish}
					canQueue={access.publish}
					approval={access.writeMode === 'approval'}
					publishLabel="Publish {data.language.displayName}"
				/>
			{:else}
				<Badge variant="outline" class="gap-1">
					<Icon name="LockIcon" class="size-3" />Read-only
				</Badge>
			{/if}
		{/if}
	{/snippet}
</PageHeader>

<div class="p-4 md:p-6">
	{#if pending.current?.length}
		<div class="mb-4 grid gap-2">
			{#each pending.current as req (req.id)}
				<div
					class="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-sm"
					role="status"
				>
					<Icon name="ClockIcon" class="size-4 text-amber-600" />
					<span>
						{req.mine ? 'Your' : `${req.requester}'s`}
						{req.kind === 'edit'
							? `changes to ${req.fields.length} ${req.fields.length === 1 ? 'field' : 'fields'}`
							: req.kind}
						{req.mine ? 'are' : 'is'} waiting for approval.
					</span>
					<Button size="sm" variant="ghost" class="ms-auto" href="/s/{siteId}/approvals/{req.id}">
						{req.canDecide ? 'Review' : 'View'}
					</Button>
				</div>
			{/each}
		</div>
	{/if}
	{#if result.error}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="TriangleAlertIcon" /></Empty.Media>
				<Empty.Title>Translation unavailable</Empty.Title>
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
						<Card.Title class="flex flex-wrap items-center gap-2">
							<Icon name="LanguagesIcon" class="size-4 text-muted-foreground" />
							{data?.language.displayName ?? 'Translation'}
							{#if translationName && translationName !== data?.primary.name}
								<span class="truncate font-normal text-muted-foreground" lang={locale}>
									· {translationName}
								</span>
							{/if}
						</Card.Title>
						<Card.Description>
							{#if data}
								Translating from {data.primaryLanguage}. Only text fields differ between languages.
							{:else}
								<Skeleton class="h-4 w-64" />
							{/if}
						</Card.Description>
					</Card.Header>
					<Card.Content>
						{#if data && !data.translation}
							<div class="flex flex-col items-start gap-3 text-sm">
								{#if freshening}
									<p class="flex items-center gap-2"><Spinner />Getting this item from Webflow…</p>
								{:else}
									<p>
										This item hasn't been copied from Webflow in {data.language.displayName} yet.
									</p>
									<Button
										variant="outline"
										size="sm"
										onclick={() =>
											freshenTranslation({ siteId, collectionId, itemId, locale }).catch((e) =>
												toast.error(errorMessage(e))
											)}
									>
										<Icon name="RefreshCwIcon" />Get it now
									</Button>
								{/if}
							</div>
						{:else if data && editor}
							{#if !translatable.length}
								<p class="text-sm text-muted-foreground">
									This collection has no text fields to translate.
								</p>
							{:else}
								<ItemForm
									{editor}
									{siteId}
									names={data.refs}
									{canEdit}
									modes={data.modes}
									richText={data.richText}
									{others}
									source={{ label: data.primaryLanguage, data: data.primary.fieldData }}
									onFocusField={focusField}
								/>
							{/if}
						{:else}
							<div class="flex flex-col gap-5">
								{#each { length: 4 } as _, i (i)}
									{#if i > 0}<Separator />{/if}
									<div class="grid gap-2">
										<Skeleton class="h-4 w-28" />
										<Skeleton class="h-14 w-full" />
										<Skeleton class="h-9 w-full" />
									</div>
								{/each}
							</div>
						{/if}
					</Card.Content>
				</Card.Root>

				{#if data && shared.length}
					<Card.Root>
						<Card.Header>
							<Card.Title>Same in every language</Card.Title>
							<Card.Description>
								Change these in the CMS; they apply to {data.primaryLanguage} and every translation.
							</Card.Description>
							<Card.Action>
								<Button variant="ghost" size="sm" href="/s/{siteId}/cms/{collectionId}/{itemId}">
									<Icon name="DatabaseIcon" />Open in CMS
								</Button>
							</Card.Action>
						</Card.Header>
						<Card.Content>
							<dl class="grid gap-3">
								{#each shared as field (field.id)}
									<div class="grid gap-1">
										<dt class="flex items-center gap-1.5 text-sm font-medium">
											<Icon name={fieldType(field).icon} class="size-3.5 text-muted-foreground" />
											{field.displayName}
										</dt>
										<dd class="text-sm">
											<FieldValue
												{field}
												value={data.primary.fieldData[field.slug]}
												refs={data.refs}
												{siteId}
											/>
										</dd>
									</div>
								{/each}
							</dl>
						</Card.Content>
					</Card.Root>
				{/if}
			</div>

			<div class="flex flex-col gap-4 lg:sticky lg:top-4">
				<Card.Root>
					<Card.Header>
						<Card.Title>Translation</Card.Title>
						<Card.Action>
							{#if data?.translation}
								<TranslationBadge state={data.translation.state} />
							{:else if !data}
								<Skeleton class="h-5 w-24" />
							{/if}
						</Card.Action>
					</Card.Header>
					<Card.Content class="flex flex-col gap-4">
						{#if data && data.languages.length > 1}
							<div class="grid gap-1.5">
								<label for="translation-language" class="text-sm text-muted-foreground">
									Language
								</label>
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
						{#if access.why}
							<p class="flex items-start gap-1.5 text-sm text-muted-foreground">
								<Icon name="LockIcon" class="mt-0.5 size-3.5 shrink-0" />{access.why}
							</p>
						{/if}
						<dl class="grid gap-3 text-sm">
							{#if data}
								{#if data.translation}
									<div class="flex justify-between gap-3">
										<dt class="text-muted-foreground">Status</dt>
										<dd><StatusBadge status={data.translation.status} /></dd>
									</div>
								{/if}
								{#each [{ label: `${data.language.displayName} updated`, value: data.translation?.lastUpdated ?? null }, { label: `${data.language.displayName} published`, value: data.translation?.lastPublished ?? null }, { label: `${data.primaryLanguage} updated`, value: data.primary.lastUpdated }] as d (d.label)}
									<div class="flex justify-between gap-3">
										<dt class="text-muted-foreground">{d.label}</dt>
										<dd title={formatDateTime(d.value)}>
											{d.value ? timeAgo(d.value, clock.now) : '—'}
										</dd>
									</div>
								{/each}
							{:else}
								{#each { length: 3 } as _, i (i)}
									<div class="flex justify-between">
										<Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-16" />
									</div>
								{/each}
							{/if}
						</dl>
						{#if data?.translation?.state === 'outdated'}
							<p
								class="rounded-md bg-orange-500/10 px-2 py-1.5 text-xs text-orange-800 dark:text-orange-300"
							>
								{data.primaryLanguage} was edited after this translation. Check the text against it.
							</p>
						{/if}
					</Card.Content>
				</Card.Root>
				{#if data?.translation}
					<ItemHistory
						{siteId}
						{collectionId}
						{itemId}
						{locale}
						fields={translatable}
						refs={data.refs}
						canRestore={canEdit}
						onRestored={() => void result.refresh()}
					/>
				{/if}
				{#if editor?.dirty}
					<Button variant="ghost" size="sm" class="self-start" onclick={() => editor?.discard()}>
						<Icon name="Undo2Icon" />Discard my changes
					</Button>
				{/if}
			</div>
		</div>
	{/if}
</div>
