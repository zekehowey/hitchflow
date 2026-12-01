<!--
	Hitchflow's implementation of the icon placeholder that upstream shadcn-svelte components use.
	Upstream swaps the placeholder for a concrete import at install time; here the icon library
	is a runtime setting, so the placeholder renders from the active icon set, keyed by the
	Lucide name. The other library names are read by scripts/build-icons.mjs.
-->
<script lang="ts">
	import type { SVGAttributes } from 'svelte/elements';
	import Icon from '#lib/components/icon.svelte';
	import type { IconName } from '#lib/icons/names.js';

	type Props = Omit<SVGAttributes<SVGSVGElement>, 'class'> & {
		lucide: string;
		tabler?: string;
		hugeicons?: string;
		phosphor?: string;
		remixicon?: string;
		class?: string;
	};

	// The other libraries' names are only read by scripts/build-icons.mjs.
	let {
		lucide,
		tabler: _tabler,
		hugeicons: _hugeicons,
		phosphor: _phosphor,
		remixicon: _remixicon,
		...rest
	}: Props = $props();
</script>

<Icon name={lucide as IconName} {...rest as Record<string, unknown>} />
