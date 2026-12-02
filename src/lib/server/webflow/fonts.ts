// Custom fonts on a Webflow site: register (or replace) a font with its file's MD5, then POST the
// bytes to the S3 form Webflow returns. Worker-safe; MD5 comes from Workers' Web Crypto.
import type { WebflowClient } from './client';

export const FONT_DISPLAYS = ['auto', 'block', 'swap', 'fallback', 'optional'] as const;
export type FontDisplay = (typeof FONT_DISPLAYS)[number];
export const FONT_WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900] as const;
export const MAX_FONT_BYTES = 10 * 1024 * 1024;

export interface FontAxis {
	tag: string;
	name?: string;
	min: number;
	max: number;
	defaultValue: number;
}

export interface CustomFont {
	id: string;
	fontFamily: string;
	format: string;
	fileName: string;
	weight: number;
	italic: boolean;
	fontDisplay: FontDisplay;
	axes: FontAxis[];
	hostedUrl: string;
}

interface Registered {
	customFont: CustomFont;
	upload: { url: string; fields: Record<string, string>; expiresAt?: string };
}

/** The font format from the file's first bytes, or null for anything that isn't a font. */
export function fontFormat(bytes: Uint8Array): 'woff2' | 'woff' | 'truetype' | 'opentype' | null {
	if (bytes.length < 12) return null;
	const tag = String.fromCharCode(...bytes.slice(0, 4));
	if (tag === 'wOF2') return 'woff2';
	if (tag === 'wOFF') return 'woff';
	if (tag === 'OTTO') return 'opentype';
	if (tag === 'true' || (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0)) {
		return 'truetype';
	}
	return null;
}

const EXTENSIONS = { woff2: 'woff2', woff: 'woff', truetype: 'ttf', opentype: 'otf' } as const;

/** A safe file name with the extension that matches what the bytes are. */
export function fontFileName(name: string, format: keyof typeof EXTENSIONS) {
	const base =
		name
			.replace(/\.[^.]*$/, '')
			.replace(/[^\w\- ]+/g, '_')
			.slice(0, 120) || 'font';
	return `${base}.${EXTENSIONS[format]}`;
}

const hex = (buffer: ArrayBuffer) =>
	[...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

const workersMd5 = async (bytes: Uint8Array<ArrayBuffer>) =>
	hex(await crypto.subtle.digest('MD5', bytes));

async function sendToStorage(
	registered: Registered,
	file: { name: string; bytes: Uint8Array<ArrayBuffer> },
	fetcher: typeof fetch
) {
	const form = new FormData();
	for (const [key, value] of Object.entries(registered.upload.fields ?? {}))
		form.append(key, value);
	// S3 wants the file last.
	form.append('file', new Blob([file.bytes]), file.name);
	const response = await fetcher(registered.upload.url, { method: 'POST', body: form });
	if (!response.ok) throw new Error(`Webflow's storage refused the font (${response.status}).`);
}

export interface FontInput {
	fontFamily: string;
	weight: number;
	italic: boolean;
	fontDisplay: FontDisplay;
}

interface UploadOptions {
	md5?: (bytes: Uint8Array<ArrayBuffer>) => Promise<string>;
	fetch?: typeof fetch;
}

/** Adds a font to the site and uploads its file. */
export async function uploadFont(
	client: WebflowClient,
	webflowSiteId: string,
	file: { name: string; bytes: Uint8Array<ArrayBuffer> },
	input: FontInput,
	options: UploadOptions = {}
): Promise<CustomFont> {
	const registered = await client.request<Registered>(
		'POST',
		`/sites/${encodeURIComponent(webflowSiteId)}/custom_fonts`,
		{
			body: {
				fileName: file.name,
				fileHash: await (options.md5 ?? workersMd5)(file.bytes),
				...input
			}
		}
	);
	await sendToStorage(registered, file, options.fetch ?? fetch);
	return registered.customFont;
}

/** Replaces a font's file, keeping its id so text set in it stays set in it. */
export async function replaceFontFile(
	client: WebflowClient,
	webflowSiteId: string,
	font: Pick<CustomFont, 'id' | 'axes'>,
	file: { name: string; bytes: Uint8Array<ArrayBuffer> },
	options: UploadOptions = {}
): Promise<CustomFont> {
	const registered = await client.request<Registered>(
		'PUT',
		`/sites/${encodeURIComponent(webflowSiteId)}/custom_fonts/${encodeURIComponent(font.id)}/file`,
		{
			body: {
				fileName: file.name,
				fileHash: await (options.md5 ?? workersMd5)(file.bytes),
				// A variable font must say whether the new file is still variable: keep its axes.
				...(font.axes?.length ? { axes: font.axes } : {})
			}
		}
	);
	await sendToStorage(registered, file, options.fetch ?? fetch);
	return registered.customFont;
}
