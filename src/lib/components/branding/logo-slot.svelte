<script lang="ts">
	import { deserialize } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { cn } from '#lib/utils.js';

	let {
		value = $bindable(),
		slot,
		label,
		hint,
		dark = false
	}: { value: string | null; slot: string; label: string; hint: string; dark?: boolean } = $props();

	let input: HTMLInputElement;
	let uploading = $state(false);

	async function upload(file: File) {
		uploading = true;
		const body = new FormData();
		body.set('slot', slot);
		body.set('file', file);
		try {
			const response = await fetch('?/upload', {
				method: 'POST',
				body,
				headers: { 'x-sveltekit-action': 'true' }
			});
			const result = deserialize(await response.text());
			if (result.type === 'success' && result.data?.uploaded) {
				value = (result.data.uploaded as { id: string }).id;
			} else if (result.type === 'failure') {
				toast.error(typeof result.data?.error === 'string' ? result.data.error : 'Upload failed.');
			} else {
				toast.error('Upload failed.');
			}
		} finally {
			uploading = false;
			input.value = '';
		}
	}
</script>

<div class="flex h-full flex-col gap-2">
	<div
		class={cn(
			'flex h-20 items-center justify-center rounded-md border p-3',
			dark ? 'border-neutral-800 bg-neutral-900' : 'bg-white'
		)}
	>
		{#if value}
			<img
				src="/brand/{value}"
				alt="{label} preview"
				class="max-h-full max-w-full object-contain"
			/>
		{:else}
			<Icon name="ImageIcon" class={dark ? 'text-neutral-500' : 'text-neutral-400'} />
		{/if}
	</div>
	<div class="flex flex-col">
		<span class="text-sm font-medium">{label}</span>
		<span class="text-xs text-muted-foreground">{hint}</span>
	</div>
	<div class="mt-auto flex flex-wrap gap-1.5">
		<input
			bind:this={input}
			type="file"
			accept="image/png,image/jpeg,image/webp,image/svg+xml"
			hidden
			onchange={(e) => {
				const file = e.currentTarget.files?.[0];
				if (file) void upload(file);
			}}
		/>
		<Button size="sm" variant="outline" disabled={uploading} onclick={() => input.click()}>
			<Icon name="UploadIcon" />{uploading ? 'Uploading…' : value ? 'Replace' : 'Upload'}
		</Button>
		{#if value}
			<Button size="sm" variant="ghost" onclick={() => (value = null)}>
				<Icon name="Trash2Icon" />Remove
			</Button>
		{/if}
	</div>
</div>
