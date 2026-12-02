// Where Webflow sends people back after they approve (or refuse) the Webflow app. The code is
// swapped for a token only when the state matches the one this person was sent off with.
import { error, redirect } from '@sveltejs/kit';
import { isAdminRole } from '#lib/access.js';
import { audit } from '#lib/server/audit.js';
import { safeEqual } from '#lib/server/crypto.js';
import { publish } from '#lib/server/realtime.js';
import { appCredentials, storeGrant } from '#lib/server/webflow-app.js';
import { WebflowApiError } from '#lib/server/webflow/client.js';
import { callbackUrl, exchangeCode, OAUTH_COOKIE, OAuthError } from '#lib/server/webflow/oauth.js';
import { topics } from '#lib/realtime/protocol.js';
import type { RequestHandler } from './$types';

function back(result: Record<string, string | number>): never {
	const query = new URLSearchParams(
		Object.entries(result).map(([k, v]) => [k, String(v)])
	).toString();
	redirect(303, `/sites?${query}#webflow-app`);
}

export const GET: RequestHandler = async ({ locals, url, cookies }) => {
	const user = locals.user;
	if (!user) error(401, 'Sign in first, then connect the Webflow app again.');
	if (locals.viewAs) error(403, 'Exit the preview to connect the Webflow app.');
	if (!isAdminRole(user.role)) error(403, 'Only owners and admins can connect the Webflow app.');

	const saved = cookies.get(OAUTH_COOKIE) ?? '';
	cookies.delete(OAUTH_COOKIE, { path: '/oauth/webflow' });
	const [state, region, userId] = saved.split('.');
	const returned = url.searchParams.get('state') ?? '';
	if (!state || !returned || userId !== user.id || !(await safeEqual(state, returned))) {
		back({ app: 'error', reason: 'state' });
	}
	if (url.searchParams.get('error')) back({ app: 'denied' });
	const code = url.searchParams.get('code');
	if (!code) back({ app: 'error', reason: 'code' });
	const where = region === 'eu' ? 'eu' : 'us';
	const app = await appCredentials(locals.db, where);
	if (!app) back({ app: 'error', reason: 'credentials' });

	let result: Awaited<ReturnType<typeof storeGrant>>;
	try {
		const token = await exchangeCode({
			region: where,
			clientId: app.clientId,
			clientSecret: app.clientSecret,
			code,
			redirectUri: callbackUrl(url)
		});
		result = await storeGrant(locals.db, user.id, { region: where, clientId: app.clientId, token });
	} catch (e) {
		const reason =
			e instanceof OAuthError
				? e.code === 'invalid_client'
					? 'client'
					: e.code === 'unreachable'
						? 'unreachable'
						: 'exchange'
				: e instanceof WebflowApiError
					? 'token'
					: 'unknown';
		console.error(
			JSON.stringify({ event: 'webflow_app_callback_failed', reason, error: String(e) })
		);
		back({ app: 'error', reason });
	}
	await audit(locals.db, {
		actorUserId: user.id,
		action: 'webflow_app.authorize',
		target: result.id,
		data: {
			app: result.appName,
			by: result.authorizedBy?.email ?? null,
			sites: result.sites.map((s) => s.name),
			elsewhere: result.elsewhere
		}
	});
	await publish('deployment', [topics.sites], user.id);
	for (const s of result.sites) await publish(`site:${s.id}`, [topics.customCode(s.id)], user.id);
	back({
		app: 'connected',
		sites: result.sites.length,
		elsewhere: result.elsewhere,
		...(result.missingScopes.length ? { missing: result.missingScopes.join(' ') } : {})
	});
};
