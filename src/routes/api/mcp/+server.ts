// The MCP endpoint (Streamable HTTP, stateless) for coding agents and other tools. Requests carry a
// personal API token (Authorization: Bearer hfp_…), checked in hooks.server.ts; the token acts as
// its person, with their permissions.
import { json, type RequestHandler } from '@sveltejs/kit';
import { handleBody } from '#lib/server/mcp/protocol.js';
import { reviewServer } from '#lib/server/mcp/tools.js';

const MAX_BODY = 256 * 1024;

const refused = (status: number, message: string, headers: Record<string, string> = {}) =>
	json({ jsonrpc: '2.0', id: null, error: { code: -32000, message } }, { status, headers });

export const POST: RequestHandler = async ({ request, locals, url }) => {
	if (!locals.user || !locals.apiToken) {
		return refused(401, 'Send a personal API token: Authorization: Bearer hfp_…', {
			'WWW-Authenticate': `Bearer realm="${url.host}"`
		});
	}
	if (!(request.headers.get('content-type') ?? '').includes('application/json')) {
		return refused(415, 'Send JSON (Content-Type: application/json).');
	}
	const text = await request.text();
	if (text.length > MAX_BODY) return refused(413, 'The request is too large.');
	const answer = await handleBody(reviewServer(), text);
	if (!answer) return new Response(null, { status: 202 });
	return json(answer, { headers: { 'Cache-Control': 'no-store' } });
};

// No server-sent event stream and no sessions: everything is answered in the POST.
const notAllowed: RequestHandler = () =>
	new Response(null, { status: 405, headers: { Allow: 'POST' } });
export const GET = notAllowed;
export const DELETE = notAllowed;
