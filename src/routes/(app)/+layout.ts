import { redirect } from '@sveltejs/kit';
import type { LayoutLoad } from './$types';

// Runs in the browser, so it never blocks navigation on a server round trip.
export const load: LayoutLoad = async ({ parent, url }) => {
	const { user, viewAs } = await parent();
	if (!user) redirect(303, `/login?redirectTo=${encodeURIComponent(url.pathname + url.search)}`);
	return { user, viewAs };
};
