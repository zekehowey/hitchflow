import { loadIconSet } from '#lib/theme/theme-state.svelte.js';
import type { LayoutLoad } from './$types';

// The icon library is part of the branding, so its module is loaded before the first render
// (on the server and again during hydration) and icons never flash in.
export const load: LayoutLoad = async ({ data }) => ({
	...data,
	iconSet: await loadIconSet(data.branding.preset.iconLibrary)
});
