// Uploads for the review tool: a comment attachment, the screenshot taken when a thread was
// pinned, or (managers) an image or PDF to review. The team uploads signed in; guests send their
// share link token and canvas token.
import { error, json } from '@sveltejs/kit';
import { env } from 'cloudflare:workers';
import { and, eq, max } from 'drizzle-orm';
import { newId, sha256 } from '#lib/server/crypto.js';
import { schema } from '#lib/server/db/index.js';
import { formText } from '#lib/server/forms.js';
import { clientAddress } from '#lib/server/guard.js';
import { resolveSiteAccess } from '#lib/server/permissions.js';
import { publish } from '#lib/server/realtime.js';
import { audit } from '#lib/server/audit.js';
import { hit, limited } from '#lib/server/throttle.js';
import { verifyCanvasToken } from '#lib/server/review/tokens.js';
import {
	ATTACHMENT_TYPES,
	MAX_ATTACHMENT_BYTES,
	MAX_SHOT_BYTES,
	canvasFileKey,
	filePrefix,
	shotKey,
	signedFileUrl,
	sniffReviewFile
} from '#lib/server/review/files.js';
import { MAX_REVIEW_FILE_BYTES, reviewFilePath } from '#lib/review/types.js';
import { topics } from '#lib/realtime/protocol.js';
import type { RequestHandler } from './$types';

const ID = /^[A-Za-z0-9_-]{8,64}$/;
const SHOT_WINDOW_MS = 10 * 60_000;

/** A file name safe for a storage key and a download header. */
const safeName = (name: string) =>
	name
		.normalize('NFKC')
		.replace(/[^\w.\- ]+/g, '_')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(-120) || 'file';

export const POST: RequestHandler = async ({ request, locals }) => {
	const form = await request.formData();
	const projectId = formText(form, 'project');
	const given = formText(form, 'kind');
	const kind = given === 'shot' || given === 'canvas' ? given : 'file';
	if (!ID.test(projectId)) error(400, 'Unknown review.');
	const project = await locals.db
		.select()
		.from(schema.reviewProjects)
		.where(eq(schema.reviewProjects.id, projectId))
		.get();
	if (!project || project.archivedAt) error(404, 'This review is not open.');

	// Who is uploading: a guest with a working share link, or a team member with Review.
	let uploader: string;
	let canManage = false;
	const linkToken = formText(form, 'token');
	if (linkToken) {
		const link = await locals.db
			.select()
			.from(schema.reviewLinks)
			.where(eq(schema.reviewLinks.tokenHash, await sha256(linkToken)))
			.get();
		const claims = await verifyCanvasToken(formText(form, 'canvas'));
		const ok =
			link &&
			link.projectId === project.id &&
			!link.revokedAt &&
			(!link.expiresAt || link.expiresAt.getTime() > Date.now()) &&
			link.canComment &&
			!link.paused &&
			claims?.l === link.id &&
			claims.p === project.id;
		if (!ok) error(403, 'This review link cannot add files.');
		uploader = `link:${link.id}`;
	} else {
		if (!locals.user) error(401, 'Sign in first.');
		const access = await resolveSiteAccess(locals.db, locals.user, project.siteId);
		if (!access?.policy.modules.review) error(403, 'Your role does not include reviews.');
		uploader = locals.user.id;
		canManage = access.policy.people;
	}
	const throttle = `review-upload:${uploader}:${clientAddress() ?? 'unknown'}`;
	if (await limited(locals.db, throttle, 60)) error(429, 'Too many uploads. Wait a few minutes.');
	await hit(locals.db, throttle, 15 * 60_000);

	const file = form.get('file');
	if (!(file instanceof File) || file.size === 0) error(400, 'Choose a file.');

	if (kind === 'shot') {
		if (file.size > MAX_SHOT_BYTES) error(400, 'The screenshot is too large.');
		const bytes = new Uint8Array(await file.arrayBuffer());
		if (bytes[0] !== 0xff || bytes[1] !== 0xd8) error(400, 'Screenshots must be JPEG images.');
		const threadId = formText(form, 'thread');
		const thread = ID.test(threadId)
			? await locals.db
					.select()
					.from(schema.reviewThreads)
					.where(
						and(
							eq(schema.reviewThreads.id, threadId),
							eq(schema.reviewThreads.projectId, project.id)
						)
					)
					.get()
			: null;
		// Only right after pinning, once, and by someone who could have pinned it.
		const fresh = thread && Date.now() - thread.createdAt.getTime() < SHOT_WINDOW_MS;
		const own = linkToken
			? thread?.visibility === 'public' && !thread.authorUserId
			: thread?.authorUserId === uploader;
		if (!thread || !fresh || !own || thread.screenshotKey) {
			error(403, 'A screenshot can only be added right after pinning.');
		}
		const objectKey = shotKey(project.id, thread.id);
		await env.FILES.put(objectKey, bytes, {
			httpMetadata: { contentType: 'image/jpeg' },
			customMetadata: { uploadedBy: uploader }
		});
		await locals.db
			.update(schema.reviewThreads)
			.set({ screenshotKey: objectKey })
			.where(eq(schema.reviewThreads.id, thread.id));
		await publish(`review:${project.id}`, [topics.reviewThreads(project.id)]);
		return json({ ok: true });
	}

	if (kind === 'canvas') {
		if (!canManage) error(403, 'Only site managers and admins can add files to a review.');
		if (project.kind !== 'files') error(400, 'This review is of a website, not files.');
		if (file.size > MAX_REVIEW_FILE_BYTES) error(400, 'Files must be 30 MB or smaller.');
		const bytes = new Uint8Array(await file.arrayBuffer());
		const type = sniffReviewFile(bytes);
		if (!type) error(400, 'Add PNG, JPEG, GIF or WebP images, or PDFs.');
		const id = newId();
		const name = safeName(file.name);
		const objectKey = canvasFileKey(project.id, id, name);
		await env.FILES.put(objectKey, bytes, {
			httpMetadata: { contentType: type },
			customMetadata: { uploadedBy: uploader, name }
		});
		const last = await locals.db
			.select({ position: max(schema.reviewFiles.position) })
			.from(schema.reviewFiles)
			.where(eq(schema.reviewFiles.projectId, project.id))
			.get();
		await locals.db.insert(schema.reviewFiles).values({
			id,
			projectId: project.id,
			name,
			contentType: type,
			size: file.size,
			objectKey,
			position: (last?.position ?? -1) + 1,
			createdBy: uploader
		});
		await audit(locals.db, {
			actorUserId: uploader,
			action: 'review.file.add',
			siteId: project.siteId,
			target: project.id,
			data: { name }
		});
		await publish(`review:${project.id}`, [topics.reviewFiles(project.id)]);
		return json({
			id,
			name,
			type,
			size: file.size,
			path: reviewFilePath(id),
			url: await signedFileUrl(objectKey)
		});
	}

	if (file.size > MAX_ATTACHMENT_BYTES) error(400, 'Files must be 10 MB or smaller.');
	if (!ATTACHMENT_TYPES.has(file.type)) {
		error(400, 'Attach images, PDFs, videos, text, spreadsheets, documents or zip files.');
	}
	const name = safeName(file.name);
	const objectKey = `${filePrefix(project.id)}${newId()}/${name}`;
	// Buffered (at most 10 MB): R2 needs to know the length up front.
	await env.FILES.put(objectKey, await file.arrayBuffer(), {
		httpMetadata: { contentType: file.type },
		customMetadata: { uploadedBy: uploader, name }
	});
	return json({ key: objectKey, name, type: file.type, size: file.size });
};
