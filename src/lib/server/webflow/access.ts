// Webflow clients for a connected site or a raw token. Worker-safe (no SvelteKit imports),
// so the sync Workflow and SvelteKit share it.
import { env } from 'cloudflare:workers';
import { decryptString, sha256 } from '../crypto';
import type * as schema from '../db/schema';
import { webflowTokenKey } from '../secrets';
import { createWebflowClient, type Gate } from './client';
import type { WebflowRegion } from './types';

/**
 * For local development and tests only: `WEBFLOW_API_BASE` points every client at the mock
 * API (tests/mock-webflow/server.ts). Never set it on a real deployment.
 */
export function baseUrlOverride(): string | undefined {
	return (env as unknown as { WEBFLOW_API_BASE?: string }).WEBFLOW_API_BASE || undefined;
}

export function gateFor(fingerprint: string): Gate {
	const stub = env.WEBFLOW_GATE.get(env.WEBFLOW_GATE.idFromName(fingerprint)) as unknown as Gate;
	return {
		acquire: (priority, cost) => stub.acquire(priority, cost),
		report: (input) => stub.report(input)
	};
}

export async function clientForToken(token: string, region: WebflowRegion) {
	return createWebflowClient({
		token,
		region,
		baseUrl: baseUrlOverride(),
		gate: gateFor(await sha256(token))
	});
}

export async function clientForSite(
	site: Pick<schema.Site, 'tokenCiphertext' | 'tokenFingerprint' | 'region'>
) {
	const token = await decryptString(await webflowTokenKey(), site.tokenCiphertext);
	return createWebflowClient({
		token,
		region: site.region,
		baseUrl: baseUrlOverride(),
		gate: gateFor(site.tokenFingerprint)
	});
}

/** A client for a Webflow app authorization (custom code), with its own rate limit. */
export async function clientForGrant(
	grant: Pick<schema.WebflowAppGrant, 'tokenCiphertext' | 'tokenFingerprint' | 'region'>
) {
	const token = await decryptString(await webflowTokenKey(), grant.tokenCiphertext);
	return createWebflowClient({
		token,
		region: grant.region,
		baseUrl: baseUrlOverride(),
		gate: gateFor(grant.tokenFingerprint)
	});
}
