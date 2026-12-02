<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import FieldValue from '#lib/components/cms/field-value.svelte';
	import FieldInput from '#lib/components/cms/inputs/field-input.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import {
		approveRequest,
		getRequest,
		rejectRequest,
		withdrawRequest
	} from '#lib/remote/approvals.remote.js';
	import { clock, formatDateTime, timeAgo } from '#lib/time.js';

	const siteId = $derived(page.params.siteId!);
	const requestId = $derived(page.params.requestId!);
	const request = $derived(getRequest({ siteId, requestId }));
	const data = $derived(request.current);
	/** The item's page: its translation's, for a change to another language. */
	const itemHref = (itemId: string) =>
		data?.languageTag
			? `/s/${siteId}/translations/${data.languageTag}/${data.collectionId}/${itemId}`
			: `/s/${siteId}/cms/${data?.collectionId}/${itemId}`;
	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.approvals(siteId)],
		() => request.refresh()
	);

	const KIND: Record<string, string> = {
		edit: 'wants to edit',
		create: 'wants to add',
		publish: 'wants to publish',
		unpublish: 'wants to unpublish',
		archive: 'wants to archive',
		unarchive: 'wants to restore',
		delete: 'wants to delete'
	};
	let editing = $state(false);
	let edits = $state<Record<string, unknown>>({});
	let busy = $state(false);
	let rejecting = $state(false);
	let note = $state('');

	async function approve(publishNow: boolean) {
		busy = true;
		try {
			const { itemId } = await approveRequest({
				siteId,
				requestId,
				fieldData: editing ? $state.snapshot(edits) : undefined,
				publishNow
			});
			toast.success(publishNow ? 'Approved and published.' : 'Approved.');
			editing = false;
			if (itemId && data?.kind !== 'delete') await goto(itemHref(itemId));
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}
	async function reject() {
		busy = true;
		try {
			await rejectRequest({ siteId, requestId, note });
			toast.success('Rejected.');
			rejecting = false;
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}
	async function withdraw() {
		try {
			await withdrawRequest({ siteId, requestId });
			toast.success('Withdrawn.');
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}
	function startEditing() {
		edits = structuredClone($state.snapshot(data?.proposed ?? {}));
		editing = true;
	}
</script>

<PageHeader
	title={data ? data.itemName : 'Request'}
	crumbs={[{ label: 'Approvals', href: `/s/${siteId}/approvals` }]}
>
	{#snippet actions()}
		{#if data?.status === 'pending'}
			{#if data.canDecide}
				{#if data.kind === 'edit' || data.kind === 'create'}
					<Button
						size="sm"
						variant="ghost"
						disabled={busy}
						onclick={() => (editing ? (editing = false) : startEditing())}
					>
						<Icon name="PencilIcon" />{editing ? 'Stop editing' : 'Edit, then approve'}
					</Button>
				{/if}
				<Button size="sm" variant="outline" disabled={busy} onclick={() => (rejecting = true)}>
					<Icon name="XIcon" />Reject
				</Button>
				<Button size="sm" variant="outline" disabled={busy} onclick={() => approve(false)}>
					<Icon name="CheckIcon" />Approve
				</Button>
				{#if data.kind === 'edit' || data.kind === 'create'}
					<Button size="sm" disabled={busy} onclick={() => approve(true)}>
						<Icon name="SendIcon" />Approve and publish
					</Button>
				{/if}
			{:else if data.mine}
				<Button size="sm" variant="outline" onclick={withdraw}>Withdraw</Button>
			{/if}
		{/if}
	{/snippet}
</PageHeader>

<div class="flex flex-col gap-4 p-4 md:p-6">
	{#if request.error}
		<p class="text-sm text-destructive">{errorMessage(request.error)}</p>
	{:else if !data}
		<Skeleton class="h-24 w-full" /><Skeleton class="h-64 w-full" />
	{:else}
		<Card.Root>
			<Card.Header>
				<Card.Title>
					{data.mine ? 'You' : data.requester}
					{KIND[data.kind] ?? data.kind}
					{data.kind === 'create' ? 'a new item to' : '“' + data.itemName + '” in'}
					{data.collection}
					{#if data.language}
						<Badge variant="outline" class="ms-1 gap-1 align-middle font-normal">
							<Icon name="LanguagesIcon" class="size-3" />{data.language}
						</Badge>
					{/if}
				</Card.Title>
				<Card.Description title={formatDateTime(data.createdAt)}>
					Asked {timeAgo(data.createdAt, clock.now)}
					{#if data.status !== 'pending'}
						· {data.status} by {data.decider ?? 'someone'} {timeAgo(data.decidedAt, clock.now)}
					{/if}
				</Card.Description>
				<Card.Action>
					<Badge variant={data.status === 'pending' ? 'secondary' : 'outline'}>{data.status}</Badge>
				</Card.Action>
			</Card.Header>
			{#if data.note || data.stale.length || data.itemGone}
				<Card.Content class="grid gap-2 text-sm">
					{#if data.note}<p><span class="font-medium">Note:</span> {data.note}</p>{/if}
					{#if data.itemGone}
						<p class="text-destructive">This item no longer exists in Webflow.</p>
					{:else if data.stale.length}
						<p class="text-amber-600">
							Some of these fields changed since this was asked. Compare the three versions before
							approving: approving replaces what is there now.
						</p>
					{/if}
				</Card.Content>
			{/if}
		</Card.Root>

		{#if data.fields.length}
			<div class="grid gap-3">
				{#each data.fields as field (field.id)}
					{@const stale = data.stale.includes(field.slug)}
					<Card.Root>
						<Card.Header>
							<Card.Title class="text-sm">{field.displayName}</Card.Title>
							{#if stale}<Card.Action>
									<Badge variant="outline" class="border-amber-500 text-amber-600">
										Changed since
									</Badge>
								</Card.Action>{/if}
						</Card.Header>
						<Card.Content
							class="grid gap-3 {stale
								? 'lg:grid-cols-3'
								: data.kind === 'create'
									? ''
									: 'md:grid-cols-2'}"
						>
							{#if stale}
								<div class="grid content-start gap-1 rounded-md border p-2">
									<span class="text-xs text-muted-foreground">When asked</span>
									<FieldValue {field} value={data.base[field.slug]} refs={{}} {siteId} />
								</div>
							{/if}
							{#if data.kind !== 'create'}
								<div
									class="grid content-start gap-1 rounded-md border border-destructive/30 bg-destructive/5 p-2"
								>
									<span class="text-xs text-muted-foreground">Now</span>
									<FieldValue {field} value={data.current?.[field.slug]} refs={{}} {siteId} />
								</div>
							{/if}
							<div
								class="grid content-start gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/5 p-2"
							>
								<span class="text-xs text-muted-foreground">Proposed</span>
								{#if editing}
									<FieldInput
										{field}
										value={edits[field.slug]}
										onChange={(v: unknown) => {
											edits[field.slug] = v;
										}}
										{siteId}
										id="edit-{field.slug}"
										names={{}}
									/>
								{:else}
									<FieldValue {field} value={data.proposed[field.slug]} refs={{}} {siteId} />
								{/if}
							</div>
						</Card.Content>
					</Card.Root>
				{/each}
			</div>
		{/if}
		{#if data.itemId && data.kind !== 'delete'}
			<Button variant="link" class="self-start px-0" href={itemHref(data.itemId)}>
				{data.language ? `Open the ${data.language} translation` : 'Open the item'}
				<Icon name="ChevronRightIcon" />
			</Button>
		{/if}
	{/if}
</div>

<Dialog.Root bind:open={rejecting}>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>Reject this change?</Dialog.Title>
			<Dialog.Description>
				Nothing changes in Webflow. Say why, so they can try again.
			</Dialog.Description>
		</Dialog.Header>
		<Textarea bind:value={note} placeholder="What should change?" aria-label="Note" />
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (rejecting = false)}>Cancel</Button>
			<Button variant="destructive" disabled={busy} onclick={reject}>Reject</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
