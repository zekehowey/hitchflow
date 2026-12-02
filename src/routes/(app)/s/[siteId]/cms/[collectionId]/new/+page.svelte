<script lang="ts">
	import { untrack } from 'svelte';
	import { beforeNavigate, goto } from '$app/navigation';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import ItemForm from '#lib/components/cms/item-form.svelte';
	import SaveButtons from '#lib/components/cms/save-buttons.svelte';
	import { ItemEditor, type SaveMode } from '#lib/cms/editor.svelte.js';
	import { slugify } from '#lib/cms/values.js';
	import { errorMessage } from '#lib/errors.js';
	import { createItem, getCollection } from '#lib/remote/cms.remote.js';

	const siteId = $derived(page.params.siteId!);
	const collectionId = $derived(page.params.collectionId!);
	const collection = $derived(getCollection({ siteId, collectionId }));
	const data = $derived(collection.current);

	let editor = $state<ItemEditor | null>(null);
	$effect(() => {
		const current = data;
		untrack(() => {
			if (current && !editor) {
				const empty = Object.fromEntries(
					current.fields.map((f) => [f.slug, f.type === 'Switch' ? false : null])
				);
				editor = new ItemEditor(current.fields, empty);
			}
		});
	});

	// The slug follows the name until someone edits the slug themselves.
	let lastAuto = '';
	$effect(() => {
		const name = typeof editor?.draft.name === 'string' ? editor.draft.name : '';
		untrack(() => {
			if (!editor) return;
			const slug = typeof editor.draft.slug === 'string' ? editor.draft.slug : '';
			if (!slug || slug === lastAuto) {
				lastAuto = slugify(name);
				editor.set('slug', lastAuto);
			}
		});
	});

	let busy = $state<SaveMode | null>(null);
	let created = false;
	async function save(mode: SaveMode) {
		if (!editor || busy) return;
		editor.showErrors = true;
		if (!editor.valid) {
			toast.error('Fill in the highlighted fields first.');
			return;
		}
		busy = mode;
		try {
			const fieldData = Object.fromEntries(
				Object.entries(editor.changes().fieldData).filter(([, v]) => v !== null && v !== '')
			);
			const { id, requestId } = await createItem({
				siteId,
				collectionId,
				fieldData,
				isDraft: mode === 'draft',
				publish: mode === 'publish'
			});
			created = true;
			if (requestId) {
				toast.success('Sent for approval.');
				await goto(`/s/${siteId}/approvals/${requestId}`, { replace: true });
				return;
			}
			toast.success(mode === 'publish' ? 'Created and published.' : 'Created.');
			await goto(`/s/${siteId}/cms/${collectionId}/${id}`, { replace: true });
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = null;
		}
	}

	beforeNavigate((nav) => {
		if (
			!created &&
			editor?.dirty &&
			nav.type !== 'leave' &&
			!confirm('Leave without creating this item?')
		) {
			nav.cancel();
		}
	});
</script>

<PageHeader
	title={data ? `New ${data.singularName.toLowerCase()}` : 'New item'}
	crumbs={[
		{ label: 'CMS', href: `/s/${siteId}/cms` },
		{ label: data?.displayName ?? 'Collection', href: `/s/${siteId}/cms/${collectionId}` }
	]}
>
	{#snippet actions()}
		{#if data?.rights.create}
			<SaveButtons
				onSave={save}
				{busy}
				canSave={!!editor}
				canPublish={data.rights.publish}
				canQueue={data.rights.publish}
				approval={data.rights.writeMode === 'approval'}
				publishLabel="Create and publish"
			/>
		{/if}
	{/snippet}
</PageHeader>

<div class="p-4 md:p-6">
	{#if collection.error}
		<p class="text-sm text-destructive">{errorMessage(collection.error)}</p>
	{:else if data && !data.rights.create}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="LockIcon" /></Empty.Media>
				<Empty.Title>You can't add items here</Empty.Title>
				<Empty.Description>Your role on this site is read-only for the CMS.</Empty.Description>
			</Empty.Header>
			<Empty.Content>
				<Button variant="outline" href="/s/{siteId}/cms/{collectionId}">
					<Icon name="ArrowLeftIcon" />Back
				</Button>
			</Empty.Content>
		</Empty.Root>
	{:else}
		<Card.Root class="max-w-3xl">
			<Card.Content>
				{#if data && editor}
					<ItemForm
						{editor}
						{siteId}
						names={{}}
						canEdit
						modes={data.modes}
						richText={data.rights.richText}
					/>
				{:else}
					<div class="flex flex-col gap-5">
						{#each { length: 5 } as _, i (i)}
							{#if i > 0}<Separator />{/if}
							<div class="grid gap-2">
								<Skeleton class="h-4 w-28" /><Skeleton class="h-9 w-full" />
							</div>
						{/each}
					</div>
				{/if}
			</Card.Content>
		</Card.Root>
	{/if}
</div>
