import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ parent }) => {
	const { sites } = await parent();
	if (sites.length > 0) redirect(303, `/s/${sites[0].id}`);
	return {};
};
