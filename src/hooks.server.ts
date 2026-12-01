import type { Handle } from '@sveltejs/kit/hooks';
import { getBranding } from '#lib/server/branding.js';
import { getDb } from '#lib/server/db/index.js';
import { validateSession } from '#lib/server/auth/session.js';
import { htmlAttributes } from '#lib/theme/catalog.js';

const escapeAttr = (value: string) =>
	value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

export const handle: Handle = async ({ event, resolve }) => {
	const db = getDb();
	event.locals.db = db;
	event.locals.branding = await getBranding(db);
	event.locals.user = null;
	try {
		event.locals.user = await validateSession(db, event.cookies, event.url);
	} catch {
		// Schema not migrated yet: treat as signed out; the setup screen explains what to do.
	}

	const attrs = Object.entries(htmlAttributes(event.locals.branding.preset))
		.map(([k, v]) => `${k}="${escapeAttr(v)}"`)
		.join(' ');

	const response = await resolve(event, {
		transformPageChunk: ({ html }) => html.replace('%hitchflow.htmlattrs%', attrs)
	});

	response.headers.set('X-Content-Type-Options', 'nosniff');
	response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
	if (!response.headers.has('X-Frame-Options')) response.headers.set('X-Frame-Options', 'DENY');
	return response;
};
