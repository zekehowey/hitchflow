<script lang="ts">
	import { Badge } from '#lib/components/ui/badge/index.js';
	import { TRANSLATION_STATES, type TranslationState } from '#lib/locales.js';
	import { cn } from '#lib/utils.js';

	let { state, class: className }: { state: TranslationState; class?: string } = $props();

	const dot: Record<TranslationState, string> = {
		translated: 'bg-emerald-500',
		outdated: 'bg-orange-500',
		partial: 'bg-amber-400',
		untranslated: 'bg-muted-foreground/40'
	};
</script>

<Badge variant="outline" class={cn('gap-1.5 font-normal', className)}>
	<span class={cn('size-1.5 rounded-full', dot[state])} aria-hidden="true"></span>
	{TRANSLATION_STATES[state]}
</Badge>
