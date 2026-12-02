// Fetching an address someone typed (a script to hash, a page to check): only public web
// addresses, every redirect checked the same way, and bodies read only up to a limit.
import { readCapped } from './body';
import { isPrivateHost } from './review/tokens';

export type PublicFetchResult =
	{ ok: true; response: Response; url: URL } | { ok: false; error: string };

/** Why an address can't be fetched, or null. Local addresses only when `allowLocal`. */
export function publicUrlProblem(url: URL, allowLocal: boolean): string | null {
	const local = isPrivateHost(url.hostname);
	if (local && !allowLocal) return 'That address is only reachable on a private network.';
	if (url.protocol === 'https:') return null;
	if (url.protocol === 'http:' && allowLocal && local) return null;
	return 'Use an https:// address.';
}

/** GET, following at most 5 redirects, each to an address publicUrlProblem accepts. */
export async function fetchPublic(
	address: string | URL,
	options: { allowLocal: boolean; timeoutMs: number; headers?: HeadersInit }
): Promise<PublicFetchResult> {
	let url: URL;
	try {
		url = new URL(address);
	} catch {
		return { ok: false, error: 'That is not a web address.' };
	}
	const signal = AbortSignal.timeout(options.timeoutMs);
	for (let hop = 0; hop <= 5; hop++) {
		const problem = publicUrlProblem(url, options.allowLocal);
		if (problem) return { ok: false, error: hop ? `It redirects elsewhere: ${problem}` : problem };
		let response: Response;
		try {
			response = await fetch(url, { headers: options.headers, redirect: 'manual', signal });
		} catch {
			return { ok: false, error: 'Could not reach that address.' };
		}
		const location = response.headers.get('location');
		if (response.status >= 300 && response.status < 400 && location) {
			await response.body?.cancel().catch(() => {});
			try {
				url = new URL(location, url);
			} catch {
				return { ok: false, error: 'It redirects to an address that is not valid.' };
			}
			continue;
		}
		return { ok: true, response, url };
	}
	return { ok: false, error: 'It redirects too many times.' };
}

/** A response's body, at most `max` bytes; null when longer (or declared longer). */
export async function bodyUpTo(response: Response, max: number) {
	if (Number(response.headers.get('content-length') ?? 0) > max) {
		await response.body?.cancel().catch(() => {});
		return null;
	}
	return readCapped(response.body, max);
}

/** The first `max` bytes of a body as text, then stops reading. */
export async function textPrefix(response: Response, max: number) {
	if (!response.body) return '';
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let text = '';
	let size = 0;
	while (size < max) {
		const { done, value } = await reader.read();
		if (done) break;
		const part = value.subarray(0, max - size);
		size += part.byteLength;
		text += decoder.decode(part, { stream: true });
	}
	await reader.cancel().catch(() => {});
	return text + decoder.decode();
}
