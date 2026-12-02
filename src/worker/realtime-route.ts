import { drizzle } from 'drizzle-orm/d1';
import * as schema from '../lib/server/db/schema';
import { lookupSession, tokenFromCookieHeader } from '../lib/server/auth/session';
import { verifyCanvasToken } from '../lib/server/review/tokens';
import { eq } from 'drizzle-orm';
import { resolveSiteAccess } from '../lib/server/permissions';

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
	if (
		scope !== 'deployment' &&
		!/^site:[A-Za-z0-9_-]{8,64}$/.test(scope) &&
		!/^review:[A-Za-z0-9_-]{8,64}$/.test(scope)
	) {
		return new Response('Unknown scope', { status: 400 });
	}

	const db = drizzle(env.DB, { schema });
	let identity: { id: string; name: string };

	if (scope.startsWith('review:')) {
		// Review rooms: the team (signed in, with Review on the site) or guests with a share link.
		const projectId = scope.slice('review:'.length);
		const project = await db
			.select({ siteId: schema.reviewProjects.siteId })
			.from(schema.reviewProjects)
			.where(eq(schema.reviewProjects.id, projectId))
			.get();
		if (!project) return new Response('Not found', { status: 404 });
		// Guests prove access with the canvas token the share link gave them, which is only
		// issued after the link's password (if any) was checked.
		const canvasToken = url.searchParams.get('canvas');
		if (canvasToken) {
			const claims = await verifyCanvasToken(canvasToken);
			if (!claims || claims.p !== projectId || !claims.l) {
				return new Response('This review link is not valid', { status: 403 });
			}
			const link = await db
				.select()
				.from(schema.reviewLinks)
				.where(eq(schema.reviewLinks.id, claims.l))
				.get();
			const valid =
				link &&
				link.projectId === projectId &&
				!link.revokedAt &&
				(!link.expiresAt || link.expiresAt.getTime() > Date.now());
			if (!valid) return new Response('This review link is not valid', { status: 403 });
			const guest = (url.searchParams.get('guest') ?? '').trim().slice(0, 80) || 'Guest';
			identity = { id: `guest:${link.id}:${guest}`, name: guest };
		} else {
			const token = tokenFromCookieHeader(request.headers.get('Cookie'));
			const session = token ? await lookupSession(db, token) : null;
			if (!session) return new Response('Sign in first', { status: 401 });
			const access = await resolveSiteAccess(db, session.row.user, project.siteId);
			if (!access?.policy.modules.review) return new Response('No access', { status: 403 });
			identity = { id: session.row.user.id, name: session.row.user.name };
		}
	} else {
		const token = tokenFromCookieHeader(request.headers.get('Cookie'));
		const session = token ? await lookupSession(db, token) : null;
		if (!session) return new Response('Sign in first', { status: 401 });
		const user = session.row.user;
		if (scope !== 'deployment') {
			const access = await resolveSiteAccess(db, user, scope.slice('site:'.length));
			if (!access) return new Response('No access to this site', { status: 403 });
		}
		identity = { id: user.id, name: user.name };
	}

	const hub = env.REALTIME_HUB.get(env.REALTIME_HUB.idFromName(scope));
	const headers = new Headers(request.headers);
	headers.set('x-hitchflow-user-id', identity.id);
	headers.set('x-hitchflow-user-name', encodeURIComponent(identity.name));
	return hub.fetch(new Request(request.url, { method: 'GET', headers }));
}
