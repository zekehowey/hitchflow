// Review screenshots and attachments live in R2 under review/<projectId>/. They are served by
// /api/review-files/<key> to whoever holds a signed URL, which only the review's functions hand
// out (to the team, and to guests for threads they can see).
import { deriveHmacKey, toBase64Url } from '../crypto';
import { requireAppSecret } from '../secrets';

let key: Promise<CryptoKey> | undefined;
const hmacKey = () => (key ??= deriveHmacKey(requireAppSecret(), 'review-files/v1'));

const WINDOW = 12 * 60 * 60;

async function signature(objectKey: string, expires: number) {
	const sig = await crypto.subtle.sign(
		'HMAC',
		await hmacKey(),
		new TextEncoder().encode(`${objectKey}\n${expires}`)
	);
	return toBase64Url(sig).slice(0, 32);
}

/**
 * A URL for an object, valid 12 to 24 hours. The expiry is rounded to a 12-hour boundary so the
 * URL stays the same between refreshes and the browser can cache the file.
 */
export async function signedFileUrl(objectKey: string, now = Date.now()) {
	const expires = (Math.floor(now / 1000 / WINDOW) + 2) * WINDOW;
	const path = objectKey.split('/').map(encodeURIComponent).join('/');
	return `/api/review-files/${path}?e=${expires}&s=${await signature(objectKey, expires)}`;
}

export async function verifyFileSignature(
	objectKey: string,
	expires: number,
	sig: string,
	now = Date.now()
) {
	if (!Number.isFinite(expires) || expires * 1000 < now) return false;
	const expected = await signature(objectKey, expires);
	if (expected.length !== sig.length) return false;
	let diff = 0;
	for (let i = 0; i < sig.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
	return diff === 0;
}

export const shotKey = (projectId: string, threadId: string) =>
	`review/${projectId}/shots/${threadId}.jpg`;
export const filePrefix = (projectId: string) => `review/${projectId}/files/`;

/** Types people may attach. Anything that is not an image, video or PDF downloads as a file. */
export const ATTACHMENT_TYPES = new Set([
	'image/png',
	'image/jpeg',
	'image/gif',
	'image/webp',
	'application/pdf',
	'text/plain',
	'text/csv',
	'application/zip',
	'application/msword',
	'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	'application/vnd.ms-excel',
	'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	'application/vnd.openxmlformats-officedocument.presentationml.presentation',
	'video/mp4',
	'video/quicktime',
	'video/webm'
]);
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_SHOT_BYTES = 3 * 1024 * 1024;

/** Shown inline (images, video, PDF); everything else downloads. */
export const inlineType = (type: string) =>
	type.startsWith('image/') || type.startsWith('video/') || type === 'application/pdf';
