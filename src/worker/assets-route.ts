import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import * as schema from '../lib/server/db/schema';
import { lookupSession, tokenFromCookieHeader } from '../lib/server/auth/session';
import { clientForSite } from '../lib/server/webflow/access';
import { uploadAsset } from '../lib/server/webflow/assets';
import { WebflowApiError } from '../lib/server/webflow/client';
import { resolveSiteAccess } from '../lib/server/permissions';
import { upsertAssets } from '../lib/server/assets/mirror';

const MAX_BYTES = 25 * 1024 * 1024;

const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/**
 * POST /api/assets (multipart: siteId, file). Uploads a file to the site's Webflow Assets for
 * an Image, MultiImage or File field, or rich text. Runs in the Worker for Web Crypto's MD5.
 */
export async function handleAssetUpload(request: Request, env: Env): Promise<Response> {
	if (request.method !== 'POST') return json(405, { message: 'Use POST.' });
	const url = new URL(request.url);
	const origin = request.headers.get('Origin');
	if (!origin || new URL(origin).host !== url.host) {
		return json(403, { message: 'Cross-origin upload refused.' });
	}

	const db = drizzle(env.DB, { schema });
	const token = tokenFromCookieHeader(request.headers.get('Cookie'));
	const session = token ? await lookupSession(db, token) : null;
	if (!session) return json(401, { message: 'Sign in first.' });
	const user = session.row.user;

	const form = await request.formData().catch(() => null);
	const siteId = form?.get('siteId');
	const file = form?.get('file');
	const folderId = form?.get('folderId');
	if (typeof siteId !== 'string' || !(file instanceof File)) {
		return json(400, { message: 'Send siteId and file.' });
	}
	if (file.size > MAX_BYTES) return json(413, { message: 'Files can be up to 25 MB.' });

	const site = await db.select().from(schema.sites).where(eq(schema.sites.id, siteId)).get();
	if (!site) return json(404, { message: 'Site not found.' });
	const access = await resolveSiteAccess(db, user, siteId);
	if (!access) return json(404, { message: 'Site not found.' });
	const { policy } = access;
	const canEditSomething =
		policy.modules.cms &&
		[policy.cms.default, ...Object.values(policy.cms.collections)].some((r) => r.access === 'edit');
	if (!canEditSomething && !policy.modules.assets) {
		return json(403, { message: 'Your role on this site cannot upload files.' });
	}

	try {
		const uploaded = await uploadAsset(
			await clientForSite(site),
			site.webflowSiteId,
			{ name: file.name, type: file.type, bytes: new Uint8Array(await file.arrayBuffer()) },
			{
				folderId:
					typeof folderId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(folderId) ? folderId : null
			}
		);
		// Keep the asset manager's copy current (best effort: a later refresh catches up).
		await upsertAssets(db, site.id, [
			{
				id: uploaded.fileId,
				hostedUrl: uploaded.url,
				displayName: uploaded.fileName,
				contentType: file.type || null,
				size: file.size,
				folderId: typeof folderId === 'string' && folderId ? folderId : null,
				createdOn: new Date().toISOString()
			}
		]).catch(() => {});
		return json(200, uploaded);
	} catch (error) {
		if (error instanceof WebflowApiError) {
			const message = error.isForbidden
				? "This site's Webflow token can't upload files. Reconnect it with the assets:write scope."
				: `Webflow said: ${error.message}`;
			return json(error.isForbidden ? 403 : 502, { message });
		}
		console.error(JSON.stringify({ event: 'asset_upload_failed', siteId, error: String(error) }));
		return json(502, { message: error instanceof Error ? error.message : 'Upload failed.' });
	}
}
