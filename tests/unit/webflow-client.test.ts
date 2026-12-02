import { describe, expect, it } from 'vitest';
import { createWebflowClient, WebflowApiError } from '../../src/lib/server/webflow/client';
import { TokenBucket } from '../../src/lib/server/webflow/rate-limit';
import { createMockWebflow } from '../mock-webflow/mock';

const SITE = { id: '580e63e98c9a982ac9b8b741', displayName: 'Acme Marketing', shortName: 'acme' };

function setup(rateLimit = 60) {
	let clock = 0;
	const mock = createMockWebflow({
		now: () => clock,
		sites: [SITE],
		tokens: {
			good: { scopes: ['sites:read', 'cms:read', 'cms:write'], siteIds: [SITE.id], rateLimit }
		}
	});
	const sleeps: number[] = [];
	const bucket = new TokenBucket({ capacity: rateLimit, tokens: rateLimit });
	const client = createWebflowClient({
		token: 'good',
		baseUrl: 'https://mock.webflow.test/v2',
		fetch: mock.fetch as typeof fetch,
		gate: {
			acquire: (priority) => bucket.acquire(priority, clock),
			report: (input) => bucket.report(input, clock)
		},
		sleep: async (ms) => {
			sleeps.push(ms);
			clock += ms;
		}
	});
	return { mock, client, sleeps, bucket, advance: (ms: number) => (clock += ms) };
}

describe('Webflow client against the mock API', () => {
	it('introspects a token and lists its sites', async () => {
		const { client } = setup();
		const info = await client.introspect();
		expect(info.authorization.scope.split(',')).toContain('cms:read');
		expect(info.authorization.authorizedTo.siteIds).toEqual([SITE.id]);
		const sites = await client.listSites();
		expect(sites.map((s) => s.displayName)).toEqual(['Acme Marketing']);
	});

	it('rejects a bad token as an auth error', async () => {
		const mock = createMockWebflow();
		const client = createWebflowClient({
			token: 'nope',
			baseUrl: 'https://mock.webflow.test/v2',
			fetch: mock.fetch as typeof fetch
		});
		await expect(client.introspect()).rejects.toMatchObject({ status: 401, isAuthError: true });
	});

	it('reports a missing scope as forbidden', async () => {
		const { client } = setup();
		const error: unknown = await client
			.request('GET', `/sites/${SITE.id}/forms`)
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(WebflowApiError);
		expect((error as WebflowApiError).isForbidden).toBe(true);
	});

	it('answers any spec endpoint with a schema-shaped response', async () => {
		const { client } = setup();
		const collections = await client.request<{ collections: { id: string }[] }>(
			'GET',
			`/sites/${SITE.id}/collections`
		);
		expect(Array.isArray(collections.collections)).toBe(true);
	});

	it('paces background requests through the gate instead of hitting 429s', async () => {
		const { client, mock, sleeps } = setup(10);
		for (let i = 0; i < 25; i++)
			await client.request('GET', `/sites/${SITE.id}`, { priority: 'background' });
		expect(mock.log.filter((r) => r.status === 429)).toHaveLength(0);
		expect(sleeps.length).toBeGreaterThan(0);
	});

	it('waits out Retry-After when Webflow still says 429', async () => {
		// The gate believes it has plenty of capacity; the API disagrees.
		let clock = 0;
		const mock = createMockWebflow({
			now: () => clock,
			sites: [SITE],
			tokens: { t: { scopes: ['sites:read'], siteIds: [SITE.id], rateLimit: 2 } }
		});
		const sleeps: number[] = [];
		const client = createWebflowClient({
			token: 't',
			baseUrl: 'https://mock.webflow.test/v2',
			fetch: mock.fetch as typeof fetch,
			maxInteractiveWaitMs: 120_000,
			sleep: async (ms) => {
				sleeps.push(ms);
				clock += ms;
			}
		});
		for (let i = 0; i < 3; i++) await client.getSite(SITE.id);
		expect(mock.log.map((r) => r.status)).toEqual([200, 200, 429, 200]);
		expect(sleeps).toEqual([60_000]);
	});

	it('gives up quickly on interactive requests when the wait would be long', async () => {
		let clock = 0;
		const mock = createMockWebflow({
			now: () => clock,
			sites: [SITE],
			tokens: { t: { scopes: ['sites:read'], siteIds: [SITE.id], rateLimit: 1 } }
		});
		const client = createWebflowClient({
			token: 't',
			baseUrl: 'https://mock.webflow.test/v2',
			fetch: mock.fetch as typeof fetch,
			sleep: async (ms) => void (clock += ms)
		});
		await client.getSite(SITE.id);
		await expect(client.getSite(SITE.id)).rejects.toMatchObject({ status: 429 });
	});
});

describe('limits of their own', () => {
	it("doesn't let the one-publish-a-minute limit block every other request", async () => {
		const reports: unknown[] = [];
		const client = createWebflowClient({
			token: 't',
			baseUrl: 'https://mock.webflow.test/v2',
			fetch: (async () =>
				new Response(JSON.stringify({ code: 'too_many_requests', message: 'one per minute' }), {
					status: 429,
					headers: { 'retry-after': '55', 'content-type': 'application/json' }
				})) as typeof fetch,
			gate: {
				acquire: () => ({ ok: true as const, retryInMs: 0 }),
				report: (input) => void reports.push(input)
			},
			sleep: async () => {
				throw new Error('should not wait');
			}
		});
		await expect(
			client.request('POST', '/sites/x/publish', {
				body: {},
				ownLimit: true,
				priority: 'background'
			})
		).rejects.toMatchObject({ status: 429 });
		expect(reports).toEqual([{ limit: null, remaining: null, retryAfterSec: null }]);
	});
});
