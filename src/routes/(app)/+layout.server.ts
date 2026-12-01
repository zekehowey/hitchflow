import { redirect } from '@sveltejs/kit';
import { isAdmin, sitesForUser } from '#lib/server/sites.js';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals, url }) => {
	if (!locals.user)
		redirect(303, `/login?redirectTo=${encodeURIComponent(url.pathname + url.search)}`);
	return {
		user: locals.user,
		isAdmin: isAdmin(locals.user),
		sites: await sitesForUser(locals.db, locals.user)
	};
};
