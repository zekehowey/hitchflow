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
	import {
		componentTranslation,
		saveComponentTranslation
	} from '#lib/remote/static-translations.remote.js';

	const siteId = $derived(page.params.siteId!);
	const componentId = $derived(page.params.componentId!);
	const locale = $derived(page.params.locale!);

	const result = $derived(componentTranslation({ siteId, componentId, locale }));
	const data = $derived(result.current);
	const canEdit = $derived(!!data?.rights.edit);
	const mySites = getMySites();
	const canPublish = $derived(!!mySites.current?.find((x) => x.id === siteId)?.can.publishSite);
	const defaults = $derived(data?.strings.filter((s) => s.kind === 'default') ?? []);
	const inside = $derived(data?.strings.filter((s) => s.kind !== 'default') ?? []);

	let texts = $state<StringsEditor | null>(null);
	let editorFor = '';
	$effect(() => {
		const current = data;
		const key = `${componentId}/${locale}`;
		untrack(() => {
			if (!current) return;
			const values = Object.fromEntries(current.strings.map((s) => [s.key, s.value]));
			if (editorFor !== key || !texts) {
				texts = new StringsEditor(values);
				editorFor = key;
			} else {
				texts.receive(values);
			}
		});
	});

	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.pages(siteId), topics.roles(siteId)],
		() => result.refresh()
	);

	let saving = $state(false);
	async function save() {
		if (!data || !texts || saving || !texts.dirty) return;
		if (texts.hasConflicts) {
			toast.error('Choose which version to keep for the highlighted texts first.');
			return;
		}
		const t = texts.changes();
		saving = true;
		try {
			const res = await saveComponentTranslation({
				siteId,
				componentId,
				locale,
				strings: t.values,
				stringsBase: t.base,
				force: t.force
			});
			if (res.ok) {
				texts.saved(t.values);
				toast.success(
					`Saved. ${data.language.displayName} visitors see it after the next site publish.`
				);
			} else {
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
			texts?.dirty &&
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
			if (canEdit && texts?.dirty) void save();
		}
	}
	function switchLanguage(tag: string) {
		if (tag && tag !== locale) {
			void goto(`/s/${siteId}/translations/${tag}/component/${componentId}`);
		}
	}
</script>

<svelte:window
	onkeydown={onKeydown}
	onbeforeunload={(e: BeforeUnloadEvent) => {
		if (texts?.dirty) e.preventDefault();
	}}
/>

{#snippet strings(list: NonNullable<typeof data>['strings'], prefix: string)}
	{#if data && texts}
		<div class="flex flex-col gap-4">
			{#each list as s, i (s.key)}
				{#if i > 0}<Separator />{/if}
				<StringField
					editor={texts}
					key={s.key}
					id="{prefix}-{i}"
					label={stringLabel(s)}
					detail={s.kind === 'property' ? s.component : null}
					original={s.original}
					html={s.html}
					{canEdit}
					sourceLabel={data.primaryLanguage}
					lang={locale}
				/>
			{/each}
		</div>
	{/if}
{/snippet}

<PageHeader
	title={data?.component.name ?? (result.error ? 'Component' : '…')}
	crumbs={[
		{ label: 'Translations', href: `/s/${siteId}/translations?lang=${locale}` },
		{
			label: data ? `Components · ${data.language.displayName}` : 'Components',
			href: `/s/${siteId}/translations?lang=${locale}#components`
		}
	]}
>
	{#snippet actions()}
		{#if data}
			{#if canEdit}
				<Button size="sm" disabled={!texts?.dirty || saving} onclick={save} title="Save (Ctrl+S)">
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
				<Empty.Title>Component unavailable</Empty.Title>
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
				{#if !data}
					<Card.Root>
						<Card.Content class="flex flex-col gap-4">
							{#each { length: 4 } as _, i (i)}
								<div class="grid gap-2">
									<Skeleton class="h-4 w-24" /><Skeleton class="h-12 w-full" /><Skeleton
										class="h-9 w-full"
									/>
								</div>
							{/each}
						</Card.Content>
					</Card.Root>
				{:else}
					{#if defaults.length}
						<Card.Root>
							<Card.Header>
								<Card.Title>Default texts</Card.Title>
								<Card.Description>
									What the component says wherever a page doesn't set its own text for it.
								</Card.Description>
							</Card.Header>
							<Card.Content>{@render strings(defaults, 'default')}</Card.Content>
						</Card.Root>
					{/if}
					<Card.Root>
						<Card.Header>
							<Card.Title>Text in the component</Card.Title>
							<Card.Description>Shown the same on every page that uses it.</Card.Description>
						</Card.Header>
						<Card.Content>
							{#if inside.length}
								{@render strings(inside, 'text')}
							{:else}
								<p class="text-sm text-muted-foreground">
									This component has no fixed text of its own.
								</p>
							{/if}
						</Card.Content>
					</Card.Root>
				{/if}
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
						<p class="text-muted-foreground">
							Saved translations go live on every page that uses this component when the site is
							next published.
						</p>
						{#if canPublish}
							<Button size="sm" variant="outline" class="self-start" href="/s/{siteId}/publish">
								<Icon name="SendIcon" />Publish
							</Button>
						{/if}
					</Card.Content>
				</Card.Root>
				{#if texts?.dirty}
					<Button variant="ghost" size="sm" class="self-start" onclick={() => texts?.discard()}>
						<Icon name="Undo2Icon" />Discard my changes
					</Button>
				{/if}
			</div>
		</div>
	{/if}
</div>
