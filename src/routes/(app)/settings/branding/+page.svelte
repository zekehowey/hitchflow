<script lang="ts">
	import { onDestroy } from 'svelte';
	import { beforeNavigate, invalidateAll } from '$app/navigation';
	import { deserialize } from '$app/forms';
	import { toast } from 'svelte-sonner';
	import * as Card from '#lib/components/ui/card/index.js';
	import * as Field from '#lib/components/ui/field/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import Icon from '#lib/components/icon.svelte';
	import PageHeader from '#lib/components/app/page-header.svelte';
	import SwatchPicker from '#lib/components/branding/swatch-picker.svelte';
	import OptionCards from '#lib/components/branding/option-cards.svelte';
	import LogoSlot from '#lib/components/branding/logo-slot.svelte';
	import Preview from '#lib/components/branding/preview.svelte';
	import { brandAssetUrl, DEFAULT_BRANDING } from '#lib/branding.js';
	import {
		BASE_COLORS,
		DEFAULT_PRESET_CODE,
		FONTS,
		ICON_LIBRARIES,
		MENU_ACCENTS,
		MENU_COLORS,
		RADII,
		STYLES,
		encodePreset,
		normalizePreset,
		parsePresetInput,
		themesForBaseColor,
		type PresetConfig
	} from '#lib/theme/catalog.js';
	import { getTheme } from '#lib/theme/theme-state.svelte.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const theme = getTheme();

	const saved = $derived(data.branding);
	// svelte-ignore state_referenced_locally
	let draft = $state({
		productName: data.branding.productName,
		preset: { ...data.branding.preset },
		logoLight: data.branding.logoLight,
		logoDark: data.branding.logoDark,
		mark: data.branding.mark
	});
	let presetInput = $state('');
	let saving = $state(false);

	const presetCode = $derived(encodePreset(normalizePreset(draft.preset)));
	// Compare presets by their code, so key order never makes a saved page look unsaved.
	const snapshot = (b: {
		productName: string;
		preset: PresetConfig;
		logoLight: string | null;
		logoDark: string | null;
		mark: string | null;
	}) =>
		[b.productName, encodePreset(normalizePreset(b.preset)), b.logoLight, b.logoDark, b.mark].join(
			'|'
		);
	const dirty = $derived(snapshot(draft) !== snapshot(saved));

	// Live preview: every change applies to the whole app immediately.
	$effect(() => {
		const normalized = normalizePreset(draft.preset);
		if (JSON.stringify(normalized) !== JSON.stringify(draft.preset)) draft.preset = normalized;
		void theme.setPreset(normalized);
		theme.brand = {
			productName: draft.productName || DEFAULT_BRANDING.productName,
			logoLight: brandAssetUrl(draft.logoLight),
			logoDark: brandAssetUrl(draft.logoDark),
			mark: brandAssetUrl(draft.mark)
		};
	});

	function restoreSaved() {
		void theme.setPreset(saved.preset);
		theme.brand = {
			productName: saved.productName,
			logoLight: brandAssetUrl(saved.logoLight),
			logoDark: brandAssetUrl(saved.logoDark),
			mark: brandAssetUrl(saved.mark)
		};
	}

	function discard() {
		draft = {
			productName: saved.productName,
			preset: { ...saved.preset },
			logoLight: saved.logoLight,
			logoDark: saved.logoDark,
			mark: saved.mark
		};
	}

	beforeNavigate((nav) => {
		if (!dirty || saving) return;
		// Closing the tab or leaving the app: cancel() shows the browser's own prompt.
		if (nav.type === 'leave') nav.cancel();
		else if (!confirm('Discard your unsaved branding changes?')) nav.cancel();
	});
	onDestroy(() => {
		if (dirty) restoreSaved();
	});

	function applyPreset() {
		const parsed = parsePresetInput(presetInput);
		if (!parsed) {
			toast.error('That is not a valid preset code or shadcn-svelte /create link.');
			return;
		}
		draft.preset = parsed;
		presetInput = '';
		toast.success('Preset applied. Save to keep it.');
	}

	async function save() {
		saving = true;
		const body = new FormData();
		body.set('branding', JSON.stringify({ ...draft, preset: normalizePreset(draft.preset) }));
		try {
			const response = await fetch('?/save', {
				method: 'POST',
				body,
				headers: { 'x-sveltekit-action': 'true' }
			});
			const result = deserialize(await response.text());
			if (result.type === 'success') {
				await invalidateAll();
				toast.success('Branding saved.');
			} else if (result.type === 'failure') {
				toast.error(typeof result.data?.error === 'string' ? result.data.error : 'Could not save.');
			} else {
				toast.error('Could not save.');
			}
		} finally {
			saving = false;
		}
	}

	const styleOptions = STYLES.map((s) => ({
		value: s.name,
		title: s.title,
		description: s.description
	}));
	const radiusOptions = RADII.map((r) => ({ value: r.name, title: r.label }));
	const iconOptions = ICON_LIBRARIES.map((l) => ({ value: l.name, title: l.title }));
	const accentOptions = MENU_ACCENTS.map((a) => ({ value: a.value, title: a.label }));
	const menuColorOptions = MENU_COLORS.map((m) => ({ value: m.value, title: m.label }));
	const themeOptions = $derived(themesForBaseColor(draft.preset.baseColor));
	const chartOptions = $derived(themesForBaseColor(draft.preset.baseColor));
	const radiusDisabled = (r: string) =>
		((draft.preset.style === 'lyra' || draft.preset.style === 'sera') && r !== 'none') ||
		(draft.preset.style === 'rhea' && r === 'large');
	const fontGroups = (['sans', 'serif', 'mono'] as const).map((type) => ({
		type,
		label: type === 'sans' ? 'Sans serif' : type === 'serif' ? 'Serif' : 'Monospace',
		fonts: FONTS.filter((f) => f.type === type)
	}));
</script>

<PageHeader title="Branding">
	{#snippet actions()}
		{#if dirty}<span class="hidden text-xs text-muted-foreground sm:inline">
				Unsaved changes, previewing live
			</span>{/if}
		<Button variant="ghost" size="sm" disabled={!dirty || saving} onclick={discard}>
			<Icon name="Undo2Icon" />Discard
		</Button>
		<Button size="sm" disabled={!dirty || saving} onclick={save}>
			<Icon name="CheckIcon" />{saving ? 'Saving…' : 'Save'}
		</Button>
	{/snippet}
</PageHeader>

<div class="grid gap-6 p-4 md:p-6 xl:grid-cols-[minmax(0,1fr)_380px]">
	<div class="flex min-w-0 flex-col gap-6">
		<Card.Root>
			<Card.Header>
				<Card.Title>Identity</Card.Title>
				<Card.Description>
					Your product name and logos replace Hitchflow everywhere clients see it.
				</Card.Description>
			</Card.Header>
			<Card.Content>
				<Field.Group>
					<Field.Field>
						<Field.Label for="productName">Product name</Field.Label>
						<Input id="productName" bind:value={draft.productName} maxlength={60} />
						<Field.Description>
							Shown in the sidebar, the sign-in page and the browser tab.
						</Field.Description>
					</Field.Field>
					<div class="grid gap-4 sm:grid-cols-3">
						<LogoSlot
							bind:value={draft.logoLight}
							slot="logoLight"
							label="Logo"
							hint="Light backgrounds. Wide logos work best."
						/>
						<LogoSlot
							bind:value={draft.logoDark}
							slot="logoDark"
							label="Logo (dark mode)"
							hint="Optional. Used on dark backgrounds."
							dark
						/>
						<LogoSlot
							bind:value={draft.mark}
							slot="mark"
							label="Icon"
							hint="Square. Used as favicon and when no logo is set."
						/>
					</div>
				</Field.Group>
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header>
				<Card.Title>Preset</Card.Title>
				<Card.Description>
					Every setting below is encoded in one code, compatible with
					<a
						class="underline underline-offset-3"
						href="https://www.shadcn-svelte.com/create"
						target="_blank"
						rel="noreferrer"
					>
						shadcn-svelte's theme builder
					</a>.
				</Card.Description>
			</Card.Header>
			<Card.Content>
				<Field.Group>
					<div class="flex flex-wrap items-center gap-2">
						<code class="rounded-md bg-muted px-2 py-1 text-sm">{presetCode}</code>
						<Button
							size="sm"
							variant="outline"
							onclick={() =>
								void navigator.clipboard.writeText(presetCode).then(() => toast.success('Copied'))}
						>
							<Icon name="CopyIcon" />Copy
						</Button>
						<Button
							size="sm"
							variant="outline"
							href="https://www.shadcn-svelte.com/create?preset={presetCode}"
							target="_blank"
							rel="noreferrer"
						>
							<Icon name="ExternalLinkIcon" />Open in theme builder
						</Button>
						<Button
							size="sm"
							variant="ghost"
							onclick={() => (draft.preset = parsePresetInput(DEFAULT_PRESET_CODE)!)}
						>
							<Icon name="RotateCcwIcon" />Reset to default
						</Button>
					</div>
					<Field.Field>
						<Field.Label for="presetInput">Paste a preset</Field.Label>
						<div class="flex gap-2">
							<Input
								id="presetInput"
								placeholder="b3S8qor20 or https://www.shadcn-svelte.com/create?preset=…"
								bind:value={presetInput}
								onkeydown={(e: KeyboardEvent) => e.key === 'Enter' && applyPreset()}
							/>
							<Button variant="outline" disabled={!presetInput.trim()} onclick={applyPreset}>
								Apply
							</Button>
						</div>
					</Field.Field>
				</Field.Group>
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header><Card.Title>Style</Card.Title></Card.Header>
			<Card.Content>
				<OptionCards bind:value={draft.preset.style} name="style" options={styleOptions} />
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header><Card.Title>Color</Card.Title></Card.Header>
			<Card.Content>
				<Field.Group>
					<Field.Field>
						<Field.Label>Base color</Field.Label>
						<SwatchPicker
							bind:value={draft.preset.baseColor}
							options={BASE_COLORS}
							label="Base color"
						/>
						<Field.Description>Neutrals for backgrounds, borders and text.</Field.Description>
					</Field.Field>
					<Field.Field>
						<Field.Label>Theme</Field.Label>
						<SwatchPicker bind:value={draft.preset.theme} options={themeOptions} label="Theme" />
						<Field.Description>Buttons, links, focus rings and highlights.</Field.Description>
					</Field.Field>
					<Field.Field>
						<Field.Label>Chart color</Field.Label>
						<SwatchPicker
							bind:value={draft.preset.chartColor!}
							options={chartOptions}
							label="Chart color"
						/>
					</Field.Field>
				</Field.Group>
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header><Card.Title>Typography and icons</Card.Title></Card.Header>
			<Card.Content>
				<Field.Group>
					<div class="grid gap-4 sm:grid-cols-2">
						<Field.Field>
							<Field.Label for="font">Font</Field.Label>
							<NativeSelect.Root id="font" bind:value={draft.preset.font}>
								{#each fontGroups as group (group.type)}
									<NativeSelect.OptGroup label={group.label}>
										{#each group.fonts as font (font.name)}<NativeSelect.Option value={font.name}>
												{font.title}
											</NativeSelect.Option>{/each}
									</NativeSelect.OptGroup>
								{/each}
							</NativeSelect.Root>
						</Field.Field>
						<Field.Field>
							<Field.Label for="fontHeading">Heading font</Field.Label>
							<NativeSelect.Root id="fontHeading" bind:value={draft.preset.fontHeading}>
								<NativeSelect.Option value="inherit">Same as body</NativeSelect.Option>
								{#each fontGroups as group (group.type)}
									<NativeSelect.OptGroup label={group.label}>
										{#each group.fonts as font (font.name)}<NativeSelect.Option value={font.name}>
												{font.title}
											</NativeSelect.Option>{/each}
									</NativeSelect.OptGroup>
								{/each}
							</NativeSelect.Root>
						</Field.Field>
					</div>
					<Field.Set>
						<Field.Legend variant="label">Icon library</Field.Legend>
						<OptionCards
							bind:value={draft.preset.iconLibrary}
							name="iconLibrary"
							options={iconOptions}
							columns={3}
						/>
					</Field.Set>
				</Field.Group>
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header><Card.Title>Shape and menus</Card.Title></Card.Header>
			<Card.Content>
				<Field.Group>
					<Field.Set>
						<Field.Legend variant="label">Radius</Field.Legend>
						<OptionCards
							bind:value={draft.preset.radius}
							name="radius"
							options={radiusOptions}
							columns={4}
							isDisabled={radiusDisabled}
						/>
						{#if draft.preset.style === 'lyra' || draft.preset.style === 'sera' || draft.preset.style === 'rhea'}
							<Field.Description>
								Some radii are not available with the {STYLES.find(
									(s) => s.name === draft.preset.style
								)?.title} style.
							</Field.Description>
						{/if}
					</Field.Set>
					<Field.Set>
						<Field.Legend variant="label">Menu accent</Field.Legend>
						<OptionCards
							bind:value={draft.preset.menuAccent}
							name="menuAccent"
							options={accentOptions}
						/>
					</Field.Set>
					<Field.Set>
						<Field.Legend variant="label">Menu color</Field.Legend>
						<OptionCards
							bind:value={draft.preset.menuColor}
							name="menuColor"
							options={menuColorOptions}
						/>
					</Field.Set>
				</Field.Group>
			</Card.Content>
		</Card.Root>
	</div>

	<aside class="xl:sticky xl:top-4 xl:self-start">
		<Preview />
	</aside>
</div>
