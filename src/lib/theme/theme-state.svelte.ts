import { createContext, untrack } from 'svelte';
import type { PresetConfig } from './catalog';
import { normalizePreset } from './catalog';

export type IconLibrary = PresetConfig['iconLibrary'];
export type IconSet = { library: IconLibrary; icons: Record<string, unknown> };

const loaders: Record<IconLibrary, () => Promise<{ default: Record<string, unknown> }>> = {
	lucide: () => import('#lib/icons/sets/lucide.js'),
	tabler: () => import('#lib/icons/sets/tabler.js'),
	hugeicons: () => import('#lib/icons/sets/hugeicons.js'),
	phosphor: () => import('#lib/icons/sets/phosphor.js'),
	remixicon: () => import('#lib/icons/sets/remixicon.js')
};

// A plain cache, deliberately not reactive.
// eslint-disable-next-line svelte/prefer-svelte-reactivity
const loaded = new Map<IconLibrary, Record<string, unknown>>();

/** Loads one icon library's module (a separate chunk per library). */
export async function loadIconSet(library: IconLibrary): Promise<IconSet> {
	let icons = loaded.get(library);
	if (!icons) {
		icons = (await loaders[library]()).default;
		loaded.set(library, icons);
	}
	return { library, icons };
}

export interface BrandAssets {
	productName: string;
	logoLight: string | null;
	logoDark: string | null;
	mark: string | null;
}

/**
 * The look currently applied to the page. The root layout creates it from the saved
 * branding; the branding page mutates it for live preview and restores it on cancel.
 */
export class ThemeState {
	preset = $state<PresetConfig>() as PresetConfig;
	brand = $state<BrandAssets>() as BrandAssets;
	iconSet = $state.raw<IconSet>() as IconSet;

	constructor(preset: PresetConfig, brand: BrandAssets, iconSet: IconSet) {
		this.preset = normalizePreset(preset);
		this.brand = brand;
		this.iconSet = iconSet;
	}

	#pending: PresetConfig | null = null;

	/**
	 * Reads its own state untracked, so effects that call it only re-run for their own
	 * inputs (otherwise the root layout and the branding page's live preview fight).
	 */
	async setPreset(preset: PresetConfig) {
		const next = normalizePreset(preset);
		this.#pending = next;
		const currentLibrary = untrack(() => this.iconSet.library);
		if (next.iconLibrary !== currentLibrary) {
			const iconSet = await loadIconSet(next.iconLibrary);
			// A newer call may have finished first; only apply if still wanted.
			if (untrack(() => this.#pending) !== next) return;
			this.iconSet = iconSet;
		}
		if (untrack(() => this.#pending) === next) this.preset = next;
	}
}

export const [getTheme, setTheme] = createContext<ThemeState>();
