import { error } from '@sveltejs/kit';
import { isAdminRole } from '#lib/access.js';
import type { LayoutLoad } from './$types';

// Admin-only screens. Every remote function behind them checks again on the server.
export const load: LayoutLoad = async ({ parent }) => {
	const { user } = await parent();
	if (!isAdminRole(user.role)) error(403, 'Only owners and admins can open this page.');
};
