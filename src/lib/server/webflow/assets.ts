// Uploading a file to a site's Webflow Assets: register it (name and MD5 hash), then POST the
// bytes to the S3 form Webflow returns. Worker-safe; MD5 comes from Workers' Web Crypto.

import type { WebflowClient } from './client';

interface CreatedAsset {
	id: string;
	uploadUrl: string;
	uploadDetails: Record<string, string>;
	hostedUrl?: string;
	assetUrl?: string;
}

export interface UploadedAsset {
	fileId: string;
	url: string;
	fileName: string;
}

const hex = (buffer: ArrayBuffer) =>
	[...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Workers support MD5 in crypto.subtle (a Cloudflare extension); tests pass their own. */
const workersMd5 = async (bytes: Uint8Array<ArrayBuffer>) =>
	hex(await crypto.subtle.digest('MD5', bytes));

export async function uploadAsset(
	client: WebflowClient,
	webflowSiteId: string,
	file: { name: string; type: string; bytes: Uint8Array<ArrayBuffer> },
	options: {
		md5?: (bytes: Uint8Array<ArrayBuffer>) => Promise<string>;
		fetch?: typeof fetch;
		/** An asset folder to put the file in. */
		folderId?: string | null;
	} = {}
): Promise<UploadedAsset> {
	const fileName = file.name.replace(/[^\w.\- ()]+/g, '_').slice(0, 200) || 'upload';
	const fileHash = await (options.md5 ?? workersMd5)(file.bytes);
	const asset = await client.request<CreatedAsset>(
		'POST',
		`/sites/${encodeURIComponent(webflowSiteId)}/assets`,
		{
			body: {
				fileName,
				fileHash,
				size: file.bytes.length,
				...(options.folderId ? { parentFolder: options.folderId } : {})
			}
		}
	);

	const form = new FormData();
	for (const [key, value] of Object.entries(asset.uploadDetails ?? {})) form.append(key, value);
	if (file.type) form.set('content-type', file.type);
	form.append(
		'file',
		new Blob([file.bytes], { type: file.type || 'application/octet-stream' }),
		fileName
	);
	const response = await (options.fetch ?? fetch)(asset.uploadUrl, { method: 'POST', body: form });
	if (!response.ok) {
		throw new Error(`Webflow's storage refused the upload (${response.status}).`);
	}
	const url = asset.hostedUrl ?? asset.assetUrl;
	if (!url) throw new Error('Webflow did not return a URL for the uploaded file.');
	return { fileId: asset.id, url, fileName };
}
