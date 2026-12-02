// Live updates from Webflow (signatures, delivery parsing, the mock's deliveries) and history diffs.
import { describe, expect, it } from 'vitest';
import { parseDelivery, signWebhook } from '../../src/lib/server/webflow/webhooks';
import { changedFields } from '../../src/lib/server/cms/history';
import { buildMockCms } from '../mock-webflow/cms';
import { createMockWebflow } from '../mock-webflow/mock';

describe('webhook deliveries', () => {
	it('reads item changes from Webflow payloads', () => {
		const body = (triggerType: string, payload: object) => JSON.stringify({ triggerType, payload });
		expect(
			parseDelivery(body('collection_item_changed', { id: 'i1', collectionId: 'c1' }))
		).toEqual({
			collectionId: 'c1',
			itemId: 'i1',
			kind: 'changed'
		});
		expect(parseDelivery(body('collection_item_deleted', { id: 'i2', _cid: 'c2' }))).toEqual({
			collectionId: 'c2',
			itemId: 'i2',
			kind: 'deleted'
		});
		expect(parseDelivery(body('collection_item_created', { id: 'i3' }))).toMatchObject({
			collectionId: null
		});
		expect(parseDelivery(body('site_publish', { id: 's1' }))).toBeNull();
		expect(parseDelivery('not json')).toBeNull();
	});

	it('signs like Webflow, and the mock signs the same way', async () => {
		const sent: { url: string; init: RequestInit }[] = [];
		const site = '6407f0b1a6d5cba5bd2a1e83';
		const cms = buildMockCms([site]);
		const mock = createMockWebflow({
			cms,
			now: () => 1_700_000_000_000,
			deliver: async (url, init) => sent.push({ url, init }),
			tokens: {
				t: { scopes: ['sites:read', 'sites:write', 'cms:read', 'cms:write'], siteIds: [site] }
			}
		});
		const call = (method: string, path: string, body?: unknown) =>
			mock.fetch(`https://mock.webflow.test/v2${path}`, {
				method,
				headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
				body: body ? JSON.stringify(body) : undefined
			});
		const hook = (await (
			await call('POST', `/sites/${site}/webhooks`, {
				triggerType: 'collection_item_changed',
				url: 'https://app.example/api/webhooks/webflow/s/tok'
			})
		).json()) as { id: string; secretKey: string };
		const posts = cms.find((c) => c.displayName === 'Blog Posts')!;
		await call('PATCH', `/collections/${posts.id}/items`, {
			items: [{ id: posts.items[0].id, fieldData: { name: 'Changed in Webflow' } }]
		});
		await new Promise((r) => setTimeout(r, 20));
		expect(sent).toHaveLength(1);
		const headers = sent[0].init.headers as Record<string, string>;
		const body = sent[0].init.body as string;
		expect(headers['x-webflow-signature']).toBe(
			await signWebhook(hook.secretKey, headers['x-webflow-timestamp'], body)
		);
		expect(parseDelivery(body)).toEqual({
			collectionId: posts.id,
			itemId: posts.items[0].id,
			kind: 'changed',
			// Webflow names the item's locale; for the primary it's the primary's id.
			cmsLocaleId: posts.cmsLocaleId
		});

		// Removing the webhook stops deliveries.
		expect((await call('DELETE', `/webhooks/${hook.id}`)).status).toBe(204);
		await call('PATCH', `/collections/${posts.id}/items`, {
			items: [{ id: posts.items[0].id, fieldData: { name: 'Again' } }]
		});
		await new Promise((r) => setTimeout(r, 20));
		expect(sent).toHaveLength(1);
	});

	it('refuses webhook registration for tokens Webflow would refuse', async () => {
		const site = '6407f0b1a6d5cba5bd2a1e83';
		const mock = createMockWebflow({
			tokens: { t: { scopes: ['sites:write'], siteIds: [site], webhooks: false } }
		});
		const response = await mock.fetch(`https://mock.webflow.test/v2/sites/${site}/webhooks`, {
			method: 'POST',
			headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
			body: JSON.stringify({ triggerType: 'collection_item_changed', url: 'https://x' })
		});
		expect(response.status).toBe(403);
	});
});

describe('history', () => {
	it('records only the fields that changed, before and after', () => {
		expect(
			changedFields(
				{ name: 'A', summary: 'Old', cover: { url: 'x', alt: null }, tags: ['1'] },
				{ name: 'A', summary: 'New', cover: { alt: null, url: 'x' }, tags: ['1', '2'] }
			)
		).toEqual({
			before: { summary: 'Old', tags: ['1'] },
			after: { summary: 'New', tags: ['1', '2'] }
		});
		expect(changedFields({ name: 'A' }, { name: 'A' })).toBeNull();
	});
});

describe('mock site publishing', () => {
	it('allows one publish a minute and puts queued items live', async () => {
		let clock = 1_700_000_000_000;
		const site = '6407f0b1a6d5cba5bd2a1e83';
		const cms = buildMockCms([site]);
		const mock = createMockWebflow({
			cms,
			now: () => clock,
			sites: [{ id: site, displayName: 'Acme', shortName: 'acme' }],
			tokens: { t: { scopes: ['sites:read', 'sites:write'], siteIds: [site] } }
		});
		const call = (method: string, path: string, body?: unknown) =>
			mock.fetch(`https://mock.webflow.test/v2${path}`, {
				method,
				headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
				body: body ? JSON.stringify(body) : undefined
			});
		const { customDomains } = (await (
			await call('GET', `/sites/${site}/custom_domains`)
		).json()) as {
			customDomains: { id: string; url: string }[];
		};
		expect(customDomains.map((d) => d.url)).toEqual(['www.acme.test', 'acme.test']);
		const posts = cms.find((c) => c.displayName === 'Blog Posts')!;
		const queued = posts.items.find((i) => !i.isDraft && !i.isArchived && !i.lastPublished);
		expect(
			(await call('POST', `/sites/${site}/publish`, { customDomains: [customDomains[0].id] }))
				.status
		).toBe(202);
		if (queued) expect(queued.lastPublished).not.toBeNull();
		const again = await call('POST', `/sites/${site}/publish`, { publishToWebflowSubdomain: true });
		expect(again.status).toBe(429);
		expect(Number(again.headers.get('retry-after'))).toBeGreaterThan(0);
		clock += 61_000;
		expect(
			(await call('POST', `/sites/${site}/publish`, { publishToWebflowSubdomain: true })).status
		).toBe(202);
		expect(mock.publishes).toHaveLength(2);
	});
});
