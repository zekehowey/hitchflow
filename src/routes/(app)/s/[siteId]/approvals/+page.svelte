<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { listRequests } from '#lib/remote/approvals.remote.js';
	import { clock, formatDateTime, timeAgo } from '#lib/time.js';

	type Status = 'pending' | 'approved' | 'rejected' | 'withdrawn';
	const STATUSES: Status[] = ['pending', 'approved', 'rejected', 'withdrawn'];
	const siteId = $derived(page.params.siteId!);
	const status = $derived<Status>(
		STATUSES.includes(page.url.searchParams.get('status') as Status)
			? (page.url.searchParams.get('status') as Status)
			: 'pending'
	);
	const requests = $derived(listRequests({ siteId, status }));
	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.approvals(siteId)],
		() => requests.refresh()
	);

	const KIND_LABELS: Record<string, string> = {
		edit: 'Edit',
		create: 'New item',
		publish: 'Publish',
		unpublish: 'Unpublish',
		archive: 'Archive',
		unarchive: 'Restore',
		delete: 'Delete'
	};
</script>

<PageHeader
	title="Approvals"
	description="Changes from people whose role needs approval. Approving applies the change to Webflow."
/>
<div class="flex flex-col gap-4 p-4 md:p-6">
	<div class="flex gap-1" role="group" aria-label="Status">
		{#each STATUSES as s (s)}
			<Button
				size="sm"
				variant={status === s ? 'secondary' : 'ghost'}
				aria-pressed={status === s}
				onclick={() =>
					goto(s === 'pending' ? '?' : `?status=${s}`, { replace: true, reset: false })}
			>
				{s[0].toUpperCase() + s.slice(1)}
			</Button>
		{/each}
	</div>

	{#if requests.error}
		<p class="text-sm text-destructive">{errorMessage(requests.error)}</p>
	{:else if !requests.current}
		<Skeleton class="h-40 w-full" />
	{:else if requests.current.length === 0}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="CheckIcon" /></Empty.Media>
				<Empty.Title>
					{status === 'pending' ? 'Nothing waiting' : `No ${status} requests`}
				</Empty.Title>
				<Empty.Description>
					{status === 'pending'
						? 'Changes that need approval appear here as soon as they are made.'
						: ''}
				</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else}
		<div class="overflow-hidden rounded-lg border">
			<Table.Root>
				<Table.Header>
					<Table.Row>
						<Table.Head>Change</Table.Head>
						<Table.Head class="hidden sm:table-cell">By</Table.Head>
						<Table.Head class="hidden md:table-cell">When</Table.Head>
						<Table.Head></Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each requests.current as req (req.id)}
						<Table.Row class="relative">
							<Table.Cell>
								<a
									href="/s/{siteId}/approvals/{req.id}"
									class="font-medium after:absolute after:inset-0"
								>
									{KIND_LABELS[req.kind] ?? req.kind}: {req.itemName}
								</a>
								<p class="text-xs text-muted-foreground">
									{req.collection}{req.translation ? ' · Translation' : ''}{req.fields
										? ` · ${req.fields} ${req.fields === 1 ? 'field' : 'fields'}`
										: ''}
								</p>
							</Table.Cell>
							<Table.Cell class="hidden sm:table-cell">
								{req.mine ? 'You' : req.requester}
							</Table.Cell>
							<Table.Cell
								class="hidden text-muted-foreground md:table-cell"
								title={formatDateTime(req.createdAt)}
							>
								{timeAgo(req.createdAt, clock.now)}
							</Table.Cell>
							<Table.Cell class="text-end">
								{#if req.stale}<Badge variant="outline" class="border-amber-500 text-amber-600">
										Changed since
									</Badge>{/if}
								{#if req.canDecide && status === 'pending'}<Badge>Your review</Badge>{/if}
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		</div>
	{/if}
</div>
