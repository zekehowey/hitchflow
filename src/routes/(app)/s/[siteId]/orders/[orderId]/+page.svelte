<script lang="ts">
	import { untrack } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import OrderStatus from '#lib/components/shop/order-status.svelte';
	import { StringsEditor } from '#lib/translations/strings-editor.svelte.js';
	import { errorMessage } from '#lib/errors.js';
	import { formatDateTime } from '#lib/time.js';
	import { orderMoney, REFUND_REASONS, type RefundReason } from '#lib/ecommerce.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import {
		fulfilShopOrder,
		refundShopOrder,
		saveOrderNotes,
		shopOrder
	} from '#lib/remote/ecommerce.remote.js';

	const siteId = $derived(page.params.siteId!);
	const orderId = $derived(page.params.orderId!);
	const result = $derived(shopOrder({ siteId, orderId }));
	const data = $derived(result.current);
	const order = $derived(data?.order);
	const rights = $derived(data?.rights);

	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.shop(siteId), topics.roles(siteId)],
		() => result.refresh()
	);

	// Tracking and notes, edited against the values they started from.
	let notes = $state<StringsEditor | null>(null);
	let notesFor = '';
	$effect(() => {
		const current = order;
		untrack(() => {
			if (!current) return;
			if (notesFor !== current.id || !notes) {
				notes = new StringsEditor({ ...current.notes });
				notesFor = current.id;
			} else {
				notes.receive({ ...current.notes });
			}
		});
	});

	const NOTE_FIELDS = [
		{ key: 'shippingProvider', label: 'Shipping provider', placeholder: 'e.g. UPS' },
		{ key: 'shippingTracking', label: 'Tracking number', placeholder: '' },
		{ key: 'shippingTrackingURL', label: 'Tracking link', placeholder: 'https://' }
	] as const;
	type NoteKey = 'comment' | 'shippingProvider' | 'shippingTracking' | 'shippingTrackingURL';

	let savingNotes = $state(false);
	async function saveNotes() {
		if (!notes || !notes.dirty || savingNotes) return;
		if (notes.hasConflicts) {
			toast.error('Choose which version to keep for the highlighted fields first.');
			return;
		}
		const c = notes.changes();
		savingNotes = true;
		try {
			const res = await saveOrderNotes({
				siteId,
				orderId,
				values: c.values,
				base: c.base,
				force: c.force as NoteKey[]
			});
			if (res.ok) {
				notes.saved(c.values);
				toast.success('Saved to Webflow.');
			} else {
				notes.conflict(res.conflicts);
				toast.warning('Someone else changed this order. Choose which version to keep.');
			}
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			savingNotes = false;
		}
	}

	let fulfilOpen = $state(false);
	let emailCustomer = $state(true);
	let busy = $state(false);
	async function setFulfilled(fulfilled: boolean) {
		busy = true;
		try {
			await fulfilShopOrder({ siteId, orderId, fulfilled, email: fulfilled && emailCustomer });
			fulfilOpen = false;
			toast.success(fulfilled ? 'Marked fulfilled.' : 'Marked unfulfilled.');
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}

	let refundOpen = $state(false);
	let refundReason = $state<RefundReason>('requested');
	let refundConfirm = $state('');
	async function refund() {
		busy = true;
		try {
			await refundShopOrder({ siteId, orderId, reason: refundReason, confirm: refundConfirm });
			refundOpen = false;
			toast.success('Refunded. The customer gets their money back through their payment method.');
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}

	beforeNavigate((nav) => {
		if (
			notes?.dirty &&
			!savingNotes &&
			nav.type !== 'leave' &&
			!confirm('Leave without saving your changes?')
		) {
			nav.cancel();
		}
	});

	const addressLines = (a: NonNullable<typeof order>['shippingAddress']) =>
		a
			? [
					a.addressee,
					a.line1,
					a.line2,
					[a.postalCode, a.city].filter(Boolean).join(' '),
					[a.state, a.country].filter(Boolean).join(', ')
				].filter((x): x is string => !!x && !!x.trim())
			: [];
	const sameAddress = $derived(
		!!order &&
			JSON.stringify(addressLines(order.shippingAddress)) ===
				JSON.stringify(addressLines(order.billingAddress))
	);
	const timeline = $derived(
		order
			? [
					['Placed', order.placed],
					['Fulfilled', order.fulfilledOn],
					['Disputed', order.disputedOn],
					['Refunded', order.refundedOn]
				].filter((x): x is [string, string] => !!x[1])
			: []
	);
</script>

<svelte:window
	onbeforeunload={(e: BeforeUnloadEvent) => {
		if (notes?.dirty) e.preventDefault();
	}}
/>

{#snippet conflictBox(key: string)}
	{#if notes && key in notes.conflicts}
		<div class="grid gap-2 rounded-md border border-amber-500/50 bg-amber-500/5 p-2.5" role="alert">
			<p class="text-sm">
				Someone else changed this to <span class="font-medium">
					“{notes.conflicts[key] || 'nothing'}”
				</span>.
			</p>
			<div class="flex gap-2">
				<Button size="sm" variant="outline" onclick={() => notes?.resolve(key, 'theirs')}>
					Use theirs
				</Button>
				<Button size="sm" variant="outline" onclick={() => notes?.resolve(key, 'mine')}>
					Keep mine
				</Button>
			</div>
		</div>
	{/if}
{/snippet}

{#snippet address(title: string, a: NonNullable<typeof order>['shippingAddress'])}
	<div class="grid gap-1">
		<span class="text-xs font-medium text-muted-foreground">{title}</span>
		{#if addressLines(a).length}
			<address class="text-sm not-italic">
				{#each addressLines(a) as line, i (i)}<div>{line}</div>{/each}
			</address>
		{:else}
			<span class="text-sm text-muted-foreground">None given</span>
		{/if}
	</div>
{/snippet}

<PageHeader
	title={order ? `Order #${order.id}` : result.error ? 'Order' : '…'}
	crumbs={[{ label: 'Orders', href: `/s/${siteId}/orders` }]}
>
	{#snippet actions()}
		{#if order && rights}
			{#if rights.editOrders && order.status === 'unfulfilled'}
				<Button size="sm" onclick={() => (fulfilOpen = true)}>
					<Icon name="PackageCheckIcon" />Mark fulfilled
				</Button>
			{:else if rights.editOrders && order.status === 'fulfilled'}
				<Button size="sm" variant="outline" disabled={busy} onclick={() => setFulfilled(false)}>
					<Icon name="Undo2Icon" />Mark unfulfilled
				</Button>
			{/if}
			{#if rights.refund && order.status !== 'refunded' && order.status !== 'dispute-lost'}
				<Button
					size="sm"
					variant="outline"
					class="text-destructive"
					onclick={() => {
						refundConfirm = '';
						refundOpen = true;
					}}
				>
					<Icon name="RotateCcwIcon" />Refund
				</Button>
			{/if}
		{/if}
	{/snippet}
</PageHeader>

<div class="p-4 md:p-6">
	{#if result.error}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="TriangleAlertIcon" /></Empty.Media>
				<Empty.Title>Order unavailable</Empty.Title>
				<Empty.Description>{errorMessage(result.error)}</Empty.Description>
			</Empty.Header>
			<Empty.Content>
				<Button variant="outline" href="/s/{siteId}/orders">
					<Icon name="ArrowLeftIcon" />Back to Orders
				</Button>
			</Empty.Content>
		</Empty.Root>
	{:else if !order || !rights}
		<div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
			<Skeleton class="h-80 w-full" /><Skeleton class="h-80 w-full" />
		</div>
	{:else}
		<div class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
			<div class="flex min-w-0 flex-col gap-6">
				<Card.Root>
					<Card.Header>
						<Card.Title class="flex flex-wrap items-center gap-2">
							{order.items}
							{order.items === 1 ? 'item' : 'items'}
							<OrderStatus status={order.status} />
						</Card.Title>
						<Card.Description>Placed {formatDateTime(order.placed)}</Card.Description>
					</Card.Header>
					<Card.Content class="flex flex-col gap-4">
						<ul class="flex flex-col gap-3">
							{#each order.lines as line, i (i)}
								<li class="flex items-center gap-3">
									{#if line.image}
										<img
											src={line.image}
											alt=""
											class="size-12 shrink-0 rounded-md border object-cover"
											loading="lazy"
										/>
									{:else}
										<div
											class="flex size-12 shrink-0 items-center justify-center rounded-md border bg-muted"
										>
											<Icon name="PackageIcon" class="size-5 text-muted-foreground" />
										</div>
									{/if}
									<div class="min-w-0 flex-1">
										{#if line.productId && rights.products}
											<a
												href="/s/{siteId}/products/{line.productId}"
												class="font-medium hover:underline"
											>
												{line.name}
											</a>
										{:else}
											<span class="font-medium">{line.name}</span>
										{/if}
										<div class="text-xs text-muted-foreground">
											{[line.variant, line.sku ? `SKU ${line.sku}` : null]
												.filter(Boolean)
												.join(' · ')}
										</div>
									</div>
									<div class="text-end text-sm whitespace-nowrap tabular-nums">
										<div>{line.count} × {orderMoney(line.price)}</div>
										<div class="font-medium">{orderMoney(line.total)}</div>
									</div>
								</li>
							{/each}
						</ul>
						<Separator />
						<dl class="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
							<dt class="text-muted-foreground">Subtotal</dt>
							<dd class="text-end tabular-nums">{orderMoney(order.totals.subtotal)}</dd>
							{#each order.totals.extras as x, i (i)}
								<dt class="text-muted-foreground">{x.name}</dt>
								<dd class="text-end tabular-nums">{orderMoney(x.price)}</dd>
							{/each}
							<dt class="font-medium">Total</dt>
							<dd class="text-end font-medium tabular-nums">{orderMoney(order.totals.total)}</dd>
							{#if order.totals.net}
								<dt class="text-muted-foreground">After fees</dt>
								<dd class="text-end text-muted-foreground tabular-nums">
									{orderMoney(order.totals.net)}
								</dd>
							{/if}
						</dl>
					</Card.Content>
				</Card.Root>

				{#if order.orderComment}
					<Card.Root>
						<Card.Header>
							<Card.Title>Note from the customer</Card.Title>
						</Card.Header>
						<Card.Content>
							<p class="text-sm whitespace-pre-wrap">{order.orderComment}</p>
						</Card.Content>
					</Card.Root>
				{/if}

				<Card.Root>
					<Card.Header>
						<Card.Title>Shipping and notes</Card.Title>
						<Card.Description>
							Kept on the order in Webflow. Customers don't see the internal note.
						</Card.Description>
					</Card.Header>
					<Card.Content>
						{#if notes}
							<fieldset class="grid gap-4" disabled={!rights.editOrders}>
								<div class="grid gap-4 sm:grid-cols-2">
									{#each NOTE_FIELDS as f (f.key)}
										<div
											class="grid gap-1.5 {f.key === 'shippingTrackingURL' ? 'sm:col-span-2' : ''}"
										>
											<Label for="note-{f.key}">{f.label}</Label>
											<Input
												id="note-{f.key}"
												type={f.key === 'shippingTrackingURL' ? 'url' : 'text'}
												placeholder={f.placeholder}
												value={notes.draft[f.key] ?? ''}
												oninput={(e: Event) =>
													notes?.set(f.key, (e.currentTarget as HTMLInputElement).value)}
											/>
											{@render conflictBox(f.key)}
										</div>
									{/each}
								</div>
								<div class="grid gap-1.5">
									<Label for="note-comment">Internal note</Label>
									<Textarea
										id="note-comment"
										rows={3}
										value={notes.draft.comment ?? ''}
										oninput={(e: Event) =>
											notes?.set('comment', (e.currentTarget as HTMLTextAreaElement).value)}
									/>
									{@render conflictBox('comment')}
								</div>
								{#if rights.editOrders}
									<div class="flex gap-2">
										<Button size="sm" disabled={!notes.dirty || savingNotes} onclick={saveNotes}>
											{#if savingNotes}<Spinner />{:else}<Icon name="SaveIcon" />{/if}Save
										</Button>
										{#if notes.dirty}
											<Button size="sm" variant="ghost" onclick={() => notes?.discard()}>
												Discard
											</Button>
										{/if}
									</div>
								{/if}
							</fieldset>
						{/if}
					</Card.Content>
				</Card.Root>
			</div>

			<div class="flex flex-col gap-4 lg:sticky lg:top-4">
				<Card.Root>
					<Card.Header><Card.Title>Customer</Card.Title></Card.Header>
					<Card.Content class="flex flex-col gap-4">
						<div class="grid gap-0.5 text-sm">
							<span class="font-medium">{order.customer ?? 'Unknown'}</span>
							{#if order.email}
								<a
									href="mailto:{order.email}"
									class="break-all text-muted-foreground hover:underline"
								>
									{order.email}
								</a>
							{/if}
							{#if order.customerDeleted}
								<span class="text-xs text-muted-foreground">
									Their account has since been deleted.
								</span>
							{/if}
						</div>
						{@render address('Ship to', order.shippingAddress)}
						{#if !sameAddress}{@render address('Bill to', order.billingAddress)}{/if}
						{#if order.payment}
							<div class="grid gap-0.5">
								<span class="text-xs font-medium text-muted-foreground">Paid with</span>
								<span class="text-sm">{order.payment}</span>
							</div>
						{/if}
					</Card.Content>
				</Card.Root>
				<Card.Root>
					<Card.Header><Card.Title>Timeline</Card.Title></Card.Header>
					<Card.Content>
						<ol class="grid gap-2 text-sm">
							{#each timeline as [label, at] (label)}
								<li class="flex justify-between gap-3">
									<span>{label}</span>
									<span class="text-muted-foreground">{formatDateTime(at)}</span>
								</li>
							{/each}
						</ol>
						{#if order.refundReason}
							<p class="mt-2 text-xs text-muted-foreground">
								Refund reason: {order.refundReason.replaceAll('_', ' ')}
							</p>
						{/if}
						{#if order.disputeLastStatus}
							<p class="mt-2 text-xs text-destructive">
								Dispute: {order.disputeLastStatus.replaceAll('_', ' ')}. Respond in your payment
								provider's dashboard.
							</p>
						{/if}
					</Card.Content>
				</Card.Root>
				{#if order.downloads.length}
					<Card.Root>
						<Card.Header><Card.Title>Downloads</Card.Title></Card.Header>
						<Card.Content>
							<ul class="grid gap-1 text-sm">
								{#each order.downloads as f, i (i)}
									<li>
										{#if f.url}<a
												href={f.url}
												class="hover:underline"
												rel="noreferrer"
												target="_blank"
											>
												{f.name}
											</a>{:else}{f.name}{/if}
									</li>
								{/each}
							</ul>
						</Card.Content>
					</Card.Root>
				{/if}
			</div>
		</div>
	{/if}
</div>

<Dialog.Root bind:open={fulfilOpen}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Mark order #{orderId} fulfilled?</Dialog.Title>
			<Dialog.Description>
				Use this once it has shipped (or been handed over). Add tracking first if you have it.
			</Dialog.Description>
		</Dialog.Header>
		<div class="flex items-center gap-2">
			<Checkbox id="fulfil-email" bind:checked={emailCustomer} />
			<Label for="fulfil-email" class="font-normal">Email the customer that it's on its way</Label>
		</div>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (fulfilOpen = false)}>Cancel</Button>
			<Button disabled={busy} onclick={() => setFulfilled(true)}>
				{#if busy}<Spinner />{/if}Mark fulfilled
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={refundOpen}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Refund order #{orderId}?</Dialog.Title>
			<Dialog.Description>
				This gives back the full {order ? orderMoney(order.totals.paid) : ''} through the customer's payment
				method. It can't be undone.
			</Dialog.Description>
		</Dialog.Header>
		<div class="grid gap-4">
			<div class="grid gap-1.5">
				<Label for="refund-reason">Reason</Label>
				<NativeSelect.Root id="refund-reason" bind:value={refundReason}>
					{#each Object.entries(REFUND_REASONS) as [key, label] (key)}
						<NativeSelect.Option value={key}>{label}</NativeSelect.Option>
					{/each}
				</NativeSelect.Root>
			</div>
			<div class="grid gap-1.5">
				<Label for="refund-confirm">Type the order number, {orderId}, to confirm</Label>
				<Input id="refund-confirm" autocomplete="off" bind:value={refundConfirm} />
			</div>
		</div>
		<Dialog.Footer>
			<Button variant="outline" onclick={() => (refundOpen = false)}>Cancel</Button>
			<Button
				variant="destructive"
				disabled={busy ||
					refundConfirm.trim().replace(/^#/, '').toLowerCase() !== orderId.toLowerCase()}
				onclick={refund}
			>
				{#if busy}<Spinner />{/if}Refund
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
