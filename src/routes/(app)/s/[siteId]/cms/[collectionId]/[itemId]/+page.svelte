<script lang="ts">
	import { untrack } from 'svelte';
	import { beforeNavigate, goto } from '$app/navigation';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as AlertDialog from '#lib/components/ui/alert-dialog/index.js';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import ItemForm from '#lib/components/cms/item-form.svelte';
	import ItemHistory from '#lib/components/cms/item-history.svelte';
	import SaveButtons from '#lib/components/cms/save-buttons.svelte';
	import StatusBadge from '#lib/components/cms/status-badge.svelte';
	import { ItemEditor, type SaveMode } from '#lib/cms/editor.svelte.js';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics, type PresenceEntry } from '#lib/realtime/protocol.js';
	import {
		freshenItem,
		getItem,
		itemAction,
		listCollections,
		saveItem
	} from '#lib/remote/cms.remote.js';
	import { clock, formatDateTime, timeAgo } from '#lib/time.js';
	import { itemRequests } from '#lib/remote/approvals.remote.js';
	import { siteLanguages } from '#lib/remote/translations.remote.js';
	import { getMySites } from '#lib/remote/app.remote.js';
	import { cancelJob, itemSchedules, scheduleItems } from '#lib/remote/publishing.remote.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';

	const siteId = $derived(page.params.siteId!);
	const collectionId = $derived(page.params.collectionId!);
	const itemId = $derived(page.params.itemId!);

	const result = $derived(getItem({ siteId, collectionId, itemId }));
	const pending = $derived(itemRequests({ siteId, collectionId, itemId }));
	// Other languages this item can be translated into (Webflow Localization).
	const mySites = getMySites();
	const multilingual = $derived(
		(mySites.current?.find((x) => x.id === siteId)?.languages ?? 0) > 0
	);
	const languagesQuery = $derived(multilingual ? siteLanguages(siteId) : null);
	const languages = $derived(languagesQuery?.current?.locales.filter((l) => !l.primary) ?? []);
	const schedules = $derived(itemSchedules({ siteId, collectionId, itemId }));
	let scheduleOpen = $state(false);
	let scheduleAt = $state('');
	async function schedule() {
		try {
			await scheduleItems({
				siteId,
				collectionId,
				itemIds: [itemId],
				at: new Date(scheduleAt).toISOString()
			});
			toast.success('Scheduled. It publishes at that time, if it is still allowed then.');
			scheduleOpen = false;
			void schedules.refresh();
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}
	const data = $derived(result.current);
	const access = $derived(
		data?.rights ?? { edit: false, publish: false, archive: false, delete: false, why: {} }
	);
	const collectionName = $derived(
		data?.collection.displayName ??
			listCollections(siteId).current?.collections.find((c) => c.id === collectionId)
				?.displayName ??
			'Collection'
	);

	// One editor per item; later server data (anyone's save, a sync) flows into it.
	let editor = $state<ItemEditor | null>(null);
	let editorFor = '';
	$effect(() => {
		const current = data;
		const key = `${collectionId}/${itemId}`;
		untrack(() => {
			if (!current) return;
			if (editorFor !== key || !editor) {
				editor = new ItemEditor(current.collection.fields, current.item.fieldData);
				editorFor = key;
			} else {
				editor.receive(current.item.fieldData);
			}
		});
	});

	// Start editing from Webflow's current values, not just the last sync's.
	let freshened = '';
	$effect(() => {
		const key = `${siteId}/${collectionId}/${itemId}`;
		if (!access.edit || freshened === key) return;
		freshened = key;
		freshenItem({ siteId, collectionId, itemId }).catch(() => {
			// Best effort: the copy is still shown, and saves check Webflow anyway.
		});
	});

	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [
			topics.collection(siteId, collectionId),
			topics.roles(siteId),
			topics.approvals(siteId),
			topics.publishing(siteId)
		],
		() => Promise.all([result.refresh(), pending.refresh(), schedules.refresh()])
	);

	// Field presence: who else is on this item, and in which field.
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
				...changes,
				isDraft: mode === 'draft' ? true : mode === 'save' ? false : undefined,
				publish: mode === 'publish'
			});
			if (res.ok && 'pending' in res) {
				editor.failed();
				editor.discard();
				toast.success('Sent for approval. You will see it here until it is decided.');
			} else if (res.ok) {
				editor.saved(changes.fieldData);
				toast.success(
					mode === 'publish' ? 'Published.' : mode === 'draft' ? 'Saved as a draft.' : 'Saved.'
				);
			} else if (res.reason === 'conflict') {
				editor.failed();
				editor.conflict(res.conflicts);
				toast.warning('Someone else changed some of these fields. Choose which version to keep.');
			} else {
				editor.failed();
				toast.error('This item was deleted in Webflow.');
			}
		} catch (e) {
			editor.failed();
			toast.error(errorMessage(e));
		} finally {
			busy = null;
		}
	}

	let acting = $state(false);
	let confirmDelete = $state(false);
	async function act(action: 'unpublish' | 'archive' | 'unarchive' | 'draft' | 'ready' | 'delete') {
		acting = true;
		try {
			const { errors, requested } = await itemAction({
				siteId,
				collectionId,
				itemIds: [itemId],
				action
			});
			if (errors.length) toast.error(errors.join(' '));
			else if (requested) toast.success('Sent for approval.');
			else if (action === 'delete') {
				toast.success('Deleted.');
				await goto(`/s/${siteId}/cms/${collectionId}`, { replace: true });
			} else {
				toast.success(
					{
						unpublish: 'Unpublished.',
						archive: 'Archived.',
						unarchive: 'Restored.',
						draft: 'Set to draft.',
						ready: 'Queued for the next publish.'
					}[action]
				);
			}
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			acting = false;
			confirmDelete = false;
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
			if (access.edit && editor?.dirty) void save('save');
		}
	}

	const details = $derived(
		data
			? [
					{ label: 'Created', value: data.item.createdOn },
					{ label: 'Last updated', value: data.item.lastUpdated },
					{ label: 'Last published', value: data.item.lastPublished },
					{ label: 'Copied from Webflow', value: data.item.syncedAt }
				]
			: []
	);
</script>

<svelte:window
	onkeydown={onKeydown}
	onbeforeunload={(e: BeforeUnloadEvent) => {
		if (editor?.dirty) e.preventDefault();
	}}
/>

<PageHeader
	title={(typeof editor?.draft.name === 'string' && editor.draft.name) ||
		data?.item.name ||
		(result.error ? 'Item' : '…')}
	crumbs={[
		{ label: 'CMS', href: `/s/${siteId}/cms` },
		{ label: collectionName, href: `/s/${siteId}/cms/${collectionId}` }
	]}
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
							onSelect={() => goto(`/s/${siteId}/translations/${l.tag}/${collectionId}/${itemId}`)}
						>
							{l.displayName}
							{#if !l.canEdit}<Icon name="LockIcon" class="ms-auto size-3.5" />{/if}
						</DropdownMenu.Item>
					{/each}
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		{/if}
		{#if data && editor}
			{#if access.edit}
				<SaveButtons
					onSave={save}
					{busy}
					canSave={editor.dirty}
					canPublish={access.publish && !data.item.isArchived}
					canQueue={access.publish}
					approval={data.rights.writeMode === 'approval'}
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
				<Empty.Title>Item unavailable</Empty.Title>
				<Empty.Description>{errorMessage(result.error)}</Empty.Description>
			</Empty.Header>
			<Empty.Content>
				<Button variant="outline" href="/s/{siteId}/cms/{collectionId}">
					<Icon name="ArrowLeftIcon" />Back to {collectionName}
				</Button>
			</Empty.Content>
		</Empty.Root>
	{:else}
		<div class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
			<Card.Root>
				<Card.Content>
					{#if data && editor}
						<ItemForm
							{editor}
							{siteId}
							names={data.refs}
							canEdit={access.edit}
							modes={data.modes}
							richText={data.rights.richText}
							{others}
							onFocusField={focusField}
						/>
					{:else}
						<div class="flex flex-col gap-5">
							{#each { length: 6 } as _, i (i)}
								{#if i > 0}<Separator />{/if}
								<div class="grid gap-2">
									<Skeleton class="h-4 w-28" />
									<Skeleton class="h-9 w-full" />
								</div>
							{/each}
						</div>
					{/if}
				</Card.Content>
			</Card.Root>

			<div class="flex flex-col gap-4 lg:sticky lg:top-4">
				<Card.Root>
					<Card.Header>
						<Card.Title>Status</Card.Title>
						<Card.Action>
							{#if data}<StatusBadge status={data.item.status} />{:else}<Skeleton
									class="h-5 w-20"
								/>{/if}
						</Card.Action>
					</Card.Header>
					<Card.Content class="flex flex-col gap-4">
						{#each schedules.current ?? [] as s (s.id)}
							<div class="flex items-center gap-2 rounded-md bg-sky-500/10 px-2 py-1.5 text-xs">
								<Icon name="ClockIcon" class="size-3.5" />
								<span>Publishes {formatDateTime(s.scheduledFor)}</span>
								{#if s.canCancel}
									<button
										type="button"
										class="ms-auto underline"
										onclick={() =>
											cancelJob({ siteId, jobId: s.id })
												.then(() => schedules.refresh())
												.catch((e) => toast.error(errorMessage(e)))}
									>
										Cancel
									</button>
								{/if}
							</div>
						{/each}
						<dl class="grid gap-3 text-sm">
							{#if data}
								{#each details as d (d.label)}
									<div class="flex justify-between gap-3">
										<dt class="text-muted-foreground">{d.label}</dt>
										<dd title={formatDateTime(d.value)}>
											{d.value ? timeAgo(d.value, clock.now) : '—'}
										</dd>
									</div>
								{/each}
								<div class="flex justify-between gap-3">
									<dt class="text-muted-foreground">Item ID</dt>
									<dd><code class="text-xs select-all">{data.item.id}</code></dd>
								</div>
							{:else}
								{#each { length: 4 } as _, i (i)}
									<div class="flex justify-between">
										<Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-16" />
									</div>
								{/each}
							{/if}
						</dl>
						{#if data && (access.edit || access.publish || access.archive || access.delete)}
							<DropdownMenu.Root>
								<DropdownMenu.Trigger>
									{#snippet child({ props })}
										<Button {...props} variant="outline" size="sm" disabled={acting}>
											<Icon name="MoreHorizontalIcon" />More actions
										</Button>
									{/snippet}
								</DropdownMenu.Trigger>
								<DropdownMenu.Content align="start" class="w-56">
									{#if access.publish}
										<DropdownMenu.Item onSelect={() => (scheduleOpen = true)}>
											<Icon name="ClockIcon" />Schedule publish…
										</DropdownMenu.Item>
									{/if}
									{#if access.publish && data.item.lastPublished}
										<DropdownMenu.Item onSelect={() => act('unpublish')}>
											<Icon name="EyeOffIcon" />Unpublish
										</DropdownMenu.Item>
									{/if}
									{#if !data.item.isArchived}
										{#if data.item.isDraft && access.publish}
											<DropdownMenu.Item onSelect={() => act('ready')}>
												<Icon name="ClockIcon" />Queue for next publish
											</DropdownMenu.Item>
										{:else if !data.item.isDraft && access.edit}
											<DropdownMenu.Item onSelect={() => act('draft')}>
												<Icon name="PencilIcon" />Set to draft
											</DropdownMenu.Item>
										{/if}
										{#if access.archive}
											<DropdownMenu.Item onSelect={() => act('archive')}>
												<Icon name="ArchiveIcon" />Archive
											</DropdownMenu.Item>
										{/if}
									{:else if access.archive}
										<DropdownMenu.Item onSelect={() => act('unarchive')}>
											<Icon name="ArchiveRestoreIcon" />Restore from archive
										</DropdownMenu.Item>
									{/if}
									{#if access.delete}
										<DropdownMenu.Separator />
										<DropdownMenu.Item
											variant="destructive"
											onSelect={() => (confirmDelete = true)}
										>
											<Icon name="Trash2Icon" />Delete
										</DropdownMenu.Item>
									{/if}
								</DropdownMenu.Content>
							</DropdownMenu.Root>
						{/if}
					</Card.Content>
				</Card.Root>
				{#if data}
					<ItemHistory
						{siteId}
						{collectionId}
						{itemId}
						fields={data.collection.fields}
						refs={data.refs}
						canRestore={access.edit}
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

<AlertDialog.Root bind:open={confirmDelete}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>Delete “{data?.item.name}”?</AlertDialog.Title>
			<AlertDialog.Description>
				It is removed from the live site and from Webflow. This can't be undone.
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
			<AlertDialog.Action variant="destructive" disabled={acting} onclick={() => act('delete')}>
				Delete
			</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>

<Dialog.Root bind:open={scheduleOpen}>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title>Schedule publish</Dialog.Title>
			<Dialog.Description>
				Publishes this item's saved version at the time you choose. Unsaved changes aren't included.
			</Dialog.Description>
		</Dialog.Header>
		<Input type="datetime-local" bind:value={scheduleAt} aria-label="When" />
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (scheduleOpen = false)}>Cancel</Button>
			<Button disabled={!scheduleAt} onclick={schedule}><Icon name="ClockIcon" />Schedule</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
