import { fromBase64Url, safeEqual, toBase64Url } from '../crypto';

/**
 * PBKDF2-HMAC-SHA256 via WebCrypto. Cloudflare's production runtime rejects more than 100,000
 * iterations (local workerd does not), so that is the maximum. A pepper derived from
 * APP_SECRET is mixed in, so a leaked database alone is not enough to attack the hashes
 * offline. The iteration count is stored with each hash, so it can change later and old
 * hashes still verify.
 */
export const PBKDF2_ITERATIONS = 100_000;

async function derive(
	password: string,
	pepper: string,
	salt: Uint8Array<ArrayBuffer>,
	iterations: number
) {
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(`${password}\u0000${pepper}`),
		'PBKDF2',
		false,
		['deriveBits']
	);
	return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
}

export async function hashPassword(
	password: string,
	pepper: string,
	iterations = PBKDF2_ITERATIONS
) {
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const hash = await derive(password, pepper, salt, iterations);
	return `pbkdf2-sha256$${iterations}$${toBase64Url(salt)}$${toBase64Url(hash)}`;
}

export async function verifyPassword(password: string, pepper: string, stored: string) {
	const [scheme, iter, salt, hash] = stored.split('$');
	if (scheme !== 'pbkdf2-sha256' || !iter || !salt || !hash) return false;
	const actual = await derive(password, pepper, fromBase64Url(salt), Number(iter));
	return safeEqual(toBase64Url(actual), hash);
}

export function passwordProblem(password: string): string | null {
	if (password.length < 12) return 'Use at least 12 characters.';
	if (password.length > 256) return 'Use at most 256 characters.';
	return null;
}
