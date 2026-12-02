// The update notice: comparing versions and reading GitHub's latest release safely.
import { afterEach, describe, expect, it, vi } from 'vitest';

const { compareVersions, parseVersion } = await import('../../src/lib/version');
const { forgetRelease, toRelease, updateStatus } = await import('../../src/lib/server/updates');

const release = (tag: string, extra: Record<string, unknown> = {}) => ({
	tag_name: tag,
	name: `Hitchflow ${tag}`,
	html_url: `https://github.com/acme/hitchflow/releases/tag/${tag}`,
	published_at: '2026-12-01T10:00:00Z',
	draft: false,
	prerelease: false,
	...extra
});

describe('versions', () => {
	it('orders release versions', () => {
		expect(compareVersions('1.2.0', '1.10.0')).toBeLessThan(0);
		expect(compareVersions('v2.0.0', '1.99.99')).toBeGreaterThan(0);
		expect(compareVersions('1.0.0', 'v1.0.0')).toBe(0);
		expect(compareVersions('1.0.0-beta.2', '1.0.0')).toBeLessThan(0);
		expect(compareVersions('1.0.0-beta.10', '1.0.0-beta.2')).toBeGreaterThan(0);
		expect(compareVersions('nightly', '1.0.0')).toBe(0);
		expect(parseVersion('1.2')).toBeNull();
	});
});

describe('the update check', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		forgetRelease();
	});

	it('reads only published, versioned releases on GitHub', () => {
		expect(toRelease(release('v1.2.0'))).toEqual({
			version: '1.2.0',
			name: 'Hitchflow v1.2.0',
			url: 'https://github.com/acme/hitchflow/releases/tag/v1.2.0',
			publishedAt: '2026-12-01T10:00:00Z'
		});
		expect(toRelease(release('v1.3.0', { draft: true }))).toBeNull();
		expect(toRelease(release('v1.3.0-rc.1', { prerelease: true }))).toBeNull();
		expect(toRelease(release('latest'))).toBeNull();
		expect(toRelease(release('v1.3.0', { html_url: 'javascript:alert(1)' }))).toBeNull();
		expect(toRelease(null)).toBeNull();
	});

	it('says whether a newer release is out, and asks GitHub once', async () => {
		const fetch = vi.fn(async () => Response.json(release('v1.4.0')));
		vi.stubGlobal('fetch', fetch);
		expect(await updateStatus(undefined, '1.3.9')).toMatchObject({
			state: 'available',
			latest: { version: '1.4.0' }
		});
		expect(await updateStatus(undefined, '1.4.0')).toMatchObject({ state: 'current' });
		expect(await updateStatus(undefined, '1.5.0')).toMatchObject({ state: 'current' });
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(String((fetch.mock.calls[0] as unknown[])[0])).toMatch(
			/^https:\/\/api\.github\.com\/repos\/[\w.-]+\/[\w.-]+\/releases\/latest$/
		);
	});

	it('copes with GitHub being unreachable, and can be turned off', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('nope', { status: 404 }))
		);
		expect(await updateStatus(undefined, '1.0.0')).toEqual({ state: 'unknown' });
		forgetRelease();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Promise.reject(new Error('offline')))
		);
		expect(await updateStatus(undefined, '1.0.0')).toEqual({ state: 'unknown' });
		const fetch = vi.fn();
		vi.stubGlobal('fetch', fetch);
		expect(await updateStatus('off', '1.0.0')).toEqual({ state: 'off' });
		expect(await updateStatus(' OFF ', '1.0.0')).toEqual({ state: 'off' });
		expect(fetch).not.toHaveBeenCalled();
	});
});
