import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = ({ locals }) => ({
	branding: locals.branding,
	user: locals.user,
	viewAs: locals.viewAs ? { actorName: locals.viewAs.actor.name } : null
});
