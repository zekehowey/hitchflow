import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = ({ locals }) => ({
	branding: locals.branding,
	user: locals.user
});
