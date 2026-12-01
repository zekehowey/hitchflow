<script lang="ts">
	import '../app.css';
	import { ModeWatcher } from 'mode-watcher';
	import { Toaster } from '#lib/components/ui/sonner/index.js';
	import { brandAssetUrl } from '#lib/branding.js';
	import { FONT_CSS, STYLE_CSS } from '#lib/theme/assets.js';
	import { buildThemeCss, htmlAttributes } from '#lib/theme/catalog.js';
	import { ThemeState, setTheme } from '#lib/theme/theme-state.svelte.js';
	import defaultMark from '#lib/assets/hitchflow-mark.svg';
	import { onMount } from 'svelte';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	// svelte-ignore state_referenced_locally
	const theme = new ThemeState(
		data.branding.preset,
		{
			productName: data.branding.productName,
			logoLight: brandAssetUrl(data.branding.logoLight),
			logoDark: brandAssetUrl(data.branding.logoDark),
			mark: brandAssetUrl(data.branding.mark)
		},
		data.iconSet
	);
	setTheme(theme);

	// Saved branding changes (after a save, or another admin's save) flow back in on navigation.
	$effect(() => {
		const b = data.branding;
		theme.brand = {
			productName: b.productName,
			logoLight: brandAssetUrl(b.logoLight),
			logoDark: brandAssetUrl(b.logoDark),
			mark: brandAssetUrl(b.mark)
		};
		void theme.setPreset(b.preset);
	});

	// Keep <html> attributes in step with live preview; the server renders the initial ones.
	$effect(() => {
		const attrs = htmlAttributes(theme.preset);
		const root = document.documentElement;
		const dark = root.classList.contains('dark');
		root.className = attrs.class + (dark ? ' dark' : '');
		root.dataset.menuColor = attrs['data-menu-color'];
		root.dataset.iconLibrary = attrs['data-icon-library'];
	});

	// The server put the saved branding into the HTML shell for the first paint; the tags
	// below now take over (same URLs, already cached), so drop the server's copies.
	onMount(() => {
		for (const node of document.head.querySelectorAll('[data-hitchflow-boot]')) node.remove();
	});

	const themeCss = $derived(buildThemeCss(theme.preset));
	const fontUrls = $derived(
		[...new Set([theme.preset.font, theme.preset.fontHeading])]
			.filter((f) => f !== 'inherit')
			.map((f) => FONT_CSS[f])
			.filter(Boolean)
	);
	const favicon = $derived(theme.brand.mark ?? defaultMark);
</script>

<svelte:head>
	<title>{theme.brand.productName}</title>
	<link rel="icon" href={favicon} />
	<link rel="stylesheet" href={STYLE_CSS[theme.preset.style]} />
	{#each fontUrls as href (href)}
		<link rel="stylesheet" {href} />
	{/each}
	<!-- Built from fixed palette values only (no user text), see buildThemeCss. -->
	<!-- eslint-disable-next-line svelte/no-at-html-tags -->
	{@html `<style id="hitchflow-theme">${themeCss}</style>`}
</svelte:head>

<ModeWatcher />
<Toaster />
{@render children()}
