import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import * as schema from '../lib/server/db/schema';
import { lookupSession, tokenFromCookieHeader } from '../lib/server/auth/session';
import { sameOrigin } from './same-origin';
import { clientForSite } from '../lib/server/webflow/access';
import { WebflowApiError } from '../lib/server/webflow/client';
import {
	FONT_DISPLAYS,
	FONT_WEIGHTS,
	MAX_FONT_BYTES,
	fontFileName,
	fontFormat,
	replaceFontFile,
	uploadFont,
	type CustomFont,
	type FontDisplay
} from '../lib/server/webflow/fonts';
import { resolveSiteAccess } from '../lib/server/permissions';
import { audit } from '../lib/server/audit';
import { publish } from '../lib/server/realtime';
import { topics } from '../lib/realtime/protocol';

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const text = (form: FormData, key: string) => {
	const value = form.get(key);
	return typeof value === 'string' ? value.trim() : '';
};

/**
 * POST /api/fonts (multipart: siteId, file, and fontFamily, weight, italic, fontDisplay for a new
 * font, or fontId to replace a font's file). Runs in the Worker for Web Crypto's MD5.
 */
export async function handleFontUpload(request: Request, env: Env): Promise<Response> {
	if (request.method !== 'POST') return json(405, { message: 'Use POST.' });
	const url = new URL(request.url);
	if (!sameOrigin(request, url)) return json(403, { message: 'Cross-origin upload refused.' });

	const db = drizzle(env.DB, { schema });
	const token = tokenFromCookieHeader(request.headers.get('Cookie'), url);
	const session = token ? await lookupSession(db, token) : null;
	if (!session) return json(401, { message: 'Sign in first.' });
	const user = session.row.user;

	// Refuse oversized bodies before reading them (a little room for the other form fields).
	if (Number(request.headers.get('content-length') ?? 0) > MAX_FONT_BYTES + 64 * 1024) {
		return json(413, { message: 'Font files can be up to 10 MB.' });
	}
	const form = await request.formData().catch(() => null);
	const siteId = form ? text(form, 'siteId') : '';
	const file = form?.get('file');
	if (!form || !siteId || !(file instanceof File)) {
		return json(400, { message: 'Send siteId and a font file.' });
	}
	if (file.size > MAX_FONT_BYTES) return json(413, { message: 'Font files can be up to 10 MB.' });

	const site = await db.select().from(schema.sites).where(eq(schema.sites.id, siteId)).get();
	const access = site ? await resolveSiteAccess(db, user, siteId) : null;
	if (!site || !access) return json(404, { message: 'Site not found.' });
	if (!access.policy.settings) {
		return json(403, { message: 'Your role on this site cannot change its settings.' });
	}

	const bytes = new Uint8Array(await file.arrayBuffer());
	const format = fontFormat(bytes);
	if (!format) return json(400, { message: 'That file is not a WOFF2, WOFF, TTF or OTF font.' });
	const named = { name: fontFileName(file.name, format), bytes };

	const fontId = text(form, 'fontId');
	try {
		const client = await clientForSite(site);
		let font: CustomFont;
		if (fontId) {
			if (!/^[A-Za-z0-9_-]{1,64}$/.test(fontId)) return json(400, { message: 'Unknown font.' });
			const { customFont } = await client.request<{ customFont: CustomFont }>(
				'GET',
				`/sites/${encodeURIComponent(site.webflowSiteId)}/custom_fonts/${encodeURIComponent(fontId)}`
			);
			font = await replaceFontFile(client, site.webflowSiteId, customFont, named);
		} else {
			const fontFamily = text(form, 'fontFamily').slice(0, 100);
			const weight = Number(text(form, 'weight') || 400);
			const fontDisplay = (text(form, 'fontDisplay') || 'swap') as FontDisplay;
			if (!fontFamily) return json(400, { message: 'Give the font a family name.' });
			if (!(FONT_WEIGHTS as readonly number[]).includes(weight)) {
				return json(400, { message: 'Pick a weight from 100 to 900.' });
			}
			if (!FONT_DISPLAYS.includes(fontDisplay)) return json(400, { message: 'Unknown display.' });
			font = await uploadFont(client, site.webflowSiteId, named, {
				fontFamily,
				weight,
				italic: text(form, 'italic') === 'true',
				fontDisplay
			});
		}
		await audit(db, {
			actorUserId: user.id,
			action: fontId ? 'site.font.replace' : 'site.font.add',
			siteId,
			target: font.id,
			data: {
				fontFamily: font.fontFamily,
				weight: font.weight,
				italic: font.italic,
				file: named.name
			}
		});
		await publish(`site:${siteId}`, [topics.settings(siteId)], user.id);
		return json(200, { font });
	} catch (error) {
		if (error instanceof WebflowApiError) {
			const message = error.isForbidden
				? "This site's Webflow token can't change fonts. Reconnect it with the sites:write scope."
				: `Webflow said: ${error.message}`;
			return json(error.isForbidden ? 403 : 502, { message });
		}
		console.error(JSON.stringify({ event: 'font_upload_failed', siteId, error: String(error) }));
		return json(502, { message: error instanceof Error ? error.message : 'Upload failed.' });
	}
}
