import { loadIconSet } from '#lib/theme/theme-state.svelte.js';
import type { LayoutLoad } from './$types';

// The app renders in the browser: navigation is instant and each screen shows skeletons
// while its remote queries load. The server only sends a branded shell (hooks.server.ts).
export const ssr = false;

// Session and branding come from the root server load (once per visit, it does not depend
// on the URL so it never re-runs on navigation). The icon library's module loads with it.
export const load: LayoutLoad = async ({ data }) => ({
	...data,
	iconSet: await loadIconSet(data.branding.preset.iconLibrary)
});
