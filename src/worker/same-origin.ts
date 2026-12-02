/** True when the request comes from a page on this app (an Origin of "null" or garbage is not). */
export function sameOrigin(request: Request, url = new URL(request.url)) {
	const origin = request.headers.get('Origin');
	if (!origin) return false;
	try {
		return new URL(origin).host === url.host;
	} catch {
		return false;
	}
}
