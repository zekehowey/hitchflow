// The custom code endpoints, called with the Webflow app's token: scripts registered to a site,
// and the lists of them applied to the site and to its pages (a PUT replaces a whole list).
import type { AppliedScript, RegisteredScript } from '#lib/custom-code.js';
import type { WebflowClient } from './webflow/client';

interface RawScript {
	id: string;
	displayName?: string;
	version?: string;
	hostedLocation?: string | null;
	integrityHash?: string | null;
	canCopy?: boolean;
	createdOn?: string | null;
}

interface RawApplied {
	id: string;
	version: string;
	location?: string;
	attributes?: Record<string, unknown> | null;
}

interface RawBlock {
	pageId?: string | null;
	type?: string | null;
	scripts?: RawApplied[];
	lastUpdated?: string | null;
}

export interface ScriptBlock {
	/** Null for the scripts applied to the whole site. */
	pageId: string | null;
	scripts: AppliedScript[];
	lastUpdated: string | null;
}

/** An attribute value as text (Webflow gives strings; anything else is shown as JSON). */
const text = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v));

const toRegistered = (s: RawScript): RegisteredScript => ({
	id: s.id,
	displayName: s.displayName ?? s.id,
	version: s.version ?? '',
	hostedLocation: s.hostedLocation ?? null,
	integrityHash: s.integrityHash ?? null,
	canCopy: !!s.canCopy,
	createdOn: s.createdOn ?? null
});

const toApplied = (s: RawApplied): AppliedScript => ({
	id: s.id,
	version: s.version,
	location: s.location === 'footer' ? 'footer' : 'header',
	attributes: Object.fromEntries(Object.entries(s.attributes ?? {}).map(([k, v]) => [k, text(v)]))
});

const fromApplied = (s: AppliedScript) => ({
	id: s.id,
	version: s.version,
	location: s.location,
	...(Object.keys(s.attributes).length ? { attributes: s.attributes } : {})
});

const sitePath = (wf: string) => `/sites/${encodeURIComponent(wf)}`;
const pagePath = (pageId: string) => `/pages/${encodeURIComponent(pageId)}`;

export async function registeredScripts(client: WebflowClient, wf: string) {
	const res = await client.request<{ registeredScripts?: RawScript[] }>(
		'GET',
		`${sitePath(wf)}/registered_scripts`
	);
	return (res.registeredScripts ?? []).map(toRegistered);
}

export async function registerInline(
	client: WebflowClient,
	wf: string,
	input: { displayName: string; version: string; sourceCode: string; canCopy: boolean }
) {
	return toRegistered(
		await client.request<RawScript>('POST', `${sitePath(wf)}/registered_scripts/inline`, {
			body: input
		})
	);
}

export async function registerHosted(
	client: WebflowClient,
	wf: string,
	input: {
		displayName: string;
		version: string;
		hostedLocation: string;
		integrityHash: string;
		canCopy: boolean;
	}
) {
	return toRegistered(
		await client.request<RawScript>('POST', `${sitePath(wf)}/registered_scripts/hosted`, {
			body: input
		})
	);
}

/** The scripts applied to the site (pageId null) or to one page. */
export async function appliedScripts(
	client: WebflowClient,
	wf: string,
	pageId: string | null
): Promise<ScriptBlock> {
	const res = await client.request<{ scripts?: RawApplied[]; lastUpdated?: string | null }>(
		'GET',
		`${pageId ? pagePath(pageId) : sitePath(wf)}/custom_code`
	);
	return {
		pageId,
		scripts: (res.scripts ?? []).map(toApplied),
		lastUpdated: res.lastUpdated ?? null
	};
}

/** Replaces the list; an empty list removes the app's custom code there. */
export async function putScripts(
	client: WebflowClient,
	wf: string,
	pageId: string | null,
	scripts: AppliedScript[]
): Promise<ScriptBlock> {
	const path = `${pageId ? pagePath(pageId) : sitePath(wf)}/custom_code`;
	if (!scripts.length) {
		await client.request('DELETE', path);
		return { pageId, scripts: [], lastUpdated: new Date().toISOString() };
	}
	const res = await client.request<{ scripts?: RawApplied[]; lastUpdated?: string | null }>(
		'PUT',
		path,
		{ body: { scripts: scripts.map(fromApplied) } }
	);
	return {
		pageId,
		scripts: (res.scripts ?? []).map(toApplied),
		lastUpdated: res.lastUpdated ?? null
	};
}

/** Every place the app applied scripts: the site and each page with some. */
export async function scriptBlocks(client: WebflowClient, wf: string): Promise<ScriptBlock[]> {
	const all: ScriptBlock[] = [];
	for (let offset = 0; offset < 5000; offset += 100) {
		const res = await client.request<{ blocks?: RawBlock[] }>(
			'GET',
			`${sitePath(wf)}/custom_code/blocks`,
			{ query: { limit: 100, offset } }
		);
		for (const b of res.blocks ?? []) {
			all.push({
				pageId: b.type === 'site' ? null : (b.pageId ?? null),
				scripts: (b.scripts ?? []).map(toApplied),
				lastUpdated: b.lastUpdated ?? null
			});
		}
		if ((res.blocks?.length ?? 0) < 100) break;
	}
	return all;
}

/**
 * The Sub-Resource Integrity hash of a script on the web, which Webflow needs to serve it. Only
 * public https addresses (and http on a local deployment); at most 2 MB.
 */
export async function integrityOf(
	address: string,
	allowLocal: boolean
): Promise<{ hash: string; bytes: number } | { error: string }> {
	let url: URL;
	try {
		url = new URL(address);
	} catch {
		return { error: 'That is not a web address.' };
	}
	const local = /^(localhost|127\.|\[::1\])/.test(url.hostname);
	if (url.protocol !== 'https:' && !(allowLocal && local && url.protocol === 'http:')) {
		return { error: 'Use an https:// address, so visitors’ browsers load it safely.' };
	}
	if (local && !allowLocal) return { error: 'That address is only reachable on this computer.' };
	let res: Response;
	try {
		res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(10_000) });
	} catch {
		return { error: 'Could not download the script from that address.' };
	}
	if (!res.ok) return { error: `The address answered ${res.status}, not the script.` };
	const body = new Uint8Array(await res.arrayBuffer());
	if (body.byteLength > 2 * 1024 * 1024) return { error: 'The script is larger than 2 MB.' };
	if (!body.byteLength) return { error: 'The address returned an empty file.' };
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-384', body));
	let binary = '';
	for (const b of digest) binary += String.fromCharCode(b);
	return { hash: `sha384-${btoa(binary)}`, bytes: body.byteLength };
}
