// WebCrypto helpers. These run both in workerd (production) and Node (vite dev).

const encoder = new TextEncoder();

export function toBase64Url(bytes: ArrayBuffer | Uint8Array): string {
	const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	let binary = '';
	for (const b of view) binary += String.fromCharCode(b);
	return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
	const base64 = value.replaceAll('-', '+').replaceAll('_', '/');
	const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
	return out;
}

export function randomToken(bytes = 32): string {
	return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/**
 * URL-safe id: 6 bytes of time plus 10 random bytes. The bytes sort by time; the text doesn't
 * (base64url's alphabet isn't in ASCII order), so nothing should order rows by id.
 */
export function newId(): string {
	const bytes = new Uint8Array(16);
	const now = Date.now();
	for (let i = 5; i >= 0; i--) bytes[5 - i] = Math.floor(now / 256 ** i) % 256;
	bytes.set(crypto.getRandomValues(new Uint8Array(10)), 6);
	return toBase64Url(bytes);
}

export async function sha256(value: string | Uint8Array<ArrayBuffer>): Promise<string> {
	const data = typeof value === 'string' ? encoder.encode(value) : value;
	return toBase64Url(await crypto.subtle.digest('SHA-256', data));
}

/** Constant-time comparison of two strings, via their SHA-256 digests (equal length). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
	const [da, db] = await Promise.all([
		crypto.subtle.digest('SHA-256', encoder.encode(a)),
		crypto.subtle.digest('SHA-256', encoder.encode(b))
	]);
	const x = new Uint8Array(da);
	const y = new Uint8Array(db);
	let diff = 0;
	for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
	return diff === 0;
}

/** Derives a purpose-specific key from APP_SECRET so one secret never serves two uses. */
async function deriveBytes(secret: string, label: string, length = 32): Promise<ArrayBuffer> {
	const base = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, [
		'deriveBits'
	]);
	return crypto.subtle.deriveBits(
		{
			name: 'HKDF',
			hash: 'SHA-256',
			salt: encoder.encode('hitchflow'),
			info: encoder.encode(label)
		},
		base,
		length * 8
	);
}

/** An HMAC-SHA-256 key derived from the app secret, for signed tokens. */
export async function deriveHmacKey(secret: string, label: string): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		'raw',
		await deriveBytes(secret, label),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign', 'verify']
	);
}

export async function deriveAesKey(secret: string, label: string): Promise<CryptoKey> {
	return crypto.subtle.importKey('raw', await deriveBytes(secret, label), 'AES-GCM', false, [
		'encrypt',
		'decrypt'
	]);
}

export async function derivePepper(secret: string, label: string): Promise<string> {
	return toBase64Url(await deriveBytes(secret, label));
}

/** AES-256-GCM. Output: `v1.<iv>.<ciphertext>` in base64url. */
export async function encryptString(key: CryptoKey, plaintext: string): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(plaintext));
	return `v1.${toBase64Url(iv)}.${toBase64Url(ct)}`;
}

export async function decryptString(key: CryptoKey, payload: string): Promise<string> {
	const [version, iv, ct] = payload.split('.');
	if (version !== 'v1' || !iv || !ct) throw new Error('Unrecognised ciphertext format');
	const pt = await crypto.subtle.decrypt(
		{ name: 'AES-GCM', iv: fromBase64Url(iv) },
		key,
		fromBase64Url(ct)
	);
	return new TextDecoder().decode(pt);
}
