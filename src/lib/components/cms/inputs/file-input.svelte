<!-- File fields: upload to Webflow Assets, replace or remove. -->
<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Spinner } from '#lib/components/ui/spinner/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { uploadFile } from '#lib/cms/upload.js';
	import { webUrl } from '#lib/cms/fields.js';
	import { errorMessage } from '#lib/errors.js';

	type FileValue = { fileId?: string; url: string; alt?: string | null };
	let {
		value,
		onChange,
		siteId,
		id,
		disabled = false,
		onfocus,
		onblur
	}: {
		value: unknown;
		onChange: (value: FileValue | null) => void;
		siteId: string;
		id?: string;
		disabled?: boolean;
		onfocus?: () => void;
		onblur?: () => void;
	} = $props();

	const file = $derived(
		value && typeof value === 'object' && typeof (value as FileValue).url === 'string'
			? (value as FileValue)
			: null
	);
	const name = $derived(
		file
			? decodeURIComponent(file.url.split('/').pop() ?? 'file').replace(/^[a-f0-9]{24}_/, '')
			: ''
	);
	let uploading = $state(false);
	let input = $state<HTMLInputElement>();

	async function upload(chosen: File) {
		uploading = true;
		try {
			const { fileId, url } = await uploadFile(siteId, chosen);
			onChange({ fileId, url, alt: null });
		} catch (e) {
			toast.error(errorMessage(e));
		} finally {
			uploading = false;
		}
	}
</script>

<div class="flex flex-wrap items-center gap-2" onfocusin={onfocus} onfocusout={onblur} role="group">
	{#if file}
		<a
			href={webUrl(file.url)}
			target="_blank"
			rel="noreferrer"
			class="inline-flex min-w-0 items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-sm hover:bg-muted"
		>
			<Icon name="PaperclipIcon" class="size-3.5 shrink-0" /><span class="truncate">{name}</span>
		</a>
	{/if}
	{#if !disabled}
		<Button
			type="button"
			variant="outline"
			size="sm"
			{id}
			disabled={uploading}
			onclick={() => input?.click()}
		>
			{#if uploading}<Spinner />{:else}<Icon name="UploadIcon" />{/if}
			{file ? 'Replace' : 'Upload file'}
		</Button>
		{#if file}
			<Button type="button" variant="ghost" size="sm" onclick={() => onChange(null)}>
				<Icon name="XIcon" />Remove
			</Button>
		{/if}
	{:else if !file}
		<span class="text-sm text-muted-foreground">Empty</span>
	{/if}
	<input
		bind:this={input}
		type="file"
		class="hidden"
		onchange={(e) => {
			const chosen = e.currentTarget.files?.[0];
			e.currentTarget.value = '';
			if (chosen) void upload(chosen);
		}}
	/>
</div>
