// Public endpoints for form file uploads, called from the customer's website (cross-origin):
//   GET  /api/form-uploads/<key>/script          the script for the site
//   POST /api/form-uploads/<key>/sign            ask to upload one file → upload URL and token
//   PUT  /api/form-uploads/<key>/put/<id>?t=…    the file's bytes
//   POST /api/form-uploads/<key>/confirm         the form was submitted with these files
//   GET  /api/form-uploads/<key>/f/<id>/<name>?s= download (signed link)
// Served by the Worker, not SvelteKit: the confirm beacon is a cross-origin text/plain POST,
// which SvelteKit's CSRF check would refuse.
import { and, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import * as schema from '../lib/server/db/schema';
import { newId, sha256 } from '../lib/server/crypto';
import { hit } from '../lib/server/throttle';
import { readCapped, readCappedText } from '../lib/server/body';
import { publish } from '../lib/server/realtime';
import { topics } from '../lib/realtime/protocol';
import { uploadScript } from '../lib/forms/upload-script';
import {
	KINDS,
	allowedOrigins,
	checkDownloadSignature,
	checkUploadToken,
	fileUrl,
	kindOfType,
	limitsFor,
	r2Key,
	safeFileName,
	signatureMatches,
	uploadToken
} from '../lib/server/forms/uploads';

const PREFIX = '/api/form-uploads/';
const json = (status: number, body: unknown, headers: HeadersInit = {}) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json', ...Object.fromEntries(new Headers(headers)) }
	});

/** Settings' extras: Turnstile keys and whether local pages may upload (development). */
const envVar = (env: Env, name: string) =>
	(env as unknown as Record<string, string | undefined>)[name];

async function verifyTurnstile(env: Env, token: unknown, ip: string | null) {
	const secret = envVar(env, 'TURNSTILE_SECRET_KEY');
	if (!secret) return true;
	if (typeof token !== 'string' || !token) return false;
	const form = new FormData();
	form.set('secret', secret);
	form.set('response', token);
	if (ip) form.set('remoteip', ip);
	try {
		const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
			method: 'POST',
			body: form
		});
		return (await r.json<{ success?: boolean }>()).success === true;
	} catch {
		return false;
	}
}

export async function handleFormUploads(request: Request, env: Env): Promise<Response> {
	const url = new URL(request.url);
	const [key, action, id] = url.pathname.slice(PREFIX.length).split('/');
	if (!key || !/^[\w-]{8,64}$/.test(key)) return json(404, { message: 'Not found.' });
	const db = drizzle(env.DB, { schema });
	const settings = await db
		.select()
		.from(schema.formUploadSettings)
		.where(eq(schema.formUploadSettings.publicKey, key))
		.get();
	const site = settings
		? await db.select().from(schema.sites).where(eq(schema.sites.id, settings.siteId)).get()
		: null;
	if (!settings || !site) return json(404, { message: 'Not found.' });

	// Downloads: anyone with the signed link (the link is the secret), even if uploads are off.
	if (action === 'f' && id && request.method === 'GET') {
		const sig = url.searchParams.get('s') ?? '';
		if (!(await checkDownloadSignature(id, sig)))
			return json(403, { message: 'This link is not valid.' });
		const row = await db
			.select()
			.from(schema.formUploads)
			.where(and(eq(schema.formUploads.id, id), eq(schema.formUploads.siteId, site.id)))
			.get();
		if (!row || row.status === 'deleted') return json(410, { message: 'This file was deleted.' });
		const object = await env.FILES.get(r2Key(site.id, id));
		if (!object) return json(410, { message: 'This file was deleted.' });
		const inline = row.type.startsWith('image/') || row.type === 'application/pdf';
		return new Response(object.body, {
			headers: {
				'content-type': row.type,
				'content-length': String(object.size),
				'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.name)}`,
				'cache-control': 'private, max-age=3600',
				'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
				'x-content-type-options': 'nosniff',
				'x-robots-tag': 'noindex'
			}
		});
	}

	if (!settings.enabled)
		return json(403, { message: 'File uploads are turned off for this site.' });
	const origin = request.headers.get('Origin');
	const allowLocal = envVar(env, 'REVIEW_ALLOW_PRIVATE') === 'true';
	const originOk = allowedOrigins(site, settings, allowLocal)(origin);
	const cors: Record<string, string> = originOk
		? {
				'access-control-allow-origin': origin!,
				'access-control-allow-methods': 'POST, PUT',
				'access-control-allow-headers': 'content-type',
				'access-control-max-age': '600',
				vary: 'Origin'
			}
		: {};

	if (action === 'script' && request.method === 'GET') {
		const limits = limitsFor(settings, null);
		const body = uploadScript({
			endpoint: `${url.origin}${PREFIX}${key}`,
			maxMb: limits.maxMb,
			accept: limits.kinds.flatMap((k) => [...KINDS[k].types]),
			turnstile: envVar(env, 'TURNSTILE_SITE_KEY') ?? null
		});
		return new Response(body, {
			headers: {
				'content-type': 'text/javascript; charset=utf-8',
				'cache-control': 'public, max-age=300',
				'access-control-allow-origin': '*'
			}
		});
	}

	if (request.method === 'OPTIONS') {
		return new Response(null, { status: originOk ? 204 : 403, headers: cors });
	}
	if (!originOk) return json(403, { message: 'Uploads are not allowed from this page.' });

	const ip = request.headers.get('cf-connecting-ip');
	const ipHash = ip ? (await sha256(`${site.id}:${ip}`)).slice(0, 24) : null;

	if (action === 'sign' && request.method === 'POST') {
		const input = (await readCappedText(request, 16 * 1024)
			.then((text): unknown => (text ? JSON.parse(text) : null))
			.catch(() => null)) as {
			name?: unknown;
			type?: unknown;
			size?: unknown;
			form?: unknown;
			field?: unknown;
			turnstile?: unknown;
		} | null;
		if (!input || typeof input.name !== 'string' || typeof input.size !== 'number') {
			return json(400, { message: 'Send the file name, type and size.' }, cors);
		}
		const formName = typeof input.form === 'string' ? input.form.slice(0, 100) : null;
		const fieldName = typeof input.field === 'string' ? input.field.slice(0, 100) : null;
		const type = typeof input.type === 'string' ? input.type : '';
		const limits = limitsFor(settings, formName);
		const kind = kindOfType(type);
		if (!kind || !limits.kinds.includes(kind)) {
			return json(415, { message: "This kind of file can't be uploaded here." }, cors);
		}
		if (input.size <= 0 || input.size > limits.maxBytes) {
			return json(413, { message: `Files can be up to ${limits.maxMb} MB.` }, cors);
		}
		// Per visitor and per site, so one visitor (or a bot) can't fill the bucket. Counted before
		// checking, so uploads signed at the same moment can't all slip under the limit; a visitor
		// over their own limit doesn't use up the site's.
		const perVisitor = `form-upload:${site.id}:${ipHash ?? 'unknown'}`;
		const perSite = `form-upload:${site.id}`;
		if (
			(await hit(db, perVisitor, 10 * 60_000)).count > 30 ||
			(await hit(db, perSite, 60 * 60_000)).count > 500
		) {
			return json(429, { message: 'Too many uploads. Try again later.' }, cors);
		}
		if (!(await verifyTurnstile(env, input.turnstile, ip))) {
			return json(403, { message: 'Verification failed. Reload the page and try again.' }, cors);
		}
		const fileId = newId();
		const name = safeFileName(input.name);
		await db.insert(schema.formUploads).values({
			id: fileId,
			siteId: site.id,
			formName,
			fieldName,
			name,
			type,
			size: input.size,
			ipHash
		});
		return json(
			200,
			{
				id: fileId,
				token: await uploadToken(fileId),
				uploadUrl: `${url.origin}${PREFIX}${key}/put/${fileId}?t=${encodeURIComponent(await uploadToken(fileId))}`,
				fileUrl: await fileUrl(url.origin, key, fileId, name)
			},
			cors
		);
	}

	if (action === 'put' && id && request.method === 'PUT') {
		if (!(await checkUploadToken(id, url.searchParams.get('t') ?? ''))) {
			return json(403, { message: 'This upload link has expired. Try again.' }, cors);
		}
		const row = await db
			.select()
			.from(schema.formUploads)
			.where(and(eq(schema.formUploads.id, id), eq(schema.formUploads.siteId, site.id)))
			.get();
		if (!row || row.status !== 'pending') return json(409, { message: 'Already uploaded.' }, cors);
		// Read no more than was announced: a longer body is refused without buffering it.
		const bytes = await readCapped(request.body, row.size);
		if (!bytes || bytes.length !== row.size) {
			return json(400, { message: "The file isn't the size that was announced." }, cors);
		}
		if (!signatureMatches(row.type, bytes)) {
			await db
				.update(schema.formUploads)
				.set({ status: 'deleted', deletedAt: new Date() })
				.where(eq(schema.formUploads.id, id));
			return json(415, { message: "The file's contents don't match its type." }, cors);
		}
		await env.FILES.put(r2Key(site.id, id), bytes, {
			httpMetadata: { contentType: row.type },
			customMetadata: { name: row.name, form: row.formName ?? '' }
		});
		await db
			.update(schema.formUploads)
			.set({ status: 'uploaded' })
			.where(eq(schema.formUploads.id, id));
		return json(200, { ok: true }, cors);
	}

	if (action === 'confirm' && request.method === 'POST') {
		// Sent with sendBeacon as text/plain (no preflight): parse it ourselves.
		let input: { files?: unknown };
		try {
			input = JSON.parse((await readCappedText(request, 16 * 1024)) || '{}') as typeof input;
		} catch {
			return json(400, { message: 'Send the uploaded files.' }, cors);
		}
		const files = Array.isArray(input?.files) ? (input.files as unknown[]) : [];
		const ids: string[] = [];
		for (const f of files.slice(0, 20) as { id?: unknown; token?: unknown }[]) {
			if (
				f &&
				typeof f.id === 'string' &&
				typeof f.token === 'string' &&
				(await checkUploadToken(f.id, f.token))
			) {
				ids.push(f.id);
			}
		}
		if (ids.length) {
			await db
				.update(schema.formUploads)
				.set({ status: 'submitted', submittedAt: new Date() })
				.where(
					and(
						eq(schema.formUploads.siteId, site.id),
						eq(schema.formUploads.status, 'uploaded'),
						inArray(schema.formUploads.id, ids)
					)
				);
			await publish(`site:${site.id}`, [topics.forms(site.id)]);
		}
		return json(200, { confirmed: ids.length }, cors);
	}

	return json(404, { message: 'Not found.' }, cors);
}
