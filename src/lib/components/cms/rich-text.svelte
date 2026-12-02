<!-- Webflow rich text, sanitized: CMS content is written by other people, so never trust it. -->
<script lang="ts">
	import { richTextHtml } from '#lib/cms/rich-text-html.js';
	import { cn } from '#lib/utils.js';

	let { html, class: className }: { html: string; class?: string } = $props();

	const clean = $derived(richTextHtml(html));
</script>

<div class={cn('cms-rich-text', className)}>
	<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized above -->
	{@html clean}
</div>
