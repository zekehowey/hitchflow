import { describe, expect, it } from 'vitest';
import {
	DEFAULT_PRESET,
	buildThemeCss,
	encodePreset,
	htmlAttributes,
	normalizePreset,
	parsePresetInput,
	themeVariables
} from '../../src/lib/theme/catalog';

describe('theme catalog', () => {
	it('defaults to preset b3S8qor20', () => {
		expect(DEFAULT_PRESET).toMatchObject({
			style: 'mira',
			baseColor: 'neutral',
			theme: 'amber',
			chartColor: 'orange',
			iconLibrary: 'lucide',
			font: 'nunito-sans',
			fontHeading: 'inherit',
			radius: 'small',
			menuAccent: 'subtle',
			menuColor: 'default'
		});
		expect(encodePreset(DEFAULT_PRESET)).toBe('b3S8qor20');
	});

	it('produces the same variables the shadcn-svelte CLI wrote for the preset', () => {
		const { light, dark } = themeVariables(DEFAULT_PRESET);
		expect(light.primary).toBe('oklch(0.555 0.163 48.998)');
		expect(dark.primary).toBe('oklch(0.473 0.137 46.201)');
		expect(light['chart-2']).toBe('oklch(0.705 0.213 47.604)');
		expect(light.radius).toBe('0.45rem');
	});

	it('uses the primary color for menu accents when bold', () => {
		const { light } = themeVariables({ ...DEFAULT_PRESET, menuAccent: 'bold' });
		expect(light.accent).toBe(light.primary);
	});

	it('enforces style-specific radius rules like upstream', () => {
		expect(normalizePreset({ ...DEFAULT_PRESET, style: 'lyra', radius: 'large' }).radius).toBe(
			'none'
		);
		expect(normalizePreset({ ...DEFAULT_PRESET, style: 'rhea', radius: 'large' }).radius).toBe(
			'default'
		);
	});

	it('accepts a bare code or a shadcn-svelte /create link', () => {
		expect(parsePresetInput('b3S8qor20')?.theme).toBe('amber');
		expect(parsePresetInput('https://www.shadcn-svelte.com/create?preset=b3S8qor20')?.style).toBe(
			'mira'
		);
		expect(parsePresetInput('not a preset')).toBeNull();
	});

	it('renders inverted menus with the dark palette via CSS', () => {
		const css = buildThemeCss({ ...DEFAULT_PRESET, fontHeading: 'playfair-display' });
		expect(css).toContain(`--font-sans:'Nunito Sans Variable', sans-serif;`);
		expect(css).toContain(`--font-heading:'Playfair Display Variable', serif;`);
		expect(css).toContain(`.dark,:root[data-menu-color^="inverted"] .cn-menu-target{`);
		expect(htmlAttributes(DEFAULT_PRESET)).toEqual({
			class: 'style-mira base-color-neutral',
			'data-menu-color': 'default',
			'data-icon-library': 'lucide'
		});
	});
});
