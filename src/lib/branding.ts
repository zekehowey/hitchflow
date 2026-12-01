// Shared (client and server) shape of the white-label settings.
import * as v from 'valibot';
import { DEFAULT_PRESET, normalizePreset, type PresetConfig } from '#lib/theme/catalog.js';
import {
	PRESET_BASE_COLOR_KEYS,
	PRESET_CHART_COLORS,
	PRESET_FONTS,
	PRESET_FONT_HEADINGS,
	PRESET_ICON_LIBRARIES,
	PRESET_MENU_ACCENTS,
	PRESET_MENU_COLORS,
	PRESET_RADII_KEYS,
	PRESET_STYLES,
	PRESET_THEME_KEYS
} from '#lib/theme/upstream/preset.js';

export const DEFAULT_PRODUCT_NAME = 'Hitchflow';

export interface Branding {
	productName: string;
	preset: PresetConfig;
	/** Asset ids in R2 (served from /brand/<id>), or null for the built-in mark. */
	logoLight: string | null;
	logoDark: string | null;
	mark: string | null;
	updatedAt: string | null;
}

export const DEFAULT_BRANDING: Branding = {
	productName: DEFAULT_PRODUCT_NAME,
	preset: DEFAULT_PRESET,
	logoLight: null,
	logoDark: null,
	mark: null,
	updatedAt: null
};

const picklist = <T extends readonly string[]>(values: T) =>
	v.picklist(values as unknown as [string, ...string[]]);

export const PresetSchema = v.object({
	style: picklist(PRESET_STYLES),
	baseColor: picklist(PRESET_BASE_COLOR_KEYS as unknown as string[]),
	theme: picklist(PRESET_THEME_KEYS as unknown as string[]),
	chartColor: v.optional(picklist(PRESET_CHART_COLORS as unknown as string[])),
	iconLibrary: picklist(PRESET_ICON_LIBRARIES as unknown as string[]),
	font: picklist(PRESET_FONTS),
	fontHeading: picklist(PRESET_FONT_HEADINGS),
	radius: picklist(PRESET_RADII_KEYS as unknown as string[]),
	menuAccent: picklist(PRESET_MENU_ACCENTS),
	menuColor: picklist(PRESET_MENU_COLORS)
});

const assetId = v.nullable(v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/)));

export const BrandingInputSchema = v.object({
	productName: v.pipe(
		v.string(),
		v.trim(),
		v.minLength(1, 'Enter a product name.'),
		v.maxLength(60)
	),
	preset: PresetSchema,
	logoLight: assetId,
	logoDark: assetId,
	mark: assetId
});

/** Merges stored JSON with defaults, ignoring anything that no longer validates. */
export function coerceBranding(stored: unknown): Branding {
	if (!stored || typeof stored !== 'object') return DEFAULT_BRANDING;
	const s = stored as Partial<Branding>;
	const preset = v.safeParse(PresetSchema, s.preset);
	return {
		productName:
			typeof s.productName === 'string' && s.productName ? s.productName : DEFAULT_PRODUCT_NAME,
		preset: preset.success ? normalizePreset(preset.output as PresetConfig) : DEFAULT_PRESET,
		logoLight: typeof s.logoLight === 'string' ? s.logoLight : null,
		logoDark: typeof s.logoDark === 'string' ? s.logoDark : null,
		mark: typeof s.mark === 'string' ? s.mark : null,
		updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : null
	};
}

export function brandAssetUrl(id: string | null): string | null {
	return id ? `/brand/${id}` : null;
}
