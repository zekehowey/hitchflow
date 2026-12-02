import { afterEach, describe, expect, it, vi } from 'vitest';
import { bodyUpTo, fetchPublic, textPrefix } from '../../src/lib/server/public-fetch';

const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });

describe('fetching typed addresses', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('refuses private addresses, also when a redirect leads there', async () => {
		const fetch = vi.fn(async (url: URL) =>
			url.hostname === 'cdn.test' ? redirect('http://169.254.169.254/latest') : new Response('ok')
		);
		vi.stubGlobal('fetch', fetch);
		expect(
			await fetchPublic('https://localhost/x', { allowLocal: false, timeoutMs: 1000 })
		).toEqual({
			ok: false,
			error: 'That address is only reachable on a private network.'
		});
		const r = await fetchPublic('https://cdn.test/s.js', { allowLocal: false, timeoutMs: 1000 });
		expect(r.ok).toBe(false);
		if (!r.ok) expect(r.error).toMatch(/redirects elsewhere/);
		// The private address was never requested.
		expect(fetch.mock.calls.map(([u]) => String(u))).toEqual(['https://cdn.test/s.js']);
	});

	it('follows public redirects, at most five, and only to https', async () => {
		let n = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: URL) =>
				url.pathname === '/final' ? new Response('done') : redirect(`/hop${++n}`)
			)
		);
		expect(
			await fetchPublic('https://a.test/start', { allowLocal: false, timeoutMs: 1000 })
		).toMatchObject({
			ok: false,
			error: 'It redirects too many times.'
		});
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: URL) =>
				url.pathname === '/final' ? new Response('done') : redirect('/final')
			)
		);
		const ok = await fetchPublic('https://a.test/start', { allowLocal: false, timeoutMs: 1000 });
		expect(ok.ok && ok.url.href).toBe('https://a.test/final');
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => redirect('http://a.test/plain'))
		);
		const plain = await fetchPublic('https://a.test/start', { allowLocal: false, timeoutMs: 1000 });
		expect(plain.ok).toBe(false);
	});

	it('allows local http only on a local deployment', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('ok'))
		);
		expect(
			(await fetchPublic('http://localhost:8791/s.js', { allowLocal: true, timeoutMs: 1000 })).ok
		).toBe(true);
		expect(
			(await fetchPublic('http://example.com/s.js', { allowLocal: true, timeoutMs: 1000 })).ok
		).toBe(false);
	});

	it('reads bodies only up to a limit', async () => {
		expect(await bodyUpTo(new Response('12345'), 5)).toHaveLength(5);
		expect(await bodyUpTo(new Response('123456'), 5)).toBeNull();
		expect(await textPrefix(new Response('hello world'), 5)).toBe('hello');
	});
});
