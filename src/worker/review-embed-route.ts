// GET /api/review-embed/script: the review embed script a site adds once. The same for every
// site (it does nothing until a share link starts a review), so browsers may cache it for a while.
import { embedScript } from '../lib/review/embed-script';

export function handleReviewEmbed(request: Request): Response {
	const url = new URL(request.url);
	if (url.pathname !== '/api/review-embed/script' || request.method !== 'GET') {
		return new Response('Not found', { status: 404 });
	}
	return new Response(embedScript({ app: url.origin }), {
		headers: {
			'content-type': 'text/javascript; charset=utf-8',
			'cache-control': 'public, max-age=3600',
			'access-control-allow-origin': '*',
			'x-content-type-options': 'nosniff'
		}
	});
}
