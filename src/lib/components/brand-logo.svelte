<!-- The white-labelled logo: uploaded light/dark logos, or the product name with a mark. -->
<script lang="ts">
	import { cn } from '#lib/utils.js';
	import { getTheme } from '#lib/theme/theme-state.svelte.js';

	let { class: className, showName = true }: { class?: string; showName?: boolean } = $props();
	const theme = getTheme();
	const brand = $derived(theme.brand);
	const initial = $derived(brand.productName.trim().charAt(0).toUpperCase() || 'H');
</script>

<span class={cn('inline-flex min-w-0 items-center gap-2', className)}>
	{#if brand.logoLight || brand.logoDark}
		<img
			src={brand.logoLight ?? brand.logoDark}
			alt={brand.productName}
			class={cn('h-7 w-auto max-w-40 object-contain', brand.logoDark && 'dark:hidden')}
		/>
		{#if brand.logoDark}
			<img
				src={brand.logoDark}
				alt={brand.productName}
				class="hidden h-7 w-auto max-w-40 object-contain dark:block"
			/>
		{/if}
	{:else}
		{#if brand.mark}
			<img src={brand.mark} alt="" class="size-7 shrink-0 rounded-md object-cover" />
		{:else}
			<span
				class="cn-font-heading flex size-7 shrink-0 items-center justify-center rounded-md bg-primary text-sm font-semibold text-primary-foreground"
				aria-hidden="true"
			>
				{initial}
			</span>
		{/if}
		{#if showName}
			<span class="cn-font-heading truncate font-semibold">{brand.productName}</span>
		{/if}
	{/if}
</span>
