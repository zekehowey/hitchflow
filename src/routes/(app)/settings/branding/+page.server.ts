import { fail } from '@sveltejs/kit';
import { env } from 'cloudflare:workers';
import * as v from 'valibot';
import { BrandingInputSchema } from '#lib/branding.js';
import { saveBranding } from '#lib/server/branding.js';
import { requireAdmin } from '#lib/server/sites.js';
import { newId } from '#lib/server/crypto.js';
import { schema } from '#lib/server/db/index.js';
import { formText } from '#lib/server/forms.js';
import type { PresetConfig } from '#lib/theme/catalog.js';
import type { Actions, PageServerLoad } from './$types';

const MAX_LOGO_BYTES = 1024 * 1024;
const ALLOWED: Record<string, (b: Uint8Array) => boolean> = {
	'image/png': (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
	'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8,
	'image/webp': (b) => String.fromCharCode(...b.slice(8, 12)) === 'WEBP',
	'image/svg+xml': (b) => /<svg[\s>]/i.test(new TextDecoder().decode(b.slice(0, 2048)))
};

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals.user);
	return {};
};

export const actions: Actions = {
	save: async ({ request, locals }) => {
		requireAdmin(locals.user);
		let raw: unknown;
		try {
			raw = JSON.parse(formText(await request.formData(), 'branding'));
		} catch {
			return fail(400, { error: 'Could not read the settings.' });
		}
		const parsed = v.safeParse(BrandingInputSchema, raw);
		if (!parsed.success) return fail(400, { error: parsed.issues[0].message });
		const saved = await saveBranding(
			locals.db,
			{ ...parsed.output, preset: parsed.output.preset as PresetConfig },
			locals.user.id
		);
		await locals.db.insert(schema.auditLog).values({
			id: newId(),
			actorUserId: locals.user.id,
			action: 'branding.update',
			data: { productName: saved.productName }
		});
		return { saved: true };
	},

	upload: async ({ request, locals }) => {
		requireAdmin(locals.user);
		const form = await request.formData();
		const slot = formText(form, 'slot');
		const file = form.get('file');
		if (!['logoLight', 'logoDark', 'mark'].includes(slot))
			return fail(400, { error: 'Unknown logo slot.' });
		if (!(file instanceof File) || file.size === 0)
			return fail(400, { error: 'Choose an image file.' });
		if (file.size > MAX_LOGO_BYTES) return fail(400, { error: 'Logos must be 1 MB or smaller.' });
		const bytes = new Uint8Array(await file.arrayBuffer());
		const type = Object.keys(ALLOWED).find((t) => t === file.type && ALLOWED[t](bytes));
		if (!type) return fail(400, { error: 'Use a PNG, JPEG, WebP or SVG image.' });

		const id = newId();
		await env.FILES.put(`brand/${id}`, bytes, {
			httpMetadata: { contentType: type },
			customMetadata: { uploadedBy: locals.user.id, slot }
		});
		return { uploaded: { slot, id } };
	}
};
