<script lang="ts">
	import Icon from '#lib/components/icon.svelte';
	import { formatBytes } from '#lib/review/upload.js';
	import type { CanvasComment, ReviewPerson } from '#lib/review/types.js';

	let { comment, people = [] }: { comment: CanvasComment; people?: ReviewPerson[] } = $props();

	const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	/** The text split so @mentions of known people can be highlighted (no HTML involved). */
	const parts = $derived.by(() => {
		const names = comment.mentions
			.map((id) => people.find((p) => p.id === id)?.name)
			.filter((n): n is string => !!n)
			.sort((a, b) => b.length - a.length);
		if (!names.length) return [{ text: comment.body, mention: false }];
		const known = new Set(names.map((n) => `@${n}`));
		const pattern = new RegExp(`(@(?:${names.map(escape).join('|')}))`);
		return comment.body
			.split(pattern)
			.filter(Boolean)
			.map((text) => ({ text, mention: known.has(text) }));
	});
	const images = $derived(comment.attachments.filter((a) => a.type.startsWith('image/')));
	const files = $derived(comment.attachments.filter((a) => !a.type.startsWith('image/')));
</script>

<p class="text-sm break-words whitespace-pre-wrap">
	{#each parts as part, i (i)}{#if part.mention}<span
				class="rounded bg-primary/10 px-0.5 font-medium text-primary"
			>
				{part.text}
			</span>{:else}{part.text}{/if}{/each}
</p>
{#if images.length}
	<div class="mt-1 flex flex-wrap gap-1.5">
		{#each images as image (image.key)}
			<a
				href={image.url}
				target="_blank"
				rel="noopener"
				class="block overflow-hidden rounded-md border"
			>
				<img src={image.url} alt={image.name} class="size-20 object-cover" loading="lazy" />
			</a>
		{/each}
	</div>
{/if}
{#if files.length}
	<ul class="mt-1 flex flex-col gap-1">
		{#each files as file (file.key)}
			<li>
				<a
					href={file.url}
					target="_blank"
					rel="noopener"
					class="inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-xs hover:bg-muted"
				>
					<Icon name="PaperclipIcon" class="size-3 shrink-0" />
					<span class="truncate">{file.name}</span>
					<span class="shrink-0 text-muted-foreground">{formatBytes(file.size)}</span>
				</a>
			</li>
		{/each}
	</ul>
{/if}
