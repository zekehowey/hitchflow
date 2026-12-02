<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import OrderStatus from '#lib/components/shop/order-status.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { formatDateTime, timeAgo } from '#lib/time.js';
	import {
		ORDER_STATUSES,
		ORDER_STATUS_LABEL,
		orderMoney,
		type OrderStatus as Status
	} from '#lib/ecommerce.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { shopOrders } from '#lib/remote/ecommerce.remote.js';

	const siteId = $derived(page.params.siteId!);
	const status = $derived.by(() => {
		const s = page.url.searchParams.get('status');
		return (ORDER_STATUSES as readonly string[]).includes(s ?? '') ? (s as Status) : null;
	});
	const pageNo = $derived(Math.max(0, Number(page.url.searchParams.get('page') ?? 1) - 1) || 0);
	const result = $derived(shopOrders({ siteId, status, page: pageNo }));
	const data = $derived(result.current);
	let filter = $state('');

	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.shop(siteId)],
		() => result.refresh()
	);

	const shown = $derived.by(() => {
		const list = data?.orders ?? [];
		const q = filter.trim().toLowerCase();
		if (!q) return list;
		return list.filter((o) =>
			[o.id, o.customer ?? '', o.email ?? ''].some((x) => x.toLowerCase().includes(q))
		);
	});
	const pages = $derived(data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1);

	function go(next: { status?: Status | null; page?: number }) {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- a throwaway copy
		const params = new URLSearchParams(page.url.search);
		const s = next.status === undefined ? status : next.status;
		if (s) params.set('status', s);
		else params.delete('status');
		const p = next.page ?? (next.status !== undefined ? 0 : pageNo);
		if (p > 0) params.set('page', String(p + 1));
		else params.delete('page');
		const q = params.toString();
		void goto(`/s/${siteId}/orders${q ? `?${q}` : ''}`, { replace: true, reset: false });
	}

	const FILTERS: (Status | null)[] = [
		null,
		'unfulfilled',
		'fulfilled',
		'pending',
		'disputed',
		'refunded'
	];
</script>

<PageHeader
	title="Orders"
	description="Orders from the site's shop: tracking, fulfilment and refunds."
/>

<div class="flex flex-col gap-4 p-4 md:p-6">
	<div class="flex flex-wrap items-center gap-2">
		<div class="flex flex-wrap gap-1" role="group" aria-label="Filter by status">
			{#each FILTERS as f (f ?? 'all')}
				<Button
					size="sm"
					variant={status === f ? 'secondary' : 'ghost'}
					aria-pressed={status === f}
					onclick={() => go({ status: f })}
				>
					{f ? ORDER_STATUS_LABEL[f] : 'All'}
				</Button>
			{/each}
		</div>
		<Input
			type="search"
			class="h-8 w-full sm:ms-auto sm:w-64"
			placeholder="Find by order, name or email"
			aria-label="Find orders on this page"
			bind:value={filter}
		/>
	</div>

	{#if result.error}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="TriangleAlertIcon" /></Empty.Media>
				<Empty.Title>Orders unavailable</Empty.Title>
				<Empty.Description>{errorMessage(result.error)}</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else if !data}
		<div class="flex flex-col gap-2">
			{#each { length: 6 } as _, i (i)}<Skeleton class="h-12 w-full" />{/each}
		</div>
	{:else if data.orders.length === 0}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="ReceiptTextIcon" /></Empty.Media>
				<Empty.Title>
					{status ? `No ${ORDER_STATUS_LABEL[status].toLowerCase()} orders` : 'No orders yet'}
				</Empty.Title>
				<Empty.Description>Orders appear here as soon as customers check out.</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else}
		<div class="overflow-x-auto rounded-lg border">
			<Table.Root>
				<Table.Header>
					<Table.Row>
						<Table.Head>Order</Table.Head>
						<Table.Head>Placed</Table.Head>
						<Table.Head>Customer</Table.Head>
						<Table.Head class="text-end">Items</Table.Head>
						<Table.Head class="text-end">Total</Table.Head>
						<Table.Head>Status</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each shown as o (o.id)}
						<Table.Row class="relative">
							<Table.Cell class="font-mono text-sm">
								<a
									href="/s/{siteId}/orders/{o.id}"
									class="font-medium after:absolute after:inset-0"
								>
									#{o.id}
								</a>
							</Table.Cell>
							<Table.Cell class="whitespace-nowrap" title={formatDateTime(o.placed)}>
								{timeAgo(o.placed)}
							</Table.Cell>
							<Table.Cell>
								<div class="max-w-56 truncate">{o.customer ?? '—'}</div>
								{#if o.email}
									<div class="max-w-56 truncate text-xs text-muted-foreground">{o.email}</div>
								{/if}
							</Table.Cell>
							<Table.Cell class="text-end tabular-nums">{o.items}</Table.Cell>
							<Table.Cell class="text-end whitespace-nowrap tabular-nums">
								{orderMoney(o.total)}
							</Table.Cell>
							<Table.Cell><OrderStatus status={o.status} /></Table.Cell>
						</Table.Row>
					{:else}
						<Table.Row>
							<Table.Cell colspan={6} class="text-center text-muted-foreground">
								No orders on this page match.
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		</div>
		<div class="flex items-center justify-between gap-2 text-sm text-muted-foreground">
			<span>{data.total} {data.total === 1 ? 'order' : 'orders'}</span>
			{#if pages > 1}
				<div class="flex items-center gap-2">
					<Button
						size="sm"
						variant="outline"
						disabled={pageNo === 0}
						onclick={() => go({ page: pageNo - 1 })}
					>
						<Icon name="ChevronLeftIcon" />Newer
					</Button>
					<span>Page {pageNo + 1} of {pages}</span>
					<Button
						size="sm"
						variant="outline"
						disabled={pageNo + 1 >= pages}
						onclick={() => go({ page: pageNo + 1 })}
					>
						Older<Icon name="ChevronRightIcon" />
					</Button>
				</div>
			{/if}
		</div>
	{/if}
</div>
