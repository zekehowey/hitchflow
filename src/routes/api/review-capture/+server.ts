// The screenshot library the review agent loads inside the canvas (modern-screenshot, MIT).
import source from 'modern-screenshot/dist/index.js?raw';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = () =>
	new Response(source, {
		headers: {
			'content-type': 'text/javascript; charset=utf-8',
			'cache-control': 'public, max-age=86400',
			// Loaded by the sandboxed canvas, which has an opaque origin.
			'access-control-allow-origin': '*',
			'cross-origin-resource-policy': 'cross-origin'
		}
	});
