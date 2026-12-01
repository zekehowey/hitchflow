<!--
	An icon from whichever icon library the branding settings select. `name` is the Lucide name;
	scripts/build-icons.mjs maps it to the other libraries.
-->
<script lang="ts">
	import { HugeiconsIcon } from '@hugeicons/svelte';
	import type { Component, ComponentProps } from 'svelte';
	import type { SVGAttributes } from 'svelte/elements';
	import type { IconName } from '#lib/icons/names.js';
	import { getTheme } from '#lib/theme/theme-state.svelte.js';

	type Props = Omit<SVGAttributes<SVGSVGElement>, 'class'> & { name: IconName; class?: string };
	let { name, class: className, ...rest }: Props = $props();

	const theme = getTheme();
	const entry = $derived(theme.iconSet.icons[name]);
	type HugeData = ComponentProps<typeof HugeiconsIcon>['icon'];
</script>

{#if entry && theme.iconSet.library === 'hugeicons'}
	<HugeiconsIcon
		icon={entry as HugeData}
		strokeWidth={2}
		{className}
		data-icon={name}
		{...rest as Record<string, unknown>}
	/>
{:else if entry}
	{@const Glyph = entry as Component<Record<string, unknown>>}
	<Glyph class={className} data-icon={name} {...rest} />
{/if}
