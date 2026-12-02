<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as Table from '#lib/components/ui/table/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { timeAgo } from '#lib/time.js';
	import { formatMoney, fromPriceInput } from '#lib/ecommerce.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { createShopProduct, shopProducts } from '#lib/remote/ecommerce.remote.js';

	const siteId = $derived(page.params.siteId!);
	const pageNo = $derived(Math.max(0, Number(page.url.searchParams.get('page') ?? 1) - 1) || 0);
	const result = $derived(shopProducts({ siteId, page: pageNo }));
	const data = $derived(result.current);
	let filter = $state('');

	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.shop(siteId), topics.roles(siteId)],
		() => result.refresh()
	);

	const shown = $derived.by(() => {
		const list = data?.products ?? [];
		const q = filter.trim().toLowerCase();
		return q ? list.filter((p) => `${p.name} ${p.slug}`.toLowerCase().includes(q)) : list;
	});
	const pages = $derived(data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1);
	const price = (p: NonNullable<typeof data>['products'][number]) =>
		p.minPrice === null
			? '—'
			: p.minPrice === p.maxPrice
				? formatMoney(p.minPrice, data?.currency ?? null)
				: `${formatMoney(p.minPrice, data?.currency ?? null)} – ${formatMoney(p.maxPrice, data?.currency ?? null)}`;
	const STATE_LABEL: Record<string, string> = { draft: 'Draft', archived: 'Archived' };

	function goPage(p: number) {
		void goto(`/s/${siteId}/products${p > 0 ? `?page=${p + 1}` : ''}`, {
			replace: true,
			reset: false
		});
	}

	let creating = $state(false);
	let newName = $state('');
	let newPrice = $state('');
	let newShips = $state(true);
	let busy = $state(false);
	const priceOk = $derived(fromPriceInput(newPrice, data?.currency ?? null) !== null);
	async function create() {
		if (!newName.trim() || !priceOk || busy) return;
		busy = true;
		try {
			const { id } = await createShopProduct({
				siteId,
				name: newName,
				price: newPrice,
				shippable: newShips
			});
			creating = false;
			toast.success('Product added. It goes live with the next site publish.');
			void goto(`/s/${siteId}/products/${id}`);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			busy = false;
		}
	}
</script>

<PageHeader title="Products" description="The shop's products, prices and stock.">
	{#snippet actions()}
		{#if data?.rights.editProducts && data.rights.canChangeLanguage}
			<Button
				size="sm"
				onclick={() => {
					newName = '';
					newPrice = '';
					newShips = true;
					creating = true;
				}}
			>
				<Icon name="PlusIcon" />New product
			</Button>
		{/if}
	{/snippet}
</PageHeader>

<div class="flex flex-col gap-4 p-4 md:p-6">
	<Input
		type="search"
		class="h-8 w-full sm:w-64"
		placeholder="Find a product"
		aria-label="Find products on this page"
		bind:value={filter}
	/>
	{#if result.error}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="TriangleAlertIcon" /></Empty.Media>
				<Empty.Title>Products unavailable</Empty.Title>
				<Empty.Description>{errorMessage(result.error)}</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else if !data}
		<div class="flex flex-col gap-2">
			{#each { length: 5 } as _, i (i)}<Skeleton class="h-14 w-full" />{/each}
		</div>
	{:else if data.products.length === 0}
		<Empty.Root class="border">
			<Empty.Header>
				<Empty.Media variant="icon"><Icon name="PackageIcon" /></Empty.Media>
				<Empty.Title>No products yet</Empty.Title>
				<Empty.Description>
					Products added here or in Webflow show up in the shop.
				</Empty.Description>
			</Empty.Header>
		</Empty.Root>
	{:else}
		<div class="overflow-x-auto rounded-lg border">
			<Table.Root>
				<Table.Header>
					<Table.Row>
						<Table.Head>Product</Table.Head>
						<Table.Head class="text-end">Price</Table.Head>
						<Table.Head class="text-end">Variants</Table.Head>
						<Table.Head class="hidden md:table-cell">Updated</Table.Head>
					</Table.Row>
				</Table.Header>
				<Table.Body>
					{#each shown as p (p.id)}
						<Table.Row class="relative">
							<Table.Cell>
								<div class="flex items-center gap-3">
									{#if p.image}
										<img
											src={p.image}
											alt=""
											class="size-10 shrink-0 rounded-md border object-cover"
											loading="lazy"
										/>
									{:else}
										<div
											class="flex size-10 shrink-0 items-center justify-center rounded-md border bg-muted"
										>
											<Icon name="PackageIcon" class="size-4 text-muted-foreground" />
										</div>
									{/if}
									<div class="min-w-0">
										<a
											href="/s/{siteId}/products/{p.id}"
											class="font-medium after:absolute after:inset-0"
										>
											{p.name}
										</a>
										<div class="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
											{#if p.type}<span>{p.type}</span>{/if}
											{#if STATE_LABEL[p.state]}<Badge variant="secondary" class="font-normal">
													{STATE_LABEL[p.state]}
												</Badge>{/if}
										</div>
									</div>
								</div>
							</Table.Cell>
							<Table.Cell class="text-end whitespace-nowrap tabular-nums">{price(p)}</Table.Cell>
							<Table.Cell class="text-end tabular-nums">{p.variants}</Table.Cell>
							<Table.Cell class="hidden whitespace-nowrap text-muted-foreground md:table-cell">
								{p.lastUpdated ? timeAgo(p.lastUpdated) : '—'}
							</Table.Cell>
						</Table.Row>
					{:else}
						<Table.Row>
							<Table.Cell colspan={4} class="text-center text-muted-foreground">
								No products on this page match.
							</Table.Cell>
						</Table.Row>
					{/each}
				</Table.Body>
			</Table.Root>
		</div>
		<div class="flex items-center justify-between gap-2 text-sm text-muted-foreground">
			<span>{data.total} {data.total === 1 ? 'product' : 'products'}</span>
			{#if pages > 1}
				<div class="flex items-center gap-2">
					<Button
						size="sm"
						variant="outline"
						disabled={pageNo === 0}
						onclick={() => goPage(pageNo - 1)}
					>
						<Icon name="ChevronLeftIcon" />Previous
					</Button>
					<span>Page {pageNo + 1} of {pages}</span>
					<Button
						size="sm"
						variant="outline"
						disabled={pageNo + 1 >= pages}
						onclick={() => goPage(pageNo + 1)}
					>
						Next<Icon name="ChevronRightIcon" />
					</Button>
				</div>
			{/if}
		</div>
	{/if}
</div>

<Dialog.Root bind:open={creating}>
	<Dialog.Content class="sm:max-w-md">
		<form
			class="grid gap-4"
			onsubmit={(e) => {
				e.preventDefault();
				void create();
			}}
		>
			<Dialog.Header>
				<Dialog.Title>New product</Dialog.Title>
				<Dialog.Description>
					Start with a name and a price; add the details on the next page. Options like size or
					colour are set up in Webflow.
				</Dialog.Description>
			</Dialog.Header>
			<div class="grid gap-1.5">
				<Label for="new-name">Name</Label>
				<Input id="new-name" bind:value={newName} maxlength={256} required />
			</div>
			<div class="grid gap-1.5">
				<Label for="new-price">Price ({data?.currency ?? 'USD'})</Label>
				<Input
					id="new-price"
					inputmode="decimal"
					placeholder="19.99"
					bind:value={newPrice}
					required
					aria-invalid={!!newPrice && !priceOk}
				/>
			</div>
			<div class="flex items-center gap-2">
				<Checkbox id="new-ships" bind:checked={newShips} />
				<Label for="new-ships" class="font-normal">It's shipped to the customer</Label>
			</div>
			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (creating = false)}>Cancel</Button>
				<Button type="submit" disabled={busy || !newName.trim() || !priceOk}>
					{#if busy}<Spinner />{/if}Add product
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
