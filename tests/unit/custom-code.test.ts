// Custom code through the optional Webflow app: Webflow's OAuth screens in the mock, keeping the
// app's credentials and authorizations, the custom code endpoints (app tokens only), how one
// person's change applies to a list someone else may have changed, and who may do it.
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../../src/lib/server/db/index';

const state = vi.hoisted(() => ({ fetch: null as null | typeof fetch }));

vi.mock('../../src/lib/server/secrets', async () => {
	const { deriveAesKey } = await import('../../src/lib/server/crypto');
	const secret = 'test-secret-that-is-long-enough';
	return {
		requireAppSecret: () => secret,
		webflowTokenKey: () => deriveAesKey(secret, 'webflow-token-encryption/v1'),
		webflowAppSecretKey: () => deriveAesKey(secret, 'webflow-app-secret/v1')
	};
});
vi.mock('../../src/lib/server/webflow/access', async () => {
	const { createWebflowClient } = await import('../../src/lib/server/webflow/client');
	const { decryptString } = await import('../../src/lib/server/crypto');
	const { deriveAesKey } = await import('../../src/lib/server/crypto');
	const webflowTokenKey = () =>
		deriveAesKey('test-secret-that-is-long-enough', 'webflow-token-encryption/v1');
	const make = (token: string) =>
		createWebflowClient({
			token,
			baseUrl: 'https://mock.webflow.test/v2',
			fetch: ((...a: Parameters<typeof fetch>) => state.fetch!(...a)) as typeof fetch
		});
	return {
		baseUrlOverride: () => 'https://mock.webflow.test/v2',
		clientForToken: async (token: string) => make(token),
		clientForGrant: async (grant: { tokenCiphertext: string }) =>
			make(await decryptString(await webflowTokenKey(), grant.tokenCiphertext))
	};
});

const schema = await import('../../src/lib/server/db/schema');
const { database } = await import('./cms-fixture');
const { createMockWebflow } = await import('../mock-webflow/mock');
const { MOCK_APP_USER } = await import('../mock-webflow/custom-code');
const { buildMockCms } = await import('../mock-webflow/cms');
const { WebflowApiError, createWebflowClient } =
	await import('../../src/lib/server/webflow/client');
const oauth = await import('../../src/lib/server/webflow/oauth');
const app = await import('../../src/lib/server/webflow-app');
const code = await import('../../src/lib/server/custom-code');
const shared = await import('../../src/lib/custom-code');
const policyLib = await import('../../src/lib/permissions/policy');

const ACME = '6407f0b1a6d5cba5bd2a1e83';
const GLOBEX = '6407f0b1a6d5cba5bd2a1e84';
const CLIENT = { clientId: 'client-id-0001', clientSecret: 'client-secret-0001' };
const APP_SCOPES = ['sites:read', 'custom_code:read', 'custom_code:write', 'authorized_user:read'];
const REDIRECT = 'https://hitchflow.test/oauth/webflow/callback';

function setup() {
	const mock = createMockWebflow({
		cms: buildMockCms([ACME, GLOBEX]),
		apps: [{ ...CLIENT, displayName: 'Acme Site Tools', scopes: [...APP_SCOPES, 'pages:read'] }],
		sites: [
			{ id: ACME, displayName: 'Acme', shortName: 'acme', workspaceId: 'ws1' },
			{ id: GLOBEX, displayName: 'Globex', shortName: 'globex', workspaceId: 'ws1' }
		],
		tokens: {
			site: {
				scopes: ['sites:read', 'pages:read', 'custom_code:read', 'custom_code:write'],
				siteIds: [ACME, GLOBEX],
				rateLimit: 10_000
			},
			app: {
				scopes: APP_SCOPES,
				siteIds: [ACME],
				rateLimit: 10_000,
				app: { id: 'app1', clientId: CLIENT.clientId, displayName: 'Acme Site Tools' },
				user: MOCK_APP_USER
			}
		}
	});
	state.fetch = mock.fetch as typeof fetch;
	vi.stubGlobal('fetch', mock.fetch);
	const client = (token: string) =>
		createWebflowClient({
			token,
			baseUrl: 'https://mock.webflow.test/v2',
			fetch: mock.fetch as typeof fetch
		});
	return { mock, client };
}

async function sites() {
	const { db } = database();
	await db.insert(schema.users).values({
		id: 'owner',
		email: 'owner@example.com',
		name: 'Owner',
		role: 'owner'
	});
	for (const [id, wf] of [
		['acme', ACME],
		['globex', GLOBEX]
	]) {
		await db.insert(schema.sites).values({
			id,
			webflowSiteId: wf,
			name: id,
			tokenCiphertext: 'x',
			tokenFingerprint: id,
			scopes: []
		});
	}
	// The fixture speaks SQLite through Drizzle's proxy; the queries are the same as on D1.
	return db as unknown as Db;
}

/** Goes through the mock's authorize page like a person, for the given sites. */
async function approve(
	mock: ReturnType<typeof setup>['mock'],
	siteIds: string[],
	decision = 'allow'
) {
	const url = oauth.authorizeUrl({
		region: 'us',
		clientId: CLIENT.clientId,
		redirectUri: REDIRECT,
		state: 's1'
	});
	const pageRes = await mock.fetch(url);
	expect(pageRes.status).toBe(200);
	const form = new URLSearchParams({
		client_id: CLIENT.clientId,
		redirect_uri: REDIRECT,
		scope: APP_SCOPES.join(' '),
		state: 's1',
		decision
	});
	for (const id of siteIds) form.append('site', id);
	const res = await mock.fetch('https://mock.webflow.test/oauth/authorize', {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: form.toString()
	});
	expect(res.status).toBe(302);
	return new URL(res.headers.get('location')!);
}

async function failure(p: Promise<unknown>): Promise<InstanceType<typeof WebflowApiError>> {
	try {
		await p;
	} catch (e) {
		if (e instanceof WebflowApiError) return e;
		throw e;
	}
	throw new Error('expected Webflow to refuse');
}

describe('authorizing the Webflow app', () => {
	it('sends people to Webflow with the scopes, the callback and a state', () => {
		const url = new URL(
			oauth.authorizeUrl({ region: 'us', clientId: 'abc', redirectUri: REDIRECT, state: 'xyz' })
		);
		expect(url.origin + url.pathname).toBe('https://mock.webflow.test/oauth/authorize');
		expect(url.searchParams.get('response_type')).toBe('code');
		expect(url.searchParams.get('client_id')).toBe('abc');
		expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT);
		expect(url.searchParams.get('state')).toBe('xyz');
		expect(url.searchParams.get('scope')).toBe(APP_SCOPES.join(' '));
		// Spaces as %20, as in Webflow's examples.
		expect(url.search).toContain('scope=sites%3Aread%20custom_code%3Aread');
		expect(oauth.callbackUrl(new URL('https://app.example.com/sites?x=1'))).toBe(
			'https://app.example.com/oauth/webflow/callback'
		);
	});

	it('shows the sites to choose, and refuses scopes the app was not given', async () => {
		const { mock } = setup();
		const url = oauth.authorizeUrl({
			region: 'us',
			clientId: CLIENT.clientId,
			redirectUri: REDIRECT,
			state: 's'
		});
		const html = await (await mock.fetch(url)).text();
		expect(html).toContain('Authorize Acme Site Tools');
		expect(html).toContain('Globex');
		const extra = url.replace('authorized_user%3Aread', 'cms%3Awrite');
		expect((await mock.fetch(extra)).status).toBe(400);
		const unknown = url.replace(CLIENT.clientId, 'nope');
		expect((await mock.fetch(unknown)).status).toBe(400);
	});

	it('swaps the code for a token once, and keeps who approved it and the sites it reaches', async () => {
		const { mock } = setup();
		const db = await sites();
		const back = await approve(mock, [ACME]);
		expect(back.origin + back.pathname).toBe(REDIRECT);
		expect(back.searchParams.get('state')).toBe('s1');
		const codeParam = back.searchParams.get('code')!;

		await expect(
			oauth.exchangeCode({
				region: 'us',
				...CLIENT,
				clientSecret: 'wrong',
				code: codeParam,
				redirectUri: REDIRECT
			})
		).rejects.toMatchObject({ code: 'invalid_client' });
		const token = await oauth.exchangeCode({
			region: 'us',
			...CLIENT,
			code: codeParam,
			redirectUri: REDIRECT
		});
		expect(token).toMatch(/^mock-app-token-/);
		// A code works once.
		await expect(
			oauth.exchangeCode({ region: 'us', ...CLIENT, code: codeParam, redirectUri: REDIRECT })
		).rejects.toMatchObject({ code: 'invalid_grant' });

		const grant = await app.storeGrant(db, 'owner', {
			region: 'us',
			clientId: CLIENT.clientId,
			token
		});
		expect(grant.appName).toBe('Acme Site Tools');
		expect(grant.authorizedBy).toEqual({
			id: MOCK_APP_USER.id,
			email: 'dana@acme.test',
			name: 'Dana Designer'
		});
		expect(grant.sites.map((s) => s.id)).toEqual(['acme']);
		expect(grant.elsewhere).toBe(0);
		expect(grant.missingScopes).toEqual([]);
		const rows = await db
			.select({ id: schema.sites.id, grant: schema.sites.appGrantId })
			.from(schema.sites);
		expect(rows.find((r) => r.id === 'acme')?.grant).toBe(grant.id);
		expect(rows.find((r) => r.id === 'globex')?.grant).toBeNull();
		// The token is kept encrypted.
		const stored = await db.select().from(schema.webflowAppGrants).get();
		expect(stored?.tokenCiphertext).not.toContain(token);
		const appClient = await app.appClientForSite(db, { appGrantId: grant.id });
		expect(await code.registeredScripts(appClient!.client, ACME)).toEqual([]);
	});

	it('says so when the person refuses', async () => {
		const { mock } = setup();
		const back = await approve(mock, [ACME], 'deny');
		expect(back.searchParams.get('error')).toBe('access_denied');
		expect(back.searchParams.get('state')).toBe('s1');
		expect(back.searchParams.get('code')).toBeNull();
	});

	it('replaces an older authorization, revoking it, and links sites connected later', async () => {
		const { mock } = setup();
		const db = await sites();
		await app.saveAppCredentials(db, 'owner', { region: 'us', ...CLIENT });
		const first = await oauth.exchangeCode({
			region: 'us',
			...CLIENT,
			code: (await approve(mock, [ACME])).searchParams.get('code')!,
			redirectUri: REDIRECT
		});
		const one = await app.storeGrant(db, 'owner', {
			region: 'us',
			clientId: CLIENT.clientId,
			token: first
		});
		const second = await oauth.exchangeCode({
			region: 'us',
			...CLIENT,
			code: (await approve(mock, [ACME, GLOBEX])).searchParams.get('code')!,
			redirectUri: REDIRECT
		});
		const two = await app.storeGrant(db, 'owner', {
			region: 'us',
			clientId: CLIENT.clientId,
			token: second
		});
		expect(two.sites.map((s) => s.id).sort()).toEqual(['acme', 'globex']);
		const grants = await db.select().from(schema.webflowAppGrants);
		expect(grants.map((g) => g.id)).toEqual([two.id]);
		// The first token was revoked in Webflow.
		const refused = await failure(
			createWebflowClient({
				token: first,
				baseUrl: 'https://mock.webflow.test/v2',
				fetch: mock.fetch as typeof fetch
			}).introspect()
		);
		expect(refused.status).toBe(401);
		void one;

		// A site connected afterwards that the authorization reaches is linked to it.
		await db.update(schema.sites).set({ appGrantId: null }).where(eq(schema.sites.id, 'globex'));
		await app.linkAppGrants(db);
		const globex = await db.select().from(schema.sites).where(eq(schema.sites.id, 'globex')).get();
		expect(globex?.appGrantId).toBe(two.id);

		// Disconnecting revokes it and unlinks the sites.
		await app.disconnectGrant(db, two.id);
		expect((await db.select().from(schema.webflowAppGrants)).length).toBe(0);
		expect((await db.select().from(schema.sites)).every((s) => s.appGrantId === null)).toBe(true);
		expect(
			(
				await failure(
					createWebflowClient({
						token: second,
						baseUrl: 'https://mock.webflow.test/v2',
						fetch: mock.fetch as typeof fetch
					}).introspect()
				)
			).status
		).toBe(401);
	});

	it('keeps the client secret encrypted, and keeps it when only the id is saved again', async () => {
		const db = await sites();
		await app.saveAppCredentials(db, 'owner', { region: 'us', ...CLIENT });
		const row = await db.select().from(schema.webflowApps).get();
		expect(row?.secretCiphertext).not.toContain(CLIENT.clientSecret);
		expect(await app.appCredentials(db, 'us')).toEqual({ region: 'us', ...CLIENT });
		expect(await app.appCredentials(db, 'eu')).toBeNull();
		const same = await app.saveAppCredentials(db, 'owner', {
			region: 'us',
			clientId: CLIENT.clientId,
			clientSecret: null
		});
		expect(same.changedApp).toBe(false);
		expect((await app.appCredentials(db, 'us'))?.clientSecret).toBe(CLIENT.clientSecret);
		const other = await app.saveAppCredentials(db, 'owner', {
			region: 'us',
			clientId: 'another-app',
			clientSecret: null
		});
		expect(other.changedApp).toBe(true);
		await expect(
			app.saveAppCredentials(db, 'owner', { region: 'eu', clientId: 'eu-app', clientSecret: null })
		).rejects.toThrow(/secret/);
		await app.removeApp(db, 'us');
		expect(await app.appCredentials(db, 'us')).toBeNull();
	});
});

describe('custom code endpoints', () => {
	it('only answer an app token', async () => {
		const { client } = setup();
		const e = await failure(code.registeredScripts(client('site'), ACME));
		expect(e.status).toBe(403);
		expect(e.message).toMatch(/OAuth/);
		const who = await failure(client('site').request('GET', '/token/authorized_by'));
		expect(who.status).toBe(403);
		// Sites the app wasn't approved for can't be found.
		expect((await failure(code.registeredScripts(client('app'), GLOBEX))).status).toBe(404);
	});

	it('register inline and hosted scripts with Webflow’s rules', async () => {
		const { client } = setup();
		const c = client('app');
		const inline = await code.registerInline(c, ACME, {
			displayName: 'Chat Widget',
			version: '1.0.0',
			sourceCode: 'console.log(1)',
			canCopy: false
		});
		expect(inline).toMatchObject({
			id: 'chat_widget',
			displayName: 'Chat Widget',
			version: '1.0.0'
		});
		expect(inline.id).toBe(shared.idOf('Chat Widget'));
		expect(
			(
				await failure(
					code.registerInline(c, ACME, {
						displayName: 'Chat Widget',
						version: '1.0.0',
						sourceCode: 'x',
						canCopy: false
					})
				)
			).status
		).toBe(409);
		expect(
			(
				await failure(
					code.registerInline(c, ACME, {
						displayName: 'Bad-name!',
						version: '1.0.0',
						sourceCode: 'x',
						canCopy: false
					})
				)
			).status
		).toBe(400);
		expect(
			(
				await failure(
					code.registerInline(c, ACME, {
						displayName: 'Chat Widget',
						version: 'one',
						sourceCode: 'x',
						canCopy: false
					})
				)
			).status
		).toBe(400);
		expect(
			(
				await failure(
					code.registerInline(c, ACME, {
						displayName: 'Long',
						version: '1.0.0',
						sourceCode: 'x'.repeat(2001),
						canCopy: false
					})
				)
			).status
		).toBe(400);
		const hosted = await code.registerHosted(c, ACME, {
			displayName: 'Slider',
			version: '2.1.0',
			hostedLocation: 'https://cdn.example.com/slider@2.1.0.js',
			integrityHash: 'sha384-abc123+/=',
			canCopy: true
		});
		expect(hosted).toMatchObject({
			id: 'slider',
			canCopy: true,
			integrityHash: 'sha384-abc123+/='
		});
		expect(
			(
				await failure(
					code.registerHosted(c, ACME, {
						displayName: 'Slider',
						version: '2.2.0',
						hostedLocation: 'https://x.test/a.js',
						integrityHash: 'md5-x',
						canCopy: false
					})
				)
			).status
		).toBe(400);
		const all = await code.registeredScripts(c, ACME);
		expect(all.map((s) => `${s.id}@${s.version}`).sort()).toEqual([
			'chat_widget@1.0.0',
			'slider@2.1.0'
		]);
	});

	it('apply scripts to the site and to pages, and list where they are', async () => {
		const { client } = setup();
		const c = client('app');
		await code.registerInline(c, ACME, {
			displayName: 'Chat',
			version: '1.0.0',
			sourceCode: 'a()',
			canCopy: false
		});
		await code.registerInline(c, ACME, {
			displayName: 'Chat',
			version: '1.0.1',
			sourceCode: 'b()',
			canCopy: false
		});
		const { pages } = await client('site').request<{ pages: { id: string }[] }>(
			'GET',
			`/sites/${ACME}/pages`
		);
		const page = pages[0].id;
		expect((await code.appliedScripts(c, ACME, null)).scripts).toEqual([]);
		const site = await code.putScripts(c, ACME, null, [
			{ id: 'chat', version: '1.0.0', location: 'footer', attributes: { defer: '' } }
		]);
		expect(site.scripts).toEqual([
			{ id: 'chat', version: '1.0.0', location: 'footer', attributes: { defer: '' } }
		]);
		await code.putScripts(c, ACME, page, [
			{ id: 'chat', version: '1.0.1', location: 'header', attributes: {} }
		]);
		const blocks = await code.scriptBlocks(c, ACME);
		expect(blocks.map((b) => b.pageId)).toEqual([null, page]);
		expect(blocks[1].scripts[0].version).toBe('1.0.1');
		// Only registered versions can be applied.
		expect(
			(
				await failure(
					code.putScripts(c, ACME, null, [
						{ id: 'chat', version: '9.9.9', location: 'header', attributes: {} }
					])
				)
			).status
		).toBe(400);
		// An empty list removes the app's code there.
		await code.putScripts(c, ACME, page, []);
		expect((await code.scriptBlocks(c, ACME)).map((b) => b.pageId)).toEqual([null]);
	});
});

describe('changing a list someone else may have changed', () => {
	const chat = { id: 'chat', version: '1.0.0', location: 'footer' as const, attributes: {} };
	const map = {
		id: 'map',
		version: '2.0.0',
		location: 'header' as const,
		attributes: { async: '' }
	};

	it('adds, changes and removes when the script is as the person saw it', () => {
		expect(shared.applyChange([chat], { kind: 'set', entry: map, expected: null })).toEqual({
			kind: 'ok',
			scripts: [chat, map],
			unchanged: false
		});
		const newer = { ...chat, version: '1.0.1' };
		expect(shared.applyChange([chat, map], { kind: 'set', entry: newer, expected: chat })).toEqual({
			kind: 'ok',
			scripts: [newer, map],
			unchanged: false
		});
		expect(shared.applyChange([chat, map], { kind: 'remove', id: 'chat', expected: chat })).toEqual(
			{
				kind: 'ok',
				scripts: [map],
				unchanged: false
			}
		);
		expect(shared.applyChange([chat], { kind: 'set', entry: chat, expected: null })).toMatchObject({
			kind: 'ok',
			unchanged: true
		});
	});

	it('refuses when someone changed or removed it meanwhile', () => {
		const theirs = { ...chat, location: 'header' as const };
		expect(
			shared.applyChange([theirs], {
				kind: 'set',
				entry: { ...chat, version: '1.0.1' },
				expected: chat
			})
		).toEqual({ kind: 'conflict', current: theirs });
		// Someone added it while this person was adding it differently.
		expect(shared.applyChange([theirs], { kind: 'set', entry: chat, expected: null })).toEqual({
			kind: 'conflict',
			current: theirs
		});
		expect(shared.applyChange([], { kind: 'set', entry: chat, expected: theirs })).toEqual({
			kind: 'conflict',
			current: null
		});
		expect(shared.applyChange([theirs], { kind: 'remove', id: 'chat', expected: chat })).toEqual({
			kind: 'conflict',
			current: theirs
		});
		expect(shared.applyChange([map], { kind: 'remove', id: 'chat', expected: chat })).toEqual({
			kind: 'gone'
		});
		// Attributes in another order are the same.
		expect(
			shared.sameEntry(
				{ ...map, attributes: { a: '1', b: '2' } },
				{ ...map, attributes: { b: '2', a: '1' } }
			)
		).toBe(true);
	});

	it('prepares code and versions the way Webflow wants them', () => {
		expect(shared.inlineSource('  <script>\nalert(1)\n</script> ')).toBe('alert(1)');
		expect(shared.inlineSource('<script type="module">x()</script>')).toBe('x()');
		expect(shared.inlineSource('a();</script><script>b()')).toBeNull();
		expect(shared.nextVersion([])).toBe('1.0.0');
		expect(shared.nextVersion(['1.0.0', '1.10.0', '1.2.3'])).toBe('1.10.1');
		expect(['1.10.0', '1.2.0', '1.9.9'].sort(shared.compareVersions)).toEqual([
			'1.2.0',
			'1.9.9',
			'1.10.0'
		]);
		expect(shared.idOf('CMS Slider')).toBe('cms_slider');
		expect(shared.SEMVER.test('1.0.0-beta.1')).toBe(true);
		expect(shared.DISPLAY_NAME.test('Form uploads')).toBe(true);
		expect(shared.DISPLAY_NAME.test('x'.repeat(51))).toBe(false);
	});
});

describe('hosted scripts', () => {
	it('are pinned to their contents with a SHA-384 hash', async () => {
		const body = 'console.log("hi")';
		vi.stubGlobal('fetch', async () => new Response(body));
		const expected = `sha384-${Buffer.from(await crypto.subtle.digest('SHA-384', new TextEncoder().encode(body))).toString('base64')}`;
		expect(await code.integrityOf('https://cdn.example.com/a.js', false)).toEqual({
			hash: expected,
			bytes: body.length
		});
		const failed = async (address: string, allowLocal: boolean) => {
			const res = await code.integrityOf(address, allowLocal);
			return 'error' in res ? res.error : null;
		};
		expect(await failed('http://cdn.example.com/a.js', false)).toMatch(/https/);
		expect(await failed('http://localhost:8791/a.js', false)).toBeTruthy();
		expect(await code.integrityOf('http://localhost:8791/a.js', true)).toEqual({
			hash: expected,
			bytes: body.length
		});
		vi.stubGlobal('fetch', async () => new Response('nope', { status: 404 }));
		expect(await failed('https://cdn.example.com/a.js', false)).toMatch(/404/);
		vi.unstubAllGlobals();
	});
});

describe('custom code rights', () => {
	it('belong to managers by default; roles saved before keep their preset’s', () => {
		expect(policyLib.presetPolicy('manager').customCode).toBe('edit');
		expect(policyLib.presetPolicy('admin').customCode).toBe('edit');
		for (const p of ['editor', 'author', 'reviewer', 'viewer'] as const) {
			expect(policyLib.presetPolicy(p).customCode).toBe('none');
		}
		const { customCode: _, ...before } = policyLib.presetPolicy('manager');
		expect(policyLib.normalizePolicy(before, 'manager').customCode).toBe('edit');
		expect(policyLib.normalizePolicy(before, 'editor').customCode).toBe('none');
		expect(policyLib.normalizePolicy({ ...before, customCode: 'view' }, 'editor').customCode).toBe(
			'view'
		);
		expect(policyLib.normalizePolicy({ ...before, customCode: 'bogus' }, 'editor').customCode).toBe(
			'none'
		);
		const merged = policyLib.mergePolicies([
			{ ...policyLib.presetPolicy('viewer'), customCode: 'view' },
			policyLib.presetPolicy('editor')
		]);
		expect(merged.customCode).toBe('view');
		expect(policyLib.seesCustomCode(merged)).toBe(true);
		expect(policyLib.seesCustomCode(policyLib.presetPolicy('editor'))).toBe(false);
	});
});
