// Webflow's OAuth code grant, for the optional Webflow app: the authorize address people are sent
// to, swapping the code Webflow sends back for a token, and revoking it. Worker-safe.
import { baseUrlOverride } from './access';
import type { WebflowRegion } from './types';

/**
 * What the app asks for, exactly the scopes to tick in the app's settings in Webflow (asking for
 * more than those makes Webflow refuse). Custom code needs an app's token; `authorized_user:read`
 * names who approved it; `sites:read` lists the sites a workspace-wide approval reaches.
 */
export const APP_SCOPES = [
	'sites:read',
	'custom_code:read',
	'custom_code:write',
	'authorized_user:read'
] as const;

const HOSTS: Record<WebflowRegion, { authorize: string; token: string; revoke: string }> = {
	us: {
		authorize: 'https://webflow.com/oauth/authorize',
		token: 'https://api.webflow.com/oauth/access_token',
		revoke: 'https://webflow.com/oauth/revoke_authorization'
	},
	eu: {
		authorize: 'https://eu.webflow.com/oauth/authorize',
		token: 'https://api.eu.webflow.com/oauth/access_token',
		revoke: 'https://eu.webflow.com/oauth/revoke_authorization'
	}
};

/** For local development and tests: the mock API serves the OAuth screens too. */
function endpoints(region: WebflowRegion) {
	const base = baseUrlOverride();
	if (!base) return HOSTS[region];
	const origin = new URL(base).origin;
	return {
		authorize: `${origin}/oauth/authorize`,
		token: `${origin}/oauth/access_token`,
		revoke: `${origin}/oauth/revoke_authorization`
	};
}

export function authorizeUrl(input: {
	region: WebflowRegion;
	clientId: string;
	redirectUri: string;
	state: string;
}): string {
	const url = new URL(endpoints(input.region).authorize);
	url.searchParams.set('response_type', 'code');
	url.searchParams.set('client_id', input.clientId);
	url.searchParams.set('redirect_uri', input.redirectUri);
	url.searchParams.set('scope', APP_SCOPES.join(' '));
	url.searchParams.set('state', input.state);
	// URLSearchParams writes spaces as "+"; Webflow's examples use %20.
	return url.toString().replace(/\+/g, '%20');
}

export class OAuthError extends Error {
	constructor(
		readonly code: string,
		message: string
	) {
		super(message);
		this.name = 'OAuthError';
	}
}

async function post(url: string, body: Record<string, string>) {
	let res: Response;
	try {
		res = await fetch(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			body: JSON.stringify(body)
		});
	} catch {
		throw new OAuthError('unreachable', 'Could not reach Webflow. Try again in a moment.');
	}
	const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
	if (!res.ok) {
		const code = typeof data.error === 'string' ? data.error : `http_${res.status}`;
		const message =
			typeof data.error_description === 'string'
				? data.error_description
				: typeof data.message === 'string'
					? data.message
					: `Webflow answered ${res.status}.`;
		throw new OAuthError(code, message);
	}
	return data;
}

/** Swaps the code Webflow sent to the callback for the app's token. */
export async function exchangeCode(input: {
	region: WebflowRegion;
	clientId: string;
	clientSecret: string;
	code: string;
	redirectUri: string;
}): Promise<string> {
	const data = await post(endpoints(input.region).token, {
		client_id: input.clientId,
		client_secret: input.clientSecret,
		code: input.code,
		grant_type: 'authorization_code',
		redirect_uri: input.redirectUri
	});
	if (typeof data.access_token !== 'string' || !data.access_token) {
		throw new OAuthError('no_token', 'Webflow did not send a token back.');
	}
	return data.access_token;
}

/** Revokes an app token, so the authorization disappears from the site's apps in Webflow. */
export async function revokeToken(input: {
	region: WebflowRegion;
	clientId: string;
	clientSecret: string;
	token: string;
}): Promise<void> {
	await post(endpoints(input.region).revoke, {
		client_id: input.clientId,
		client_secret: input.clientSecret,
		access_token: input.token
	});
}

/** Holds the OAuth state between sending someone to Webflow and their return. */
export const OAUTH_COOKIE = 'hf_webflow_oauth';

/** Where Webflow sends people back; it must match the app's redirect URI in Webflow. */
export const CALLBACK_PATH = '/oauth/webflow/callback';
export const callbackUrl = (url: URL) => `${url.origin}${CALLBACK_PATH}`;
