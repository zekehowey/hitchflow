<script lang="ts">
	let {
		domain,
		path,
		title,
		description
	}: { domain: string | null; path: string; title: string; description: string } = $props();
	const crumbs = $derived(path.split('/').filter(Boolean));
	const cut = (text: string, max: number) =>
		text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
</script>

<div
	class="flex flex-col gap-0.5 rounded-lg border bg-white p-3 font-sans text-[#202124]"
	aria-label="Search result preview"
>
	<span class="truncate text-xs text-[#4d5156]">
		{domain ?? 'your-site.com'}{#each crumbs as c, i (i)}<span> › {c}</span>{/each}
	</span>
	<span class="truncate text-lg leading-snug text-[#1a0dab]">
		{cut(title || 'Untitled page', 60)}
	</span>
	<span class="line-clamp-2 text-sm text-[#4d5156]">
		{description
			? cut(description, 160)
			: 'Search engines pick text from the page when there is no description.'}
	</span>
</div>
