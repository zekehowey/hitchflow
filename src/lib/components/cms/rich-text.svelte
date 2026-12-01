<!-- Webflow rich text, sanitized: CMS content is written by other people, so never trust it. -->
<script lang="ts">
	import DOMPurify from 'dompurify';
	import { cn } from '#lib/utils.js';

	let { html, class: className }: { html: string; class?: string } = $props();

	const clean = $derived(
		DOMPurify.sanitize(html, {
			ADD_TAGS: ['iframe'],
			ADD_ATTR: ['allow', 'allowfullscreen', 'frameborder', 'target'],
			FORBID_TAGS: ['style', 'form', 'input', 'button']
		})
	);
</script>

<div class={cn('cms-rich-text', className)}>
	<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized above -->
	{@html clean}
</div>
