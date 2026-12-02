// Sends an owner or admin to Webflow to approve the Webflow app (custom code). A random state,
// tied to them in a short-lived cookie, comes back with the code so the callback knows the answer
// is to their request.
import { error, redirect } from '@sveltejs/kit';
import { isAdminRole } from '#lib/access.js';
import { randomToken } from '#lib/server/crypto.js';
import { appCredentials } from '#lib/server/webflow-app.js';
import { authorizeUrl, callbackUrl, OAUTH_COOKIE } from '#lib/server/webflow/oauth.js';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ locals, request, url, cookies }) => {
	if (request.headers.get('origin') !== url.origin) error(403, 'Cross-origin request refused.');
	const user = locals.user;
	if (!user) error(401, 'Sign in first.');
	if (!isAdminRole(user.role)) error(403, 'Only owners and admins can connect the Webflow app.');
	const form = await request.formData();
	const region = form.get('region') === 'eu' ? 'eu' : 'us';
	const app = await appCredentials(locals.db, region);
	if (!app) error(400, 'Save the Webflow app’s client ID and secret first.');
	const state = randomToken(24);
	cookies.set(OAUTH_COOKIE, `${state}.${region}.${user.id}`, {
		path: '/oauth/webflow',
		httpOnly: true,
		secure: url.protocol === 'https:',
		sameSite: 'lax',
		maxAge: 600
	});
	const to = authorizeUrl({ region, clientId: app.clientId, redirectUri: callbackUrl(url), state });
	// Webflow's authorize screen (or the mock's, in development) is the only place this goes.
	redirect(303, to, { external: [new URL(to).origin] });
};
