import { error, json } from '@sveltejs/kit';
import { env } from 'cloudflare:workers';
import { isAdminRole } from '#lib/access.js';
import { newId } from '#lib/server/crypto.js';
import { formText } from '#lib/server/forms.js';
import type { RequestHandler } from './$types';

const MAX_LOGO_BYTES = 1024 * 1024;
const ALLOWED: Record<string, (b: Uint8Array) => boolean> = {
	'image/png': (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
	'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8,
	'image/webp': (b) => String.fromCharCode(...b.slice(8, 12)) === 'WEBP',
	'image/svg+xml': (b) => /<svg[\s>]/i.test(new TextDecoder().decode(b.slice(0, 2048)))
};

/** Uploads a logo to R2. Returns its id; branding is saved separately. */
export const POST: RequestHandler = async ({ request, locals }) => {
	if (!isAdminRole(locals.user?.role)) error(403, 'Only owners and admins can upload logos.');
	const form = await request.formData();
	const slot = formText(form, 'slot');
	const file = form.get('file');
	if (!['logoLight', 'logoDark', 'mark'].includes(slot)) error(400, 'Unknown logo slot.');
	if (!(file instanceof File) || file.size === 0) error(400, 'Choose an image file.');
	if (file.size > MAX_LOGO_BYTES) error(400, 'Logos must be 1 MB or smaller.');
	const bytes = new Uint8Array(await file.arrayBuffer());
	const type = Object.keys(ALLOWED).find((t) => t === file.type && ALLOWED[t](bytes));
	if (!type) error(400, 'Use a PNG, JPEG, WebP or SVG image.');
	const id = newId();
	await env.FILES.put(`brand/${id}`, bytes, {
		httpMetadata: { contentType: type },
		customMetadata: { uploadedBy: locals.user!.id, slot }
	});
	return json({ id });
};
