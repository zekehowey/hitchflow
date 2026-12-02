// Signed, expiring tokens for the review canvas: they name a project and whether the viewer is
// a guest, and are the only credential the proxy accepts (the canvas iframe has no cookies).
// Worker-safe.
import { deriveHmacKey, fromBase64Url, toBase64Url } from '../crypto';
import { requireAppSecret } from '../secrets';

export interface CanvasClaims {
	/** Project id. */
	p: string;
	/** Expiry, epoch seconds. */
	e: number;
	/** Share link id, for guests. */
	l?: string;
}

let key: Promise<CryptoKey> | undefined;
const hmacKey = () => (key ??= deriveHmacKey(requireAppSecret(), 'review-canvas/v1'));

export async function signCanvasToken(projectId: string, ttlSeconds: number, linkId?: string) {
	const claims: CanvasClaims = {
		p: projectId,
		e: Math.floor(Date.now() / 1000) + ttlSeconds,
		...(linkId ? { l: linkId } : {})
	};
	const body = toBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
	const sig = await crypto.subtle.sign('HMAC', await hmacKey(), new TextEncoder().encode(body));
	return `${body}.${toBase64Url(sig).slice(0, 32)}`;
}

export async function verifyCanvasToken(
	token: string,
	now = Date.now()
): Promise<CanvasClaims | null> {
	const [body, sig] = token.split('.');
	if (!body || !sig) return null;
	const expected = toBase64Url(
		await crypto.subtle.sign('HMAC', await hmacKey(), new TextEncoder().encode(body))
	).slice(0, 32);
	if (expected.length !== sig.length) return null;
	let diff = 0;
	for (let i = 0; i < sig.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
	if (diff !== 0) return null;
	try {
		const claims = JSON.parse(new TextDecoder().decode(fromBase64Url(body))) as CanvasClaims;
		if (typeof claims.p !== 'string' || typeof claims.e !== 'number') return null;
		return claims.e * 1000 > now ? claims : null;
	} catch {
		return null;
	}
}

/** Hosts that must never be fetched: localhost, IP literals and private ranges. */
export function isPrivateHost(host: string): boolean {
	// "localhost." and "localhost" are the same host.
	const h = host.toLowerCase().replace(/:\d+$/, '').replace(/\.+$/, '');
	if (
		h === 'localhost' ||
		h.endsWith('.localhost') ||
		h.endsWith('.internal') ||
		h.endsWith('.local')
	)
		return true;
	if (/^\[?[0-9a-f:]+\]?$/i.test(h) && h.includes(':')) return true; // IPv6 literal
	// IPv4 in any form a URL accepts (127.0.0.1, 127.1, 0x7f.1, 2130706433): a numeric last label.
	return /(^|\.)(0x[0-9a-f]*|\d+)$/.test(h);
}

/** www.example.com and example.com count as the same site (Webflow redirects between them). */
export const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, '');
