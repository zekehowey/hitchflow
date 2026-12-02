// Review screenshots and attachments, for whoever holds a signed URL (see review/files.ts).
import { error } from '@sveltejs/kit';
import { env } from 'cloudflare:workers';
import { inlineType, verifyFileSignature } from '#lib/server/review/files.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params, url }) => {
	const key = params.key;
	if (!key.startsWith('review/') || key.includes('..')) error(404);
	const expires = Number(url.searchParams.get('e'));
	const sig = url.searchParams.get('s') ?? '';
	if (!(await verifyFileSignature(key, expires, sig))) error(403, 'This link has expired.');
	const object = await env.FILES.get(key);
	if (!object) error(404);
	const type = object.httpMetadata?.contentType ?? 'application/octet-stream';
	const name = object.customMetadata?.name ?? key.split('/').pop() ?? 'file';
	const disposition = inlineType(type) ? 'inline' : 'attachment';
	return new Response(object.body, {
		headers: {
			'content-type': type,
			'content-length': String(object.size),
			'content-disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(name)}`,
			'cache-control': `private, max-age=${Math.max(0, expires - Math.floor(Date.now() / 1000))}`,
			// Never run anything a file might contain as this site.
			'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
			'x-content-type-options': 'nosniff'
		}
	});
};
