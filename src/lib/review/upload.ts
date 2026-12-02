import type { ReviewAttachment, ReviewFile } from './types.js';

/** Who is uploading: the team (signed in) or a guest with their share link and canvas tokens. */
export type UploadAuth = { projectId: string; token?: string; canvas?: string };

async function send(auth: UploadAuth, fields: Record<string, string | Blob>) {
	const form = new FormData();
	form.set('project', auth.projectId);
	if (auth.token) form.set('token', auth.token);
	if (auth.canvas) form.set('canvas', auth.canvas);
	for (const [key, value] of Object.entries(fields)) form.set(key, value);
	const response = await fetch('/api/review-files', { method: 'POST', body: form });
	const body = (await response.json().catch(() => ({}))) as { message?: string };
	if (!response.ok) throw new Error(body.message ?? 'The upload failed. Try again.');
	return body;
}

export async function uploadAttachment(auth: UploadAuth, file: File): Promise<ReviewAttachment> {
	return (await send(auth, { kind: 'file', file })) as ReviewAttachment;
}

export async function uploadScreenshot(auth: UploadAuth, threadId: string, image: Blob) {
	await send(auth, {
		kind: 'shot',
		thread: threadId,
		file: new File([image], 'shot.jpg', { type: 'image/jpeg' })
	});
}

export const formatBytes = (n: number) =>
	n < 1024
		? `${n} B`
		: n < 1024 * 1024
			? `${Math.round(n / 1024)} KB`
			: `${(n / 1024 / 1024).toFixed(1)} MB`;

/** Adds an image or PDF to a `files` review (managers). */
export async function uploadReviewFile(projectId: string, file: File): Promise<ReviewFile> {
	return (await send({ projectId }, { kind: 'canvas', file })) as ReviewFile;
}
