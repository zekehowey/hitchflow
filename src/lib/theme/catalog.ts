// The design-system dials offered on the branding page. They mirror shadcn-svelte's /create
// page; values and their encoding come from the vendored upstream files.
import {
	DEFAULT_PRESET_CONFIG,
	PRESET_BASE_COLORS,
	PRESET_FONTS,
	PRESET_THEMES,
	decodePreset,
	encodePreset,
	isValidPreset,
	type PresetConfig
} from './upstream/preset';
import { FONT_DEFINITIONS } from './upstream/font-definitions';
import { BASE_THEMES, THEMES } from './upstream/themes';

export { decodePreset, encodePreset, isValidPreset, type PresetConfig };

/** Hitchflow's default look: shadcn-svelte preset b3S8qor20 (Mira, Amber, Nunito Sans). */
export const DEFAULT_PRESET_CODE = 'b3S8qor20';

export const STYLES = [
	{
		name: 'vega',
		title: 'Vega',
		description: 'The classic shadcn/ui look. Clean, neutral, and familiar.'
	},
	{ name: 'nova', title: 'Nova', description: 'Reduced padding and margins for compact layouts.' },
	{ name: 'maia', title: 'Maia', description: 'Soft and rounded, with generous spacing.' },
	{ name: 'lyra', title: 'Lyra', description: 'Boxy and sharp. Pairs well with mono fonts.' },
	{ name: 'mira', title: 'Mira', description: 'Compact. Made for dense interfaces.' },
	{
		name: 'luma',
		title: 'Luma',
		description: 'Rounded geometry. Soft elevation. Breathable layouts.'
	},
	{ name: 'sera', title: 'Sera', description: 'Editorial and typographic.' },
	{ name: 'rhea', title: 'Rhea', description: 'Like Luma but compact.' }
] as const satisfies readonly { name: PresetConfig['style']; title: string; description: string }[];

export const ICON_LIBRARIES = [
	{ name: 'lucide', title: 'Lucide' },
	{ name: 'tabler', title: 'Tabler' },
	{ name: 'hugeicons', title: 'Hugeicons' },
	{ name: 'phosphor', title: 'Phosphor' },
	{ name: 'remixicon', title: 'Remix Icon' }
] as const satisfies readonly { name: PresetConfig['iconLibrary']; title: string }[];

export const RADII = [
	{ name: 'default', label: 'Default', value: '0.5rem' },
	{ name: 'none', label: 'None', value: '0rem' },
	{ name: 'small', label: 'Small', value: '0.45rem' },
	{ name: 'medium', label: 'Medium', value: '0.625rem' },
	{ name: 'large', label: 'Large', value: '0.875rem' }
] as const satisfies readonly { name: PresetConfig['radius']; label: string; value: string }[];

export const MENU_ACCENTS = [
	{ value: 'subtle', label: 'Subtle' },
	{ value: 'bold', label: 'Bold' }
] as const satisfies readonly { value: PresetConfig['menuAccent']; label: string }[];

export const MENU_COLORS = [
	{ value: 'default', label: 'Default' },
	{ value: 'inverted', label: 'Inverted' },
	{ value: 'default-translucent', label: 'Default translucent' },
	{ value: 'inverted-translucent', label: 'Inverted translucent' }
] as const satisfies readonly { value: PresetConfig['menuColor']; label: string }[];

export const FONTS = FONT_DEFINITIONS.filter((font) =>
	(PRESET_FONTS as readonly string[]).includes(font.name)
).map((font) => ({ name: font.name, title: font.title, type: font.type, family: font.family }));

export const BASE_COLORS = Object.entries(PRESET_BASE_COLORS).map(([name, value]) => ({
	name: name as PresetConfig['baseColor'],
	title: value.name,
	swatch: value.color
}));

const BASE_COLOR_NAMES = new Set<string>(Object.keys(PRESET_BASE_COLORS));

export const THEME_SWATCHES = Object.entries(PRESET_THEMES).map(([name, value]) => ({
	name: name as PresetConfig['theme'],
	title: value.name,
	swatch: value.color
}));

/** Accent themes available for a base color: every colored theme plus the base color itself. */
export function themesForBaseColor(baseColor: string) {
	return THEME_SWATCHES.filter((t) => t.name === baseColor || !BASE_COLOR_NAMES.has(t.name));
}

export const DEFAULT_PRESET: PresetConfig =
	decodePreset(DEFAULT_PRESET_CODE) ?? DEFAULT_PRESET_CONFIG;

/**
 * Some styles only support some radii; upstream enforces the same rule when a preset is
 * written, so codes round-trip identically.
 */
export function normalizePreset(config: PresetConfig): PresetConfig {
	const next = { ...config };
	if ((next.style === 'lyra' || next.style === 'sera') && next.radius !== 'none')
		next.radius = 'none';
	if (next.style === 'rhea' && next.radius === 'large') next.radius = 'default';
	const themes = themesForBaseColor(next.baseColor);
	if (!themes.some((t) => t.name === next.theme)) next.theme = next.baseColor;
	if (!themes.some((t) => t.name === next.chartColor)) next.chartColor = next.baseColor;
	return next;
}

/** Parses a preset code, accepting a full shadcn-svelte /create URL as well as a bare code. */
export function parsePresetInput(input: string): PresetConfig | null {
	const trimmed = input.trim();
	let code = trimmed;
	try {
		const url = new URL(trimmed);
		code = url.searchParams.get('preset') ?? '';
	} catch {
		// not a URL
	}
	if (!isValidPreset(code)) return null;
	const decoded = decodePreset(code);
	return decoded ? normalizePreset(decoded) : null;
}

type Vars = Record<string, string>;

function findTheme(name: string) {
	return (THEMES as readonly { name: string; cssVars?: { light?: Vars; dark?: Vars } }[]).find(
		(t) => t.name === name
	);
}

function findBase(name: string) {
	return (BASE_THEMES as readonly { name: string; cssVars?: { light?: Vars; dark?: Vars } }[]).find(
		(t) => t.name === name
	);
}

/** Light and dark CSS variables for a preset. Port of upstream's `buildRegistryTheme`. */
export function themeVariables(input: PresetConfig): { light: Vars; dark: Vars } {
	const config = normalizePreset(input);
	const base = findBase(config.baseColor) ?? findBase('neutral')!;
	const theme = findTheme(config.theme) ?? base;
	const light: Vars = { ...base.cssVars?.light, ...theme.cssVars?.light };
	const dark: Vars = { ...base.cssVars?.dark, ...theme.cssVars?.dark };

	const chart = findTheme(config.chartColor ?? config.baseColor);
	for (let i = 1; i <= 5; i++) {
		const key = `chart-${i}`;
		if (chart?.cssVars?.light?.[key]) light[key] = chart.cssVars.light[key];
		if (chart?.cssVars?.dark?.[key]) dark[key] = chart.cssVars.dark[key];
	}

	if (config.menuAccent === 'bold') {
		light.accent = light.primary;
		light['accent-foreground'] = light['primary-foreground'];
		dark.accent = dark.primary;
		dark['accent-foreground'] = dark['primary-foreground'];
	}

	const radius = RADII.find((r) => r.name === config.radius);
	if (radius && config.radius !== 'default') light.radius = radius.value;
	light.radius ??= RADII[0].value;

	return { light, dark };
}

export function fontFamily(name: string): string | undefined {
	return FONTS.find((f) => f.name === name)?.family;
}

/**
 * The stylesheet that turns a preset into CSS variables. Inverted menus reuse the dark
 * palette through a selector rather than JavaScript, so server-rendered pages are right on
 * first paint.
 */
export function buildThemeCss(input: PresetConfig): string {
	const config = normalizePreset(input);
	const { light, dark } = themeVariables(config);
	const body = fontFamily(config.font) ?? 'sans-serif';
	const heading =
		config.fontHeading === 'inherit'
			? 'var(--font-sans)'
			: (fontFamily(config.fontHeading) ?? 'var(--font-sans)');
	const decl = (vars: Vars) =>
		Object.entries(vars)
			.filter(([, v]) => v)
			.map(([k, v]) => `--${k}:${v};`)
			.join('');
	return (
		`:root{--font-sans:${body};--font-heading:${heading};${decl(light)}}` +
		`.dark,:root[data-menu-color^="inverted"] .cn-menu-target{${decl(dark)}}`
	);
}

/** Attributes for <html>: the style and base color classes plus the menu color hook. */
export function htmlAttributes(input: PresetConfig): {
	class: string;
	'data-menu-color': string;
	'data-icon-library': string;
} {
	const config = normalizePreset(input);
	return {
		class: `style-${config.style} base-color-${config.baseColor}`,
		'data-menu-color': config.menuColor,
		'data-icon-library': config.iconLibrary
	};
}
