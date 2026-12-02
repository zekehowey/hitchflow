// Pages & SEO: length guidance, what previews fall back to, and beta API routing.
import { describe, expect, it } from 'vitest';
import {
	SCHEMA_TEMPLATES,
	descriptionHealth,
	effective,
	titleHealth
} from '../../src/lib/pages/seo';
import { createWebflowClient } from '../../src/lib/server/webflow/client';

describe('SEO guidance', () => {
	it('grades titles and descriptions by what fits in a search result', () => {
		expect(titleHealth('')).toBe('missing');
		expect(titleHealth('Home')).toBe('short');
		expect(titleHealth('Acme: build better websites')).toBe('good');
		expect(titleHealth('x'.repeat(61))).toBe('long');
		expect(descriptionHealth('  ')).toBe('missing');
		expect(descriptionHealth('Too short.')).toBe('short');
		expect(descriptionHealth('d'.repeat(120))).toBe('good');
		expect(descriptionHealth('d'.repeat(161))).toBe('long');
	});

	it('falls back the way Webflow does', () => {
		const page = {
			title: 'Pricing',
			seoTitle: '',
			seoDescription: 'Plans for every team.',
			ogTitle: 'Ignored while copied',
			ogTitleCopied: true,
			ogDescription: '',
			ogDescriptionCopied: false
		};
		expect(effective(page)).toEqual({
			searchTitle: 'Pricing',
			searchDescription: 'Plans for every team.',
			ogTitle: 'Pricing',
			ogDescription: 'Plans for every team.'
		});
		expect(effective({ ...page, ogTitleCopied: false, ogTitle: 'Our plans' }).ogTitle).toBe(
			'Our plans'
		);
	});

	it('offers schema templates as JSON-LD objects', () => {
		for (const [name, make] of Object.entries(SCHEMA_TEMPLATES)) {
			const schema = make({ name: 'Acme', url: 'https://acme.test/' }) as Record<string, unknown>;
			expect(schema['@context'], name).toBe('https://schema.org');
			expect(schema['@type'], name).toBe(name);
		}
	});
});

describe('beta API', () => {
	it('sends beta requests to /beta instead of /v2', async () => {
		const urls: string[] = [];
		const client = createWebflowClient({
			token: 't',
			baseUrl: 'https://api.webflow.test/v2',
			fetch: async (input) => {
				urls.push(input instanceof Request ? input.url : input.toString());
				return new Response('{}', { headers: { 'content-type': 'application/json' } });
			}
		});
		await client.request('GET', '/pages/p1');
		await client.request('GET', '/pages/p1/schema-markup', { beta: true });
		expect(urls).toEqual([
			'https://api.webflow.test/v2/pages/p1',
			'https://api.webflow.test/beta/pages/p1/schema-markup'
		]);
	});
});
