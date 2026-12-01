// Browser side of uploads: the file goes to the Worker, which hands it to Webflow Assets.

export interface Uploaded {
	fileId: string;
	url: string;
	fileName: string;
}

export async function uploadFile(siteId: string, file: File): Promise<Uploaded> {
	const form = new FormData();
	form.set('siteId', siteId);
	form.set('file', file);
	const response = await fetch('/api/assets', { method: 'POST', body: form });
	const body = (await response.json().catch(() => ({}))) as Partial<Uploaded> & {
		message?: string;
	};
	if (!response.ok || !body.url || !body.fileId) {
		throw new Error(body.message ?? `Upload failed (${response.status}).`);
	}
	return { fileId: body.fileId, url: body.url, fileName: body.fileName ?? file.name };
}
