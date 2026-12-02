// Public endpoints: bodies read only up to their limit, Webflow deliveries trusted only as far
// as they're signed, and review links that can't lead off the reviewed site.
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../../src/lib/server/db/index';

vi.mock('../../src/lib/server/secrets', async () => {
	const { deriveAesKey } = await import('../../src/lib/server/crypto');
	const secret = 'test-secret-that-is-long-enough';
	return {
		requireAppSecret: () => secret,
		webflowTokenKey: () => deriveAesKey(secret, 'webflow-token-encryption/v1')
	};
});

const schema = await import('../../src/lib/server/db/schema');
const { readCapped, readCappedText } = await import('../../src/lib/server/body');
const { signWebhook, verifyDelivery } = await import('../../src/lib/server/webflow/webhooks');
const { encryptString, sha256 } = await import('../../src/lib/server/crypto');
const { webflowTokenKey } = await import('../../src/lib/server/secrets');
const { pageOnSite } = await import('../../src/lib/review/types');
const fixture = await import('./cms-fixture');

const stream = (...parts: string[]) =>
	new ReadableStream<Uint8Array>({
		start(controller) {
			for (const p of parts) controller.enqueue(new TextEncoder().encode(p));
			controller.close();
		}
	});

describe('capped bodies', () => {
	it('reads up to the limit and refuses past it', async () => {
		expect(new TextDecoder().decode((await readCapped(stream('ab', 'cd'), 4))!)).toBe('abcd');
		expect(await readCapped(stream('ab', 'cde'), 4)).toBeNull();
		expect(await readCapped(null, 4)).toEqual(new Uint8Array());
		const declared = new Request('https://x.test/', {
			method: 'POST',
			body: 'tiny',
			headers: { 'content-length': '999999' }
		});
		expect(await readCappedText(declared, 1000)).toBeNull();
		const small = new Request('https://x.test/', { method: 'POST', body: '{"a":1}' });
		expect(await readCappedText(small, 1000)).toBe('{"a":1}');
	});
});

describe('Webflow deliveries', () => {
	async function site(secret: string | null) {
		const db = (await fixture.connected()).db as unknown as Db;
		await db
			.update(schema.sites)
			.set({ hookTokenHash: await sha256('url-secret') })
			.where(eq(schema.sites.id, fixture.SITE));
		await db.insert(schema.webhooks).values({
			id: 'h1',
			siteId: fixture.SITE,
			triggerType: 'form_submission',
			secretCiphertext: secret ? await encryptString(await webflowTokenKey(), secret) : null
		});
		return db;
	}
	const body = '{"triggerType":"form_submission","payload":{}}';
	const now = 1_800_000_000_000;
	const signed = async (secret: string, timestamp = String(now)) =>
		new Headers({
			'x-webflow-timestamp': timestamp,
			'x-webflow-signature': await signWebhook(secret, timestamp, body)
		});
	const check = (db: Db, headers: Headers, token = 'url-secret') =>
		verifyDelivery(db, fixture.SITE, token, body, headers, now).then((r) =>
			r ? { trusted: r.trusted } : null
		);

	it('are trusted when signed with a stored secret, and hints when unsigned', async () => {
		const db = await site('whsec_1');
		expect(await check(db, await signed('whsec_1'))).toEqual({ trusted: true });
		expect(await check(db, new Headers())).toEqual({ trusted: false });
		expect(await check(db, await signed('whsec_1'), 'wrong')).toBeNull();
		expect(await check(db, await signed('someone-else'))).toBeNull();
		expect(await check(db, await signed('whsec_1', 'soon'))).toBeNull();
		expect(await check(db, await signed('whsec_1', String(now - 6 * 60_000)))).toBeNull();
	});

	it('are trusted on the URL secret alone while no webhook has a signing secret', async () => {
		const db = await site(null);
		expect(await check(db, new Headers())).toEqual({ trusted: true });
		expect(await check(db, new Headers(), 'wrong')).toBeNull();
		expect(await check(db, await signed('anything', 'NaN'))).toBeNull();
	});
});

describe('review page links', () => {
	it('stay on the reviewed site', () => {
		const base = 'https://acme.com/';
		expect(pageOnSite('/pricing?x=1#a', base)).toBe('https://acme.com/pricing?x=1#a');
		for (const path of [
			'//evil.example/x',
			'/\\evil.example',
			'https://evil.example/',
			'/\t/evil.example'
		]) {
			expect(pageOnSite(path, base), path).toBeNull();
		}
	});
});
