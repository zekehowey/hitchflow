<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Skeleton } from '#lib/components/ui/skeleton/index.js';
	import Icon from '#lib/components/icon.svelte';
	import { errorMessage } from '#lib/errors.js';
	import { uploadIdsIn } from '#lib/forms/links.js';
	import { formatBytes } from '#lib/review/upload.js';
	import { deleteUpload, uploadsFor } from '#lib/remote/form-uploads.remote.js';

	let { siteId, values }: { siteId: string; values: unknown[] } = $props();
	const ids = $derived(uploadIdsIn(values));
	const files = $derived(ids.length ? uploadsFor({ siteId, ids }) : null);

	async function remove(id: string, name: string) {
		if (!confirm(`Delete ${name}? The link in the submission stops working.`)) return;
		try {
			await deleteUpload({ siteId, id });
			await files?.refresh();
			toast.success('File deleted.');
		} catch (e) {
			toast.error(errorMessage(e));
		}
	}
</script>

{#if files}
	<section class="flex flex-col gap-2 border-t pt-3" aria-label="Uploaded files">
		<h3 class="text-xs text-muted-foreground">Files</h3>
		{#if !files.current}
			<Skeleton class="h-12 w-full" />
		{:else}
			<ul class="flex flex-col gap-2">
				{#each files.current.files as f (f.id)}
					<li class="flex items-center gap-3 rounded-md border p-2 text-sm">
						{#if f.url && f.type.startsWith('image/')}
							<img src={f.url} alt="" class="size-12 rounded object-cover" loading="lazy" />
						{:else}
							<div class="grid size-12 place-items-center rounded bg-muted">
								<Icon name="FileTextIcon" class="size-5 text-muted-foreground" />
							</div>
						{/if}
						<div class="flex min-w-0 flex-1 flex-col">
							<span class="truncate font-medium">{f.name}</span>
							<span class="text-xs text-muted-foreground">
								{formatBytes(f.size)}{f.status === 'deleted' ? ' · deleted' : ''}
							</span>
						</div>
						{#if f.url}
							<Button size="sm" variant="outline" href={f.url} target="_blank" rel="noopener">
								<Icon name="DownloadIcon" />Open
							</Button>
						{/if}
						{#if files.current.canDelete && f.status !== 'deleted'}
							<Button
								size="icon-sm"
								variant="ghost"
								aria-label={`Delete ${f.name}`}
								onclick={() => remove(f.id, f.name)}
							>
								<Icon name="Trash2Icon" />
							</Button>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</section>
{/if}
