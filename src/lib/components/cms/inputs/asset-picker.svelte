<!-- Choose images already in the site's Webflow Assets. -->
<script lang="ts">
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { listAssets } from '#lib/remote/assets.remote.js';
	import { cn } from '#lib/utils.js';

	let {
		siteId,
		multiple = false,
		onPick
	}: {
		siteId: string;
		multiple?: boolean;
		onPick: (assets: { fileId: string; url: string; alt: string | null }[]) => void;
	} = $props();

	let open = $state(false);
	let offset = $state(0);
	let filter = $state('');
	let chosen = $state<string[]>([]);
	const page = $derived(open ? listAssets({ siteId, offset, images: true }) : null);
	const shown = $derived(
		(page?.current?.assets ?? []).filter((a) => a.name.toLowerCase().includes(filter.toLowerCase()))
	);

	function toggle(id: string) {
		if (!multiple) chosen = [id];
		else chosen = chosen.includes(id) ? chosen.filter((c) => c !== id) : [...chosen, id];
	}
	function confirm() {
		const all = page?.current?.assets ?? [];
		onPick(
			chosen
				.map((id) => all.find((a) => a.id === id))
				.filter((a) => !!a)
				.map((a) => ({ fileId: a.id, url: a.url, alt: a.alt }))
		);
		chosen = [];
		open = false;
	}
</script>

<Button type="button" variant="ghost" size="sm" onclick={() => (open = true)}>
	<Icon name="ImageIcon" />From the library
</Button>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-3xl">
		<Dialog.Header>
			<Dialog.Title>Site assets</Dialog.Title>
			<Dialog.Description>Images already uploaded to this Webflow site.</Dialog.Description>
		</Dialog.Header>
		<Input placeholder="Filter by file name" bind:value={filter} aria-label="Filter assets" />
		<div class="grid max-h-[60vh] grid-cols-2 gap-3 overflow-y-auto p-1 sm:grid-cols-4">
			{#if page?.error}
				<p class="col-span-full text-sm text-destructive">{errorMessage(page.error)}</p>
			{:else if !page?.current}
				{#each { length: 8 } as _, i (i)}<Skeleton class="aspect-square w-full" />{/each}
			{:else}
				{#each shown as asset (asset.id)}
					<button
						type="button"
						class={cn(
							'group relative overflow-hidden rounded-md border text-start focus-visible:outline-2',
							chosen.includes(asset.id) && 'ring-2 ring-primary'
						)}
						aria-pressed={chosen.includes(asset.id)}
						onclick={() => toggle(asset.id)}
					>
						<img src={asset.url} alt="" loading="lazy" class="aspect-square w-full object-cover" />
						<span class="block truncate px-2 py-1 text-xs">{asset.name}</span>
						{#if chosen.includes(asset.id)}
							<span
								class="absolute end-1 top-1 rounded-full bg-primary p-0.5 text-primary-foreground"
							>
								<Icon name="CheckIcon" class="size-3.5" />
							</span>
						{/if}
					</button>
				{:else}
					<p class="col-span-full text-sm text-muted-foreground">No images found.</p>
				{/each}
			{/if}
		</div>
		<Dialog.Footer class="sm:justify-between">
			<div class="flex gap-2">
				<Button
					variant="outline"
					size="sm"
					disabled={offset === 0}
					onclick={() => (offset = Math.max(0, offset - 100))}
				>
					Previous
				</Button>
				<Button
					variant="outline"
					size="sm"
					disabled={!page?.current || offset + 100 >= page.current.total}
					onclick={() => (offset += 100)}
				>
					Next
				</Button>
			</div>
			<Button disabled={!chosen.length} onclick={confirm}>
				Use {chosen.length > 1 ? `${chosen.length} images` : 'image'}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
