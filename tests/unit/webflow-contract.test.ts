// Checks the hand-written types in src/lib/server/webflow/types.ts against the pinned OpenAPI
// spec: when the spec fixture is updated and Webflow has renamed or retyped a field we rely
// on, this fails.
import { describe, expect, it } from 'vitest';
import { loadSpec, sampleFromSchema } from '../mock-webflow/mock';

type Schema = Record<string, unknown>;
const spec = loadSpec() as Schema;

function responseSchema(method: string, path: string): Schema {
	const op = (spec.paths as Record<string, Record<string, Schema>>)[path][method];
	const responses = op.responses as Record<string, Schema>;
	const code = Object.keys(responses).find((c) => c.startsWith('2'))!;
	return (responses[code].content as Record<string, Schema>)['application/json'].schema as Schema;
}

function typeAt(value: unknown, keys: string[]): string {
	let node = value as Record<string, unknown> | unknown[] | undefined;
	for (const key of keys) {
		node = Array.isArray(node)
			? (node[Number(key)] as never)
			: ((node as Record<string, unknown> | undefined)?.[key] as never);
	}
	return Array.isArray(node) ? 'array' : node === null ? 'null' : typeof node;
}

describe('Webflow API contract', () => {
	it('GET /token/introspect has the fields used to connect a site', () => {
		const sample = sampleFromSchema(spec, responseSchema('get', '/token/introspect'));
		expect(typeAt(sample, ['authorization', 'scope'])).toBe('string');
		expect(typeAt(sample, ['authorization', 'authorizedTo', 'siteIds'])).toBe('array');
		expect(typeAt(sample, ['authorization', 'rateLimit'])).toBe('number');
	});

	it('GET /sites has the fields shown in the site picker', () => {
		const sample = sampleFromSchema(spec, responseSchema('get', '/sites'));
		for (const key of ['id', 'displayName', 'shortName', 'workspaceId', 'previewUrl']) {
			expect(typeAt(sample, ['sites', '0', key]), key).toBe('string');
		}
		expect(typeAt(sample, ['sites', '0', 'customDomains'])).toBe('array');
		expect(typeAt(sample, ['sites', '0', 'locales', 'secondary'])).toBe('array');
	});

	it('still publishes the endpoints the build plan maps', () => {
		const paths = Object.keys(spec.paths as object);
		expect(paths.length).toBeGreaterThanOrEqual(105);
		for (const p of [
			'/collections/{collection_id}/items/insert',
			'/sites/{site_id}/publish',
			'/pages/{page_id}/dom',
			'/sites/{site_id}/comments'
		]) {
			expect(paths).toContain(p);
		}
	});
});
