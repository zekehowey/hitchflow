import type { Handle, HandleServerError } from '@sveltejs/kit/hooks';
import { getBranding } from '#lib/server/branding.js';
import { getDb } from '#lib/server/db/index.js';
import { eq } from 'drizzle-orm';
import { json } from '@sveltejs/kit';
import { validateSession } from '#lib/server/auth/session.js';
import { schema } from '#lib/server/db/index.js';
import { isAdminRole } from '#lib/access.js';
import { themeHead } from '#lib/server/theme-head.js';
import { embedFrameAncestors, embedToken } from '#lib/server/review/embed.js';
import { authenticateToken, bearerToken } from '#lib/server/api-tokens.js';

export const handle: Handle = async ({ event, resolve }) => {
	const db = getDb();
	event.locals.db = db;
	event.locals.branding = await getBranding(db);
	event.locals.user = null;
	event.locals.viewAs = null;
	event.locals.sessionId = null;
	event.locals.apiToken = null;

	// The MCP endpoint takes personal API tokens only, never the session cookie, so a web page
	// can't make a signed-in browser call it.
	if (event.url.pathname === MCP_PATH) {
		const raw = bearerToken(event.request);
		if (raw && event.request.method === 'POST') {
			try {
				const check = await authenticateToken(db, raw);
				if (!check.ok) return tokenRefused(check.status, check.message, event.url);
				event.locals.user = check.user;
				event.locals.apiToken = check.token;
			} catch {
				return tokenRefused(401, 'This API token is not valid.', event.url);
			}
		}
		const response = await resolve(event);
		response.headers.set('X-Content-Type-Options', 'nosniff');
		response.headers.set('X-Frame-Options', 'DENY');
		return response;
	}

	try {
		const session = await validateSession(db, event.cookies, event.url);
		if (session) {
			event.locals.user = session.user;
			event.locals.sessionId = session.sessionId;
			if (session.viewAsUserId && isAdminRole(session.user.role)) {
				const target = await db
					.select({
						id: schema.users.id,
						email: schema.users.email,
						name: schema.users.name,
						role: schema.users.role,
						disabledAt: schema.users.disabledAt
					})
					.from(schema.users)
					.where(eq(schema.users.id, session.viewAsUserId))
					.get();
				if (target && !target.disabledAt) {
					const { disabledAt: _d, ...user } = target;
					event.locals.viewAs = { actor: session.user, sessionId: session.sessionId };
					event.locals.user = user;
				}
			}
		}
	} catch {
		// Schema not migrated yet: treat as signed out; the setup screen explains what to do.
	}

	// "View as" is a read-only preview: refuse every change except leaving it or signing out.
	if (
		event.locals.viewAs &&
		!['GET', 'HEAD', 'OPTIONS'].includes(event.request.method) &&
		event.url.pathname !== '/api/view-as' &&
		event.url.pathname !== '/logout'
	) {
		const message = `You are viewing as ${event.locals.user!.name}. Exit the preview to make changes.`;
		// Shaped like a remote function error, so commands surface the message as-is.
		return json({ type: 'error', error: { message }, message }, { status: 403 });
	}

	const { head, htmlAttrs } = themeHead(event.locals.branding);

	const response = await resolve(event, {
		transformPageChunk: ({ html }) =>
			// Replacer functions: "$&" and the like in branding text must stay literal.
			html.replace('%hitchflow.htmlattrs%', () => htmlAttrs).replace('%hitchflow.head%', () => head)
	});

	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
	if (event.url.protocol === 'https:') {
		response.headers.set('Strict-Transport-Security', 'max-age=31536000');
	}
	// The review embed panel is framed by the site under review (and only by its hosts).
	const embed = embedToken(event.url.pathname);
	if (embed && event.request.method === 'GET') {
		try {
			response.headers.set('Content-Security-Policy', await embedFrameAncestors(db, embed));
		} catch {
			response.headers.set('X-Frame-Options', 'DENY');
		}
	} else if (!response.headers.has('X-Frame-Options')) {
		response.headers.set('X-Frame-Options', 'DENY');
	}
	// No <base> pointing elsewhere and no plugins, whatever ends up in a page.
	const csp = response.headers.get('Content-Security-Policy');
	response.headers.set(
		'Content-Security-Policy',
		csp ? `${csp}; base-uri 'self'; object-src 'none'` : "base-uri 'self'; object-src 'none'"
	);
	return response;
};

const MCP_PATH = '/api/mcp';

function tokenRefused(status: 401 | 429, message: string, url: URL) {
	return json(
		{ jsonrpc: '2.0', id: null, error: { code: -32001, message } },
		{
			status,
			headers:
				status === 401
					? { 'WWW-Authenticate': `Bearer realm="${url.host}", error="invalid_token"` }
					: { 'Retry-After': '60' }
		}
	);
}

/** Unexpected errors go to the Worker's logs (Cloudflare dashboard → Workers → Logs). */
export const handleError: HandleServerError = (caught) => {
	const { kind, event } = caught;
	// Remote function input that failed its schema: say what was wrong, not just "Bad Request".
	if (kind === 'validation') {
		const message = caught.issues.find((issue) => issue.message)?.message;
		return message ? { message } : undefined;
	}
	if (kind !== 'unknown') return;
	const { error } = caught;
	console.error(
		JSON.stringify({
			event: 'unhandled_error',
			method: event.request.method,
			path: event.url.pathname,
			error:
				error instanceof Error
					? { name: error.name, message: error.message, stack: error.stack }
					: String(error)
		})
	);
};
