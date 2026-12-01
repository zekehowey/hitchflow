import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import * as schema from '../lib/server/db/schema';
import { lookupSession, tokenFromCookieHeader } from '../lib/server/auth/session';

/**
 * GET /api/realtime?scope=deployment|site:<id> with a WebSocket upgrade.
 *
 * Runs in the Worker (not SvelteKit) because WebSocket upgrades go straight to a Durable
 * Object. Checks the Origin (so other sites cannot open sockets with the user's cookie), the
 * session, and, for a site scope, that the person can open that site.
 */
export async function handleRealtime(request: Request, env: Env): Promise<Response> {
	if (request.headers.get('Upgrade') !== 'websocket') {
		return new Response('Expected a WebSocket upgrade', { status: 426 });
	}
	const url = new URL(request.url);
	const origin = request.headers.get('Origin');
	if (!origin || new URL(origin).host !== url.host) {
		return new Response('Cross-origin WebSocket refused', { status: 403 });
	}

	const scope = url.searchParams.get('scope') ?? '';
	if (scope !== 'deployment' && !/^site:[A-Za-z0-9_-]{8,64}$/.test(scope)) {
		return new Response('Unknown scope', { status: 400 });
	}

	const db = drizzle(env.DB, { schema });
	const token = tokenFromCookieHeader(request.headers.get('Cookie'));
	const session = token ? await lookupSession(db, token) : null;
	if (!session) return new Response('Sign in first', { status: 401 });
	const user = session.row.user;

	if (scope !== 'deployment' && user.role === 'member') {
		const siteId = scope.slice('site:'.length);
		const membership = await db
			.select({ role: schema.siteMembers.role })
			.from(schema.siteMembers)
			.where(and(eq(schema.siteMembers.siteId, siteId), eq(schema.siteMembers.userId, user.id)))
			.get();
		if (!membership) return new Response('No access to this site', { status: 403 });
	}

	const hub = env.REALTIME_HUB.get(env.REALTIME_HUB.idFromName(scope));
	const headers = new Headers(request.headers);
	headers.set('x-hitchflow-user-id', user.id);
	headers.set('x-hitchflow-user-name', encodeURIComponent(user.name));
	return hub.fetch(new Request(request.url, { method: 'GET', headers }));
}
