// File uploads for Webflow forms on any plan: what may be uploaded, from where, and the signed
// tokens that let the browser upload one file and let people download it later.
import { deriveHmacKey, toBase64Url } from '../crypto';
import { requireAppSecret } from '../secrets';
import type { schema } from '../db';

export const KINDS = {
	image: {
		label: 'Images',
		types: ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/heic', 'image/heif']
	},
	pdf: { label: 'PDFs', types: ['application/pdf'] },
	document: {
		label: 'Documents and spreadsheets',
		types: [
			'application/msword',
			'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
			'application/vnd.ms-excel',
			'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
			'application/vnd.ms-powerpoint',
			'application/vnd.openxmlformats-officedocument.presentationml.presentation',
			'application/vnd.oasis.opendocument.text',
			'application/vnd.oasis.opendocument.spreadsheet',
			'application/rtf',
			'text/plain',
			'text/csv'
		]
	},
	archive: { label: 'Zip archives', types: ['application/zip', 'application/x-zip-compressed'] },
	audio: {
		label: 'Audio',
		types: ['audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/x-wav', 'audio/x-m4a']
	},
	video: { label: 'Video', types: ['video/mp4', 'video/quicktime', 'video/webm'] }
} as const;
export type Kind = keyof typeof KINDS;
export const ALL_KINDS = Object.keys(KINDS) as Kind[];
export const DEFAULT_KINDS: Kind[] = ['image', 'pdf', 'document'];
/** Hard limit, whatever the settings say. */
export const MAX_MB = 25;

export function kindOfType(type: string): Kind | null {
	for (const [kind, def] of Object.entries(KINDS)) {
		if ((def.types as readonly string[]).includes(type)) return kind as Kind;
	}
	return null;
}

const ascii = (bytes: Uint8Array, from: number, length: number) =>
	String.fromCharCode(...bytes.slice(from, from + length));

/**
 * Checks a file's first bytes match its declared type, so a script renamed .pdf is refused.
 * Plain text and CSV must not contain NUL bytes.
 */
export function signatureMatches(type: string, bytes: Uint8Array): boolean {
	const b = bytes;
	switch (type) {
		case 'image/jpeg':
			return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
		case 'image/png':
			return ascii(b, 1, 3) === 'PNG';
		case 'image/gif':
			return ascii(b, 0, 4) === 'GIF8';
		case 'image/webp':
			return ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP';
		case 'image/heic':
		case 'image/heif':
			return ascii(b, 4, 4) === 'ftyp' && /^(heic|heix|hevc|mif1|msf1|heif)$/.test(ascii(b, 8, 4));
		case 'application/pdf':
			return ascii(b, 0, 5) === '%PDF-';
		case 'application/zip':
		case 'application/x-zip-compressed':
		case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
		case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
		case 'application/vnd.openxmlformats-officedocument.presentationml.presentation':
		case 'application/vnd.oasis.opendocument.text':
		case 'application/vnd.oasis.opendocument.spreadsheet':
			return b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05);
		case 'application/msword':
		case 'application/vnd.ms-excel':
		case 'application/vnd.ms-powerpoint':
			return b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;
		case 'application/rtf':
			return ascii(b, 0, 5) === '{\\rtf';
		case 'text/plain':
		case 'text/csv':
			return !b.slice(0, 4096).includes(0);
		case 'audio/mpeg':
			return ascii(b, 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
		case 'audio/wav':
		case 'audio/x-wav':
			return ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WAVE';
		case 'audio/mp4':
		case 'audio/x-m4a':
		case 'video/mp4':
		case 'video/quicktime':
			return ascii(b, 4, 4) === 'ftyp' || ascii(b, 4, 4) === 'moov' || ascii(b, 4, 4) === 'wide';
		case 'video/webm':
			return b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
		default:
			return false;
	}
}

/** The limits for one form: the site's, made stricter by the form's own. */
export function limitsFor(settings: schema.FormUploadSettings, formName: string | null) {
	const own = (formName && settings.perForm[formName]) || {};
	const siteKinds = settings.kinds.filter((k): k is Kind => k in KINDS);
	const kinds = own.kinds?.length ? siteKinds.filter((k) => own.kinds!.includes(k)) : siteKinds;
	const maxMb = Math.min(MAX_MB, settings.maxMb, own.maxMb ?? MAX_MB);
	return { kinds, maxBytes: maxMb * 1024 * 1024, maxMb };
}

/** A name safe for storage keys and download headers. */
export const safeFileName = (name: string) =>
	name
		.normalize('NFKC')
		.replace(/[^\w.\- ()]+/g, '_')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(-120) || 'file';

export const r2Key = (siteId: string, id: string) => `form-uploads/${siteId}/${id}`;

// ---- signed tokens: one to upload a file (short-lived), one to download it (no expiry)

let uploadKey: Promise<CryptoKey> | undefined;
let downloadKey: Promise<CryptoKey> | undefined;

async function sign(key: Promise<CryptoKey>, message: string) {
	const sig = await crypto.subtle.sign('HMAC', await key, new TextEncoder().encode(message));
	return toBase64Url(sig).slice(0, 32);
}
function same(a: string, b: string) {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

/** Lets the browser that asked upload this one file, for 15 minutes. */
export async function uploadToken(id: string, now = Date.now()) {
	uploadKey ??= deriveHmacKey(requireAppSecret(), 'form-upload/v1');
	const expires = Math.floor(now / 1000) + 15 * 60;
	return `${expires}.${await sign(uploadKey, `${id}\n${expires}`)}`;
}

export async function checkUploadToken(id: string, token: string, now = Date.now()) {
	uploadKey ??= deriveHmacKey(requireAppSecret(), 'form-upload/v1');
	const [expires, sig] = token.split('.');
	if (!expires || !sig || Number(expires) * 1000 < now) return false;
	return same(await sign(uploadKey, `${id}\n${expires}`), sig);
}

/** The signature in a file's download link: unguessable, and it never expires. */
export async function downloadSignature(id: string) {
	downloadKey ??= deriveHmacKey(requireAppSecret(), 'form-download/v1');
	return sign(downloadKey, id);
}

export async function checkDownloadSignature(id: string, sig: string) {
	return same(await downloadSignature(id), sig);
}

export async function fileUrl(origin: string, publicKey: string, id: string, name: string) {
	return `${origin}/api/form-uploads/${publicKey}/f/${id}/${encodeURIComponent(name)}?s=${await downloadSignature(id)}`;
}

export { uploadIdsIn } from '../../forms/links';

/** Page origins allowed to upload: the site's domains and any extras in the settings. */
export function allowedOrigins(
	site: schema.Site,
	settings: schema.FormUploadSettings,
	allowLocal: boolean
) {
	const origins = new Set<string>();
	if (site.shortName) origins.add(`https://${site.shortName}.webflow.io`);
	for (const d of site.domainsCache ?? []) {
		const host = d.url.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
		origins.add(`https://${host}`);
		origins.add(`https://${host.startsWith('www.') ? host.slice(4) : `www.${host}`}`);
	}
	for (const o of settings.extraOrigins) origins.add(o.replace(/\/$/, ''));
	return (origin: string | null) => {
		if (!origin) return false;
		if (origins.has(origin)) return true;
		return allowLocal && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
	};
}
