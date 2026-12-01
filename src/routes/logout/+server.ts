import { redirect } from '@sveltejs/kit';
import { destroySession } from '#lib/server/auth/session.js';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ locals, cookies, url }) => {
	await destroySession(locals.db, cookies, url);
	redirect(303, '/login');
};
