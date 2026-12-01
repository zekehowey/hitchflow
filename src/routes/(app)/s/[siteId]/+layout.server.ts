import { error } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ parent, params }) => {
	const { sites } = await parent();
	const site = sites.find((s) => s.id === params.siteId);
	if (!site) error(404, 'Site not found, or you do not have access to it.');
	return { site };
};
