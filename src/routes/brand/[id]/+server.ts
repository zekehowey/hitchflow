import { error } from '@sveltejs/kit';
import { env } from 'cloudflare:workers';
import type { RequestHandler } from './$types';

// Public: logos appear on the sign-in page. Ids are random and never reused, so responses
// are cached for a year. SVGs are sandboxed so a script inside one can never run as this site.
export const GET: RequestHandler = async ({ params }) => {
	if (!/^[A-Za-z0-9_-]{8,64}$/.test(params.id)) error(404);
	const object = await env.FILES.get(`brand/${params.id}`);
	if (!object) error(404);
	return new Response(object.body, {
		headers: {
			'content-type': object.httpMetadata?.contentType ?? 'application/octet-stream',
			'cache-control': 'public, max-age=31536000, immutable',
			'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
			'x-content-type-options': 'nosniff'
		}
	});
};
