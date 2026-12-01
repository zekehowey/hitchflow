<!-- Image and MultiImage fields: upload to Webflow Assets or paste a URL, alt text, reorder. -->
<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import * as Popover from '#lib/components/ui/popover/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { imagesOf, type ImageValue } from '#lib/cms/fields.js';
	import { uploadFile } from '#lib/cms/upload.js';
	import { errorMessage } from '#lib/errors.js';
	import { cn } from '#lib/utils.js';
	import AssetPicker from './asset-picker.svelte';

	let {
		value,
		multiple = false,
		onChange,
		siteId,
		id,
		disabled = false,
		onfocus,
		onblur
	}: {
		value: unknown;
		multiple?: boolean;
		onChange: (value: ImageValue | ImageValue[] | null) => void;
		siteId: string;
		id?: string;
		disabled?: boolean;
		onfocus?: () => void;
		onblur?: () => void;
	} = $props();

	const images = $derived(imagesOf(value));
	let uploading = $state(0);
	let fileInput = $state<HTMLInputElement>();
	let urlOpen = $state(false);
	let pasted = $state('');
	let dragging = $state(false);

	function emit(next: ImageValue[]) {
		onChange(multiple ? next : (next[0] ?? null));
	}

	async function add(files: File[]) {
		const list = files.filter((f) => f.type.startsWith('image/'));
		if (!list.length) return;
		const chosen = multiple ? list : list.slice(0, 1);
		uploading += chosen.length;
		const added: ImageValue[] = [];
		await Promise.all(
			chosen.map(async (file) => {
				try {
					const { fileId, url } = await uploadFile(siteId, file);
					added.push({ fileId, url, alt: null });
				} catch (e) {
					toast.error(`${file.name}: ${errorMessage(e)}`);
				} finally {
					uploading--;
				}
			})
		);
		if (added.length) emit(multiple ? [...images, ...added] : added);
	}

	function addUrl(event: SubmitEvent) {
		event.preventDefault();
		const url = pasted.trim();
		if (!/^https?:\/\//.test(url)) {
			toast.error('Paste a full image address starting with https://');
			return;
		}
		emit(multiple ? [...images, { url, alt: null }] : [{ url, alt: null }]);
		pasted = '';
		urlOpen = false;
	}

	const setAlt = (i: number, alt: string) =>
		emit(images.map((img, j) => (j === i ? { ...img, alt: alt || null } : img)));
	const remove = (i: number) => emit(images.filter((_, j) => j !== i));
	function move(i: number, by: number) {
		const next = [...images];
		const [img] = next.splice(i, 1);
		next.splice(i + by, 0, img);
		emit(next);
	}
</script>

<div
	class={cn('flex flex-col gap-2 rounded-md', dragging && 'ring-2 ring-ring')}
	role="group"
	aria-labelledby={id ? `${id}-label` : undefined}
	ondragover={(e) => {
		if (disabled) return;
		e.preventDefault();
		dragging = true;
	}}
	ondragleave={() => (dragging = false)}
	ondrop={(e) => {
		e.preventDefault();
		dragging = false;
		if (!disabled) void add([...(e.dataTransfer?.files ?? [])]);
	}}
	onfocusin={onfocus}
	onfocusout={onblur}
>
	{#if images.length || uploading}
		<div class="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3">
			{#each images as image, i (image.fileId ?? image.url + i)}
				<div class="group flex flex-col gap-1.5">
					<div class="relative overflow-hidden rounded-md border bg-muted">
						<img src={image.url} alt={image.alt ?? ''} class="aspect-[4/3] w-full object-cover" />
						{#if !disabled}
							<div
								class="absolute end-1 top-1 flex gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
							>
								{#if multiple && i > 0}
									<Button
										type="button"
										size="icon-xs"
										variant="secondary"
										aria-label="Move earlier"
										onclick={() => move(i, -1)}
									>
										<Icon name="ChevronLeftIcon" />
									</Button>
								{/if}
								{#if multiple && i < images.length - 1}
									<Button
										type="button"
										size="icon-xs"
										variant="secondary"
										aria-label="Move later"
										onclick={() => move(i, 1)}
									>
										<Icon name="ChevronRightIcon" />
									</Button>
								{/if}
								<Button
									type="button"
									size="icon-xs"
									variant="secondary"
									aria-label="Remove image"
									onclick={() => remove(i)}
								>
									<Icon name="XIcon" />
								</Button>
							</div>
						{/if}
					</div>
					<Input
						class="h-8 text-xs"
						placeholder="Alt text (describe the image)"
						aria-label="Alt text for image {i + 1}"
						value={image.alt ?? ''}
						{disabled}
						onchange={(e: Event) => setAlt(i, (e.currentTarget as HTMLInputElement).value)}
					/>
				</div>
			{/each}
			{#each { length: uploading } as _, i (i)}
				<div class="flex aspect-[4/3] items-center justify-center rounded-md border bg-muted">
					<Spinner />
				</div>
			{/each}
		</div>
	{/if}
	{#if !disabled && (multiple || (!images.length && !uploading))}
		<div class="flex flex-wrap items-center gap-2">
			<Button type="button" variant="outline" size="sm" {id} onclick={() => fileInput?.click()}>
				<Icon name="UploadIcon" />{multiple ? 'Add images' : 'Upload image'}
			</Button>
			<Popover.Root bind:open={urlOpen}>
				<Popover.Trigger>
					{#snippet child({ props })}
						<Button {...props} type="button" variant="ghost" size="sm">
							<Icon name="LinkIcon" />Use a URL
						</Button>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content class="w-80">
					<form class="flex gap-2" onsubmit={addUrl}>
						<Input
							type="url"
							placeholder="https://…/image.jpg"
							bind:value={pasted}
							aria-label="Image URL"
						/>
						<Button type="submit" size="sm">Add</Button>
					</form>
				</Popover.Content>
			</Popover.Root>
			<AssetPicker
				{siteId}
				{multiple}
				onPick={(picked: ImageValue[]) => emit(multiple ? [...images, ...picked] : picked)}
			/>
			<span class="text-xs text-muted-foreground">or drop images here</span>
		</div>
	{:else if !disabled && images.length === 1 && !multiple}
		<div class="flex gap-2">
			<Button type="button" variant="outline" size="sm" {id} onclick={() => fileInput?.click()}>
				<Icon name="UploadIcon" />Replace
			</Button>
		</div>
	{/if}
	<input
		bind:this={fileInput}
		type="file"
		accept="image/*"
		{multiple}
		class="hidden"
		onchange={(e) => {
			const files = [...(e.currentTarget.files ?? [])];
			e.currentTarget.value = '';
			void add(files);
		}}
	/>
</div>
