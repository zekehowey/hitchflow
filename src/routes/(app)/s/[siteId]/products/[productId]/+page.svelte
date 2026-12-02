<script lang="ts">
	import { untrack } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Empty from '#lib/components/ui/empty/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox } from '#lib/components/ui/checkbox/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import { Switch } from '#lib/components/ui/switch/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import { StringsEditor } from '#lib/translations/strings-editor.svelte.js';
	import { errorMessage } from '#lib/errors.js';
	import { formatDateTime, timeAgo } from '#lib/time.js';
	import { fromPriceInput, TAX_CATEGORIES } from '#lib/ecommerce.js';
	import { getRealtime, live } from '#lib/realtime/connection.svelte.js';
	import { topics } from '#lib/realtime/protocol.js';
	import { saveProduct, shopProduct } from '#lib/remote/ecommerce.remote.js';

	const siteId = $derived(page.params.siteId!);
	const productId = $derived(page.params.productId!);
	const result = $derived(shopProduct({ siteId, productId }));
	const data = $derived(result.current);
	const rights = $derived(data?.rights);
	const canEdit = $derived(!!rights?.editProducts);
	const canStock = $derived(!!rights?.stock && !!data?.stockAvailable);
	const single = $derived((data?.variants.length ?? 0) <= 1);

	let editor = $state<StringsEditor | null>(null);
	let editorFor = '';
	$effect(() => {
		const current = data;
		untrack(() => {
			if (!current) return;
			if (editorFor !== productId || !editor) {
				editor = new StringsEditor({ ...current.values });
				editorFor = productId;
			} else {
				editor.receive({ ...current.values });
			}
		});
	});

	const realtime = getRealtime();
	live(
		() => realtime.site,
		() => [topics.shop(siteId), topics.roles(siteId)],
		() => result.refresh()
	);

	const sk = (id: string, field: string) => `sku:${id}:${field}`;
	const value = (key: string) => editor?.draft[key] ?? '';
	const set = (key: string, v: string) => editor?.set(key, v);
	const priceProblem = (key: string, optional = false) => {
		const v = value(key).trim();
		if (!v) return optional ? null : 'Enter a price.';
		return fromPriceInput(v, data?.currency ?? null) === null ? 'Enter a price like 19.99.' : null;
	};
	const invalid = $derived(
		!!editor &&
			!!data &&
			(!value('name').trim() ||
				data.variants.some(
					(v) =>
						(editor!.isDirty(sk(v.id, 'price')) && priceProblem(sk(v.id, 'price'))) ||
						(editor!.isDirty(sk(v.id, 'compare')) && priceProblem(sk(v.id, 'compare'), true)) ||
						(editor!.isDirty(sk(v.id, 'stock')) &&
							!/^(\d{1,9}|unlimited)$/.test(value(sk(v.id, 'stock'))))
				))
	);
	// Only stock changed: it goes live at once, so there's nothing to publish.
	const onlyStock = $derived(
		!!editor && editor.dirty && editor.dirtyKeys.every((k) => k.endsWith(':stock'))
	);

	let saving = $state(false);
	async function save(goLive = false) {
		if (!editor || !data || saving || !editor.dirty) return;
		if (editor.hasConflicts) {
			toast.error('Choose which version to keep for the highlighted fields first.');
			return;
		}
		if (invalid) {
			toast.error('Fix the highlighted fields first.');
			return;
		}
		const c = editor.changes();
		const stockOnly = onlyStock;
		saving = true;
		try {
			const res = await saveProduct({
				siteId,
				productId,
				values: c.values,
				base: c.base,
				force: c.force,
				publish: goLive
			});
			if (!res.ok) {
				editor.conflict(res.conflicts);
				toast.warning('Someone else changed this product. Choose which version to keep.');
				return;
			}
			editor.saved(c.values);
			// Stock changed by a difference: show where it ended up.
			const drifted = Object.entries(res.stock).filter(([k, v]) => c.values[k] !== v);
			editor.receive(res.stock);
			if (drifted.length) {
				toast.info(
					'Stock changed while you were editing (an order, perhaps), so your change was added to the new level.'
				);
			}
			toast.success(
				stockOnly
					? 'Stock saved.'
					: goLive
						? 'Saved and live in the shop.'
						: 'Saved. It goes live with the next site publish.'
			);
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			saving = false;
		}
	}

	beforeNavigate((nav) => {
		if (
			editor?.dirty &&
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
			if (editor?.dirty) void save(false);
		}
	}
</script>

<svelte:window
	onkeydown={onKeydown}
	onbeforeunload={(e: BeforeUnloadEvent) => {
		if (editor?.dirty) e.preventDefault();
	}}
/>

{#snippet conflictBox(key: string, show?: (v: string) => string)}
	{#if editor && key in editor.conflicts}
		<div class="grid gap-2 rounded-md border border-amber-500/50 bg-amber-500/5 p-2.5" role="alert">
			<p class="text-sm">
				Someone else changed this to
				<span class="font-medium">
					“{show ? show(editor.conflicts[key]) : editor.conflicts[key] || 'nothing'}”
				</span>.
			</p>
			<div class="flex gap-2">
				<Button size="sm" variant="outline" onclick={() => editor?.resolve(key, 'theirs')}>
					Use theirs
				</Button>
				<Button size="sm" variant="outline" onclick={() => editor?.resolve(key, 'mine')}>
					Keep mine
				</Button>
			</div>
		</div>
	{/if}
{/snippet}

{#snippet textField(
	key: string,
	label: string,
	opts: { hint?: string; mono?: boolean; long?: boolean } = {}
)}
	<div class="grid gap-1.5">
		<Label for="field-{key}">{label}</Label>
		{#if opts.long}
			<Textarea
				id="field-{key}"
				rows={4}
				disabled={!canEdit}
				value={value(key)}
				oninput={(e: Event) => set(key, (e.currentTarget as HTMLTextAreaElement).value)}
			/>
		{:else}
			<Input
				id="field-{key}"
				class={opts.mono ? 'font-mono' : ''}
				disabled={!canEdit}
				value={value(key)}
				oninput={(e: Event) => set(key, (e.currentTarget as HTMLInputElement).value)}
			/>
		{/if}
		{#if opts.hint}<p class="text-xs text-muted-foreground">{opts.hint}</p>{/if}
		{@render conflictBox(key)}
	</div>
{/snippet}

{#snippet variantFields(v: NonNullable<typeof data>['variants'][number])}
	{@const price = sk(v.id, 'price')}
	{@const compare = sk(v.id, 'compare')}
	{@const stock = sk(v.id, 'stock')}
	<div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-[repeat(3,minmax(0,1fr))_auto]">
		<div class="grid gap-1.5">
			<Label for="field-{price}">Price ({data?.currency ?? 'USD'})</Label>
			<Input
				id="field-{price}"
				inputmode="decimal"
				disabled={!canEdit}
				value={value(price)}
				aria-invalid={!!editor?.isDirty(price) && !!priceProblem(price)}
				oninput={(e: Event) => set(price, (e.currentTarget as HTMLInputElement).value)}
			/>
			{@render conflictBox(price)}
		</div>
		<div class="grid gap-1.5">
			<Label for="field-{compare}">Compare-at price</Label>
			<Input
				id="field-{compare}"
				inputmode="decimal"
				placeholder="None"
				disabled={!canEdit}
				value={value(compare)}
				aria-invalid={!!editor?.isDirty(compare) && !!priceProblem(compare, true)}
				oninput={(e: Event) => set(compare, (e.currentTarget as HTMLInputElement).value)}
			/>
			{@render conflictBox(compare)}
		</div>
		<div class="grid gap-1.5">
			<Label for="field-{sk(v.id, 'code')}">SKU</Label>
			<Input
				id="field-{sk(v.id, 'code')}"
				class="font-mono"
				disabled={!canEdit}
				value={value(sk(v.id, 'code'))}
				oninput={(e: Event) => set(sk(v.id, 'code'), (e.currentTarget as HTMLInputElement).value)}
			/>
			{@render conflictBox(sk(v.id, 'code'))}
		</div>
		<div class="grid gap-1.5">
			<Label for="field-{stock}">In stock</Label>
			{#if !v.stockKnown}
				<p class="text-sm text-muted-foreground">Not available</p>
			{:else}
				<div class="flex items-center gap-2">
					<Input
						id="field-{stock}"
						type="number"
						min="0"
						step="1"
						class="w-24"
						disabled={!canStock || value(stock) === 'unlimited'}
						value={value(stock) === 'unlimited' ? '' : value(stock)}
						placeholder={value(stock) === 'unlimited' ? '∞' : ''}
						oninput={(e: Event) => set(stock, (e.currentTarget as HTMLInputElement).value)}
					/>
					<div class="flex items-center gap-1.5">
						<Checkbox
							id="unlimited-{v.id}"
							disabled={!canStock}
							checked={value(stock) === 'unlimited'}
							onCheckedChange={(on) =>
								set(
									stock,
									on === true
										? 'unlimited'
										: /^\d+$/.test(editor?.base[stock] ?? '')
											? editor!.base[stock]
											: '0'
								)}
						/>
						<Label for="unlimited-{v.id}" class="text-sm font-normal">Unlimited</Label>
					</div>
				</div>
				{#if value(stock) === '0'}<p class="text-xs text-destructive">Sold out</p>{/if}
			{/if}
		</div>
	</div>
{/snippet}

<PageHeader
	title={data?.product.name ?? (result.error ? 'Product' : '…')}
	crumbs={[{ label: 'Products', href: `/s/${siteId}/products` }]}
>
	{#snippet actions()}
		{#if data && rights}
			{#if canEdit || canStock}
				{#if canEdit && !onlyStock}
					<Button
						size="sm"
						variant="outline"
						disabled={!editor?.dirty || saving}
						onclick={() => save(true)}
					>
						<Icon name="SendIcon" />Save and publish
					</Button>
				{/if}
				<Button
					size="sm"
					disabled={!editor?.dirty || saving}
					onclick={() => save(false)}
					title="Save (Ctrl+S)"
				>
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
				<Empty.Title>Product unavailable</Empty.Title>
				<Empty.Description>{errorMessage(result.error)}</Empty.Description>
			</Empty.Header>
			<Empty.Content>
				<Button variant="outline" href="/s/{siteId}/products">
					<Icon name="ArrowLeftIcon" />Back to Products
				</Button>
			</Empty.Content>
		</Empty.Root>
	{:else if !data || !editor || !rights}
		<div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
			<Skeleton class="h-96 w-full" /><Skeleton class="h-64 w-full" />
		</div>
	{:else}
		<div class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
			<div class="flex min-w-0 flex-col gap-6">
				<Card.Root>
					<Card.Header><Card.Title>Product</Card.Title></Card.Header>
					<Card.Content class="grid gap-4">
						{@render textField('name', 'Name')}
						{@render textField('slug', 'Address', {
							mono: true,
							hint: 'Part of the product page’s URL. Changing it breaks old links.'
						})}
						{@render textField('description', 'Description', { long: true })}
						<div class="grid gap-4 sm:grid-cols-2">
							<div class="flex items-center gap-2">
								<Switch
									id="field-shippable"
									disabled={!canEdit}
									checked={value('shippable') === 'yes'}
									onCheckedChange={(on) => set('shippable', on ? 'yes' : 'no')}
								/>
								<Label for="field-shippable" class="font-normal">Shipped to the customer</Label>
							</div>
							<div class="grid gap-1.5">
								<Label for="field-tax">Tax category</Label>
								<NativeSelect.Root
									id="field-tax"
									size="sm"
									disabled={!canEdit}
									value={value('tax')}
									onchange={(e: Event) => set('tax', (e.currentTarget as HTMLSelectElement).value)}
								>
									{#if !value('tax')}<NativeSelect.Option value="">
											Not set
										</NativeSelect.Option>{/if}
									{#each TAX_CATEGORIES as [key, label] (key)}
										<NativeSelect.Option value={key}>{label}</NativeSelect.Option>
									{/each}
								</NativeSelect.Root>
							</div>
						</div>
						{@render conflictBox('shippable', (v) => (v === 'yes' ? 'shipped' : 'not shipped'))}
						{@render conflictBox('tax')}
					</Card.Content>
				</Card.Root>

				<Card.Root>
					<Card.Header>
						<Card.Title>{single ? 'Price and stock' : 'Variants'}</Card.Title>
						{#if !single}
							<Card.Description>
								Each combination of options has its own price and stock.
							</Card.Description>
						{/if}
					</Card.Header>
					<Card.Content class="flex flex-col gap-5">
						{#each data.variants as v, i (v.id)}
							{#if i > 0}<Separator />{/if}
							<div class="flex flex-col gap-3">
								{#if !single}
									<div class="flex items-center gap-3">
										{#if v.image}
											<img
												src={v.image}
												alt=""
												class="size-10 rounded-md border object-cover"
												loading="lazy"
											/>
										{/if}
										<span class="font-medium">{v.label}</span>
										{#if v.subscription}<Badge variant="outline" class="font-normal">
												Subscription
											</Badge>{/if}
										{#if v.id === data.product.defaultSku}<Badge
												variant="secondary"
												class="font-normal"
											>
												Default
											</Badge>{/if}
									</div>
								{/if}
								{@render variantFields(v)}
							</div>
						{/each}
						{#if !data.stockAvailable}
							<p class="text-sm text-muted-foreground">
								Stock levels aren't available: Webflow didn't list this site's SKUs collection.
							</p>
						{:else if rights.stock && !canEdit}
							<p class="text-sm text-muted-foreground">
								Your role can change stock but not prices or details.
							</p>
						{/if}
					</Card.Content>
				</Card.Root>
			</div>

			<div class="flex flex-col gap-4 lg:sticky lg:top-4">
				<Card.Root>
					<Card.Header><Card.Title>In the shop</Card.Title></Card.Header>
					<Card.Content class="flex flex-col gap-4 text-sm">
						<div class="grid gap-1.5">
							<Label for="field-state" class="text-muted-foreground">Status</Label>
							<NativeSelect.Root
								id="field-state"
								disabled={!canEdit}
								value={value('state')}
								onchange={(e: Event) => set('state', (e.currentTarget as HTMLSelectElement).value)}
							>
								<NativeSelect.Option value="active">Shown in the shop</NativeSelect.Option>
								<NativeSelect.Option value="draft">Draft (hidden)</NativeSelect.Option>
								<NativeSelect.Option value="archived">Archived</NativeSelect.Option>
							</NativeSelect.Root>
							{@render conflictBox('state')}
						</div>
						{#if data.product.type}
							<div class="flex justify-between">
								<span class="text-muted-foreground">Type</span><span>{data.product.type}</span>
							</div>
						{/if}
						{#each data.product.options as o (o.name)}
							<div class="grid gap-0.5">
								<span class="text-muted-foreground">{o.name}</span>
								<span>{o.values.join(', ')}</span>
							</div>
						{/each}
						<div class="flex justify-between gap-2">
							<span class="text-muted-foreground">Updated</span>
							<span title={formatDateTime(data.product.lastUpdated)}>
								{timeAgo(data.product.lastUpdated)}
							</span>
						</div>
						<div class="flex justify-between gap-2">
							<span class="text-muted-foreground">Published</span>
							<span title={formatDateTime(data.product.lastPublished)}>
								{data.product.lastPublished ? timeAgo(data.product.lastPublished) : 'Never'}
							</span>
						</div>
						{#if rights.why}
							<p class="flex items-start gap-1.5 text-muted-foreground">
								<Icon name="LockIcon" class="mt-0.5 size-3.5 shrink-0" />{rights.why}
							</p>
						{/if}
						<p class="text-muted-foreground">
							Save keeps changes for the next site publish; Save and publish puts them in the shop
							now. Stock changes are live straight away. Options and images are changed in Webflow.
						</p>
					</Card.Content>
				</Card.Root>
				{#if editor.dirty}
					<Button variant="ghost" size="sm" class="self-start" onclick={() => editor?.discard()}>
						<Icon name="Undo2Icon" />Discard my changes
					</Button>
				{/if}
			</div>
		</div>
	{/if}
</div>
