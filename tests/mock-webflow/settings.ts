// Site settings for the mock Webflow API: custom fonts (registered, then uploaded to a stand-in
// for S3) and Google tags. State lives per site; deterministic ids.

type Json = (status: number, body: unknown, headers?: Record<string, string>) => Response;
type Fail = (
	status: number,
	code: string,
	message: string,
	headers?: Record<string, string>
) => Response;

interface MockFont {
	id: string;
	siteId: string;
	fontFamily: string;
	format: string;
	fileName: string;
	weight: number;
	italic: boolean;
	fontDisplay: string;
	axes: unknown[];
	bytes: Uint8Array | null;
	fileHash: string;
}

const FORMATS: Record<string, string> = {
	woff2: 'woff2',
	woff: 'woff',
	ttf: 'truetype',
	otf: 'opentype'
};

export function settingsOps(json: Json, fail: Fail) {
	const fonts = new Map<string, MockFont>();
	const tags = new Map<string, { order: number; displayName: string; tagId: string }[]>();
	let nextFont = 1;

	const fontJson = (f: MockFont, origin: string) => ({
		id: f.id,
		fontFamily: f.fontFamily,
		format: f.format,
		fileName: f.fileName,
		weight: f.weight,
		italic: f.italic,
		fontDisplay: f.fontDisplay,
		axes: f.axes,
		hostedUrl: `${origin}/mock-fonts/${f.id}/${encodeURIComponent(f.fileName)}`
	});
	const uploadFor = (f: MockFont, origin: string) => ({
		url: `${origin}/s3-font-upload/${f.id}`,
		fields: { key: `fonts/${f.id}`, 'Content-MD5': f.fileHash, success_action_status: '201' },
		expiresAt: new Date(Date.now() + 15 * 60_000).toISOString()
	});
	const tagList = (siteId: string) => tags.get(siteId) ?? [];
	const renumber = (list: { order: number }[]) => list.forEach((t, i) => (t.order = i + 1));

	/** The stand-in S3 bucket: stores font bytes after registration. */
	async function storage(request: Request, url: URL): Promise<Response | null> {
		const upload = url.pathname.match(/^\/s3-font-upload\/([^/]+)$/);
		if (upload && request.method === 'POST') {
			const font = fonts.get(upload[1]);
			if (!font) return new Response('NoSuchUpload', { status: 404 });
			const form = await request.formData();
			const keys = [...form.keys()];
			if (keys.at(-1) !== 'file') return new Response('file must be last', { status: 400 });
			const file = form.get('file');
			if (!(file instanceof Blob)) return new Response('Missing file', { status: 400 });
			font.bytes = new Uint8Array(await file.arrayBuffer());
			return new Response(null, { status: 201 });
		}
		const hosted = url.pathname.match(/^\/mock-fonts\/([^/]+)\//);
		if (hosted && request.method === 'GET') {
			const font = fonts.get(hosted[1]);
			if (!font?.bytes) return new Response('Not found', { status: 404 });
			return new Response(font.bytes as BodyInit, {
				// Like Webflow's CDN, fonts load from any origin.
				headers: { 'content-type': `font/${font.format}`, 'access-control-allow-origin': '*' }
			});
		}
		return null;
	}

	async function handle(
		request: Request,
		url: URL,
		template: string,
		params: Record<string, string>,
		headers: Record<string, string>
	): Promise<Response | null> {
		const siteId = params.site_id;
		const method = request.method;

		if (template === '/sites/{site_id}/custom_fonts' && method === 'GET') {
			const offset = Number(url.searchParams.get('offset') ?? 0);
			const limit = Math.min(100, Number(url.searchParams.get('limit') ?? 100));
			const all = [...fonts.values()].filter((f) => f.siteId === siteId && f.bytes);
			return json(
				200,
				{
					customFonts: all.slice(offset, offset + limit).map((f) => fontJson(f, url.origin)),
					pagination: { limit, offset, total: all.length }
				},
				headers
			);
		}
		if (template === '/sites/{site_id}/custom_fonts' && method === 'POST') {
			const body = (await request.json()) as Partial<MockFont>;
			const ext = body.fileName?.split('.').pop()?.toLowerCase() ?? '';
			if (!body.fileName || !body.fileHash || !body.fontFamily || !FORMATS[ext]) {
				return fail(
					400,
					'validation_error',
					'fileName, fileHash and fontFamily are required',
					headers
				);
			}
			const id = `f${String(nextFont++).padStart(23, '0')}`;
			const font: MockFont = {
				id,
				siteId,
				fontFamily: body.fontFamily,
				format: FORMATS[ext],
				fileName: body.fileName,
				weight: body.weight ?? 400,
				italic: !!body.italic,
				fontDisplay: body.fontDisplay ?? 'swap',
				axes: body.axes ?? [],
				bytes: null,
				fileHash: body.fileHash
			};
			fonts.set(id, font);
			return json(
				202,
				{ customFont: fontJson(font, url.origin), upload: uploadFor(font, url.origin) },
				headers
			);
		}
		const fontId = params.font_id;
		const font = fontId ? fonts.get(fontId) : undefined;
		if (template.startsWith('/sites/{site_id}/custom_fonts/{font_id}')) {
			if (!font || font.siteId !== siteId) {
				return fail(404, 'resource_not_found', 'Custom font not found', headers);
			}
			if (template === '/sites/{site_id}/custom_fonts/{font_id}' && method === 'GET') {
				return json(200, { customFont: fontJson(font, url.origin) }, headers);
			}
			if (template === '/sites/{site_id}/custom_fonts/{font_id}' && method === 'PATCH') {
				const body = (await request.json()) as Partial<MockFont>;
				for (const key of ['fontFamily', 'weight', 'italic', 'fontDisplay'] as const) {
					if (body[key] !== undefined)
						(font as unknown as Record<string, unknown>)[key] = body[key];
				}
				return json(200, { customFont: fontJson(font, url.origin) }, headers);
			}
			if (template === '/sites/{site_id}/custom_fonts/{font_id}' && method === 'DELETE') {
				fonts.delete(font.id);
				return new Response(null, { status: 204, headers });
			}
			if (template === '/sites/{site_id}/custom_fonts/{font_id}/file' && method === 'PUT') {
				const body = (await request.json()) as Partial<MockFont>;
				const ext = body.fileName?.split('.').pop()?.toLowerCase() ?? '';
				if (!body.fileName || !body.fileHash || !FORMATS[ext]) {
					return fail(400, 'validation_error', 'fileName and fileHash are required', headers);
				}
				if (font.axes.length && body.axes === undefined) {
					return fail(400, 'validation_error', 'axes is required for a variable font', headers);
				}
				Object.assign(font, {
					fileName: body.fileName,
					fileHash: body.fileHash,
					format: FORMATS[ext],
					axes: body.axes ?? font.axes
				});
				return json(
					202,
					{ customFont: fontJson(font, url.origin), upload: uploadFor(font, url.origin) },
					headers
				);
			}
		}

		if (template === '/sites/{site_id}/integrations/google_tags') {
			if (method === 'GET') return json(200, { googleTagIds: tagList(siteId) }, headers);
			if (method === 'PATCH') {
				const body = (await request.json()) as {
					googleTagIds?: { tagId: string; displayName: string; order?: number }[];
				};
				const list = [...tagList(siteId)];
				for (const t of body.googleTagIds ?? []) {
					if (!t.tagId || !t.displayName) {
						return fail(400, 'validation_error', 'tagId and displayName are required', headers);
					}
					const existing = list.find((x) => x.tagId === t.tagId);
					if (existing) existing.displayName = t.displayName;
					else list.push({ order: list.length + 1, displayName: t.displayName, tagId: t.tagId });
				}
				if (list.length > 25)
					return fail(400, 'validation_error', 'A site may have 25 tags', headers);
				renumber(list);
				tags.set(siteId, list);
				return json(200, { googleTagIds: list }, headers);
			}
			if (method === 'DELETE') {
				tags.delete(siteId);
				return new Response(null, { status: 204, headers });
			}
		}
		if (template === '/sites/{site_id}/integrations/google_tags/{tag_id}' && method === 'DELETE') {
			const list = tagList(siteId).filter((t) => t.tagId !== params.tag_id);
			if (list.length === tagList(siteId).length) {
				return fail(404, 'resource_not_found', 'Google tag not found', headers);
			}
			renumber(list);
			tags.set(siteId, list);
			return json(200, { googleTagIds: list }, headers);
		}
		return null;
	}

	return { fonts, tags, storage, handle };
}
