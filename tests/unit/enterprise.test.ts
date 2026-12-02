// Enterprise SEO settings: checks on redirects, robots.txt and well-known files, telling which
// parts a site has, the calls against the mock, and who may see and change them.
import { describe, expect, it } from 'vitest';
import * as schema from '../../src/lib/server/db/schema';
import { createWebflowClient } from '../../src/lib/server/webflow/client';
import { createMockWebflow } from '../mock-webflow/mock';
import { buildMockCms } from '../mock-webflow/cms';
import { database } from './cms-fixture';
import {
	ENTERPRISE_PROBES,
	NOT_ENTERPRISE,
	followRedirect,
	formatRobots,
	fromProblem,
	parseRedirectList,
	parseRobots,
	redirectsCsv,
	tidyPath,
	toProblem,
	wellKnownDataProblem,
	wellKnownNameProblem
} from '../../src/lib/enterprise';
import {
	createRedirect,
	deleteRedirect,
	deleteWellKnown,
	itemSitemap,
	listRedirects,
	pageSitemap,
	putWellKnown,
	readEnterprise,
	readLlms,
	readRobotsRules,
	readRobotsText,
	renameSite,
	setItemSitemap,
	setPageSitemap,
	siteEnterprise,
	updateRedirect,
	writeLlms,
	writeRobotsRules,
	writeRobotsText
} from '../../src/lib/server/enterprise/webflow';
import { enterpriseSummary } from '../../src/lib/server/sites';
import {
	mergePolicies,
	normalizePolicy,
	presetPolicy,
	seesEnterprise
} from '../../src/lib/permissions/policy';

const ACME = '6407f0b1a6d5cba5bd2a1e83';
const GLOBEX = '6407f0b1a6d5cba5bd2a1e84';
const PLAIN = '6407f0b1a6d5cba5bd2a1e85';

function setup(
	scopes = [
		'sites:read',
		'sites:write',
		'site_config:read',
		'site_config:write',
		'pages:read',
		'pages:write',
		'cms:read',
		'cms:write'
	]
) {
	const cms = buildMockCms([ACME, GLOBEX]);
	const mock = createMockWebflow({
		cms,
		sites: [
			{
				id: ACME,
				displayName: 'Acme',
				shortName: 'acme',
				enterprise: {
					sitemap: true,
					llms: true,
					robotsContent: true,
					plan: { id: 'hosting-cms-v4', name: 'CMS Hosting' }
				}
			},
			{ id: GLOBEX, displayName: 'Globex' },
			// On Enterprise, outside the betas: robots.txt only as rules.
			{ id: PLAIN, displayName: 'Plain', enterprise: {} }
		],
		tokens: { t: { scopes, siteIds: [ACME, GLOBEX, PLAIN], rateLimit: 10_000 } }
	});
	const client = createWebflowClient({
		token: 't',
		baseUrl: 'https://mock.webflow.test/v2',
		fetch: mock.fetch as typeof fetch
	});
	return { mock, client, cms };
}

async function sites() {
	const { db } = database();
	for (const [id, wf] of [
		['acme', ACME],
		['globex', GLOBEX],
		['plain', PLAIN]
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
	return db;
}

describe('redirect checks', () => {
	it('takes paths on the site as old addresses', () => {
		expect(fromProblem('/old')).toBeNull();
		expect(fromProblem('/blog/(.*)')).toBeNull();
		expect(fromProblem('old')).toMatch(/starting with \//);
		expect(fromProblem('/')).toMatch(/home page/);
		expect(fromProblem('/a b')).toMatch(/spaces/);
		expect(fromProblem('//evil.example')).toMatch(/one \//);
	});

	it('takes paths or web addresses as new addresses', () => {
		expect(toProblem('/new')).toBeNull();
		expect(toProblem('https://example.com/x')).toBeNull();
		expect(toProblem('javascript:alert(1)')).toMatch(/https/);
		expect(toProblem('//example.com')).toMatch(/https/);
		expect(toProblem('')).toMatch(/Enter/);
	});

	it('tidies trailing slashes', () => {
		expect(tidyPath(' /about/ ')).toBe('/about');
		expect(tidyPath('/')).toBe('/');
	});

	it('follows exact redirects and patterns', () => {
		const list = [
			{ id: '1', fromUrl: '/old-about', toUrl: '/about' },
			{ id: '2', fromUrl: '/blog/(.*)', toUrl: '/news/%1' }
		];
		expect(followRedirect('/old-about/', list)?.to).toBe('/about');
		expect(followRedirect('/blog/launch-day?ref=x', list)).toMatchObject({
			to: '/news/launch-day',
			redirect: { id: '2' }
		});
		expect(followRedirect('/pricing', list)).toBeNull();
		// A broken pattern is skipped, not thrown.
		expect(followRedirect('/x', [{ id: '3', fromUrl: '/x(', toUrl: '/y' }])).toBeNull();
	});

	it('reads a pasted list or a spreadsheet', () => {
		const { redirects, problems } = parseRedirectList(
			[
				'Old address,New address',
				'/a,/b',
				'/c /d',
				'"/e"\t"https://example.com/e"',
				'# a comment',
				'',
				'/a /twice',
				'just-one-thing',
				'/f nowhere'
			].join('\n')
		);
		expect(redirects).toEqual([
			{ fromUrl: '/a', toUrl: '/b' },
			{ fromUrl: '/c', toUrl: '/d' },
			{ fromUrl: '/e', toUrl: 'https://example.com/e' }
		]);
		expect(problems.map((p) => p.line)).toEqual([7, 8, 9]);
		expect(problems[0].problem).toMatch(/twice/);
	});

	it('exports a CSV that round-trips', () => {
		const csv = redirectsCsv([{ fromUrl: '/a,b', toUrl: '/c' }]);
		expect(csv).toBe('Old address,New address\n"/a,b",/c\n');
	});
});

describe('robots.txt as rules', () => {
	it('reads groups of crawlers and keeps what rules can hold', () => {
		const text = [
			'# staff only',
			'User-agent: *',
			'User-agent: Bingbot',
			'Disallow: /private/',
			'Allow: /private/press',
			'Crawl-delay: 10',
			'',
			'User-agent: GPTBot',
			'Disallow: /',
			'Sitemap: https://acme.example/sitemap.xml'
		].join('\n');
		const parsed = parseRobots(text);
		expect(parsed.rules).toEqual([
			{ userAgent: '*', allows: ['/private/press'], disallows: ['/private/'] },
			{ userAgent: 'Bingbot', allows: ['/private/press'], disallows: ['/private/'] },
			{ userAgent: 'GPTBot', allows: [], disallows: ['/'] }
		]);
		expect(parsed.sitemap).toBe('https://acme.example/sitemap.xml');
		expect(parsed.dropped).toEqual(['# staff only', 'Crawl-delay: 10']);
		expect(parseRobots(formatRobots(parsed)).rules).toEqual(parsed.rules);
		expect(formatRobots({ rules: [] })).toBe('');
	});
});

describe('well-known files', () => {
	it('allows .txt, .json or no extension', () => {
		expect(wellKnownNameProblem('apple-app-site-association')).toBeNull();
		expect(wellKnownNameProblem('assetlinks.json')).toBeNull();
		expect(wellKnownNameProblem('security.txt')).toBeNull();
		expect(wellKnownNameProblem('page.html')).toMatch(/\.txt or \.json/);
		expect(wellKnownNameProblem('../secret')).toMatch(/slashes/);
		expect(wellKnownNameProblem('')).toMatch(/Enter/);
	});

	it('checks JSON and size', () => {
		expect(wellKnownDataProblem('{"a":1}', 'application/json')).toBeNull();
		expect(wellKnownDataProblem('{a:1}', 'application/json')).toMatch(/JSON/);
		expect(wellKnownDataProblem('Contact: mailto:x@y', 'text/plain')).toBeNull();
		expect(wellKnownDataProblem('x'.repeat(102_400), 'text/plain')).toMatch(/100 KB/);
		expect(wellKnownDataProblem('  ', 'text/plain')).toMatch(/empty/);
	});
});

describe('which Enterprise parts a site has', () => {
	it('reads every part of an Enterprise site, with its plan', async () => {
		const db = await sites();
		const { client } = setup();
		expect(await readEnterprise(db, 'acme', client, ACME)).toEqual({
			enterprise: true,
			robotsText: true,
			llms: true,
			sitemap: true,
			plan: 'CMS Hosting',
			v: ENTERPRISE_PROBES
		});
	});

	it('stops after one request for other sites', async () => {
		const db = await sites();
		const { client, mock } = setup();
		const before = mock.log.length;
		expect(await readEnterprise(db, 'globex', client, GLOBEX)).toEqual(NOT_ENTERPRISE);
		expect(mock.log.length - before).toBe(1);
	});

	it('tells the betas apart', async () => {
		const db = await sites();
		const { client } = setup();
		expect(await readEnterprise(db, 'plain', client, PLAIN)).toMatchObject({
			enterprise: true,
			robotsText: false,
			llms: false,
			sitemap: false
		});
	});

	it('serves the stored copy until it is old or from older probes', async () => {
		const db = await sites();
		const { client, mock } = setup();
		const row = {
			id: 'acme',
			webflowSiteId: ACME,
			enterpriseAt: new Date(),
			enterpriseCache: NOT_ENTERPRISE
		};
		const calls = mock.log.length;
		expect(await siteEnterprise(db, row, async () => client)).toEqual(NOT_ENTERPRISE);
		expect(mock.log.length).toBe(calls);
		const old = { ...row, enterpriseCache: { ...NOT_ENTERPRISE, v: 0 } };
		expect((await siteEnterprise(db, old, async () => client)).enterprise).toBe(true);
		const failing = async () => {
			throw new Error('down');
		};
		expect(await siteEnterprise(db, { ...old, enterpriseAt: null }, failing)).toEqual(
			old.enterpriseCache
		);
	});
});

describe('against the mock', () => {
	it('lists, adds, changes and removes redirects', async () => {
		const { client, mock } = setup();
		const start = await listRedirects(client, ACME);
		expect(start.map((r) => r.fromUrl)).toContain('/old-about');
		const added = await createRedirect(client, ACME, { fromUrl: '/spring-sale', toUrl: '/sale' });
		expect(added.id).toBeTruthy();
		await updateRedirect(client, ACME, added.id, { fromUrl: '/spring-sale', toUrl: '/offers' });
		expect(mock.enterprise.redirects(ACME).find((r) => r.id === added.id)?.toUrl).toBe('/offers');
		await expect(
			createRedirect(client, ACME, { fromUrl: '/old-about', toUrl: '/x' })
		).rejects.toMatchObject({ status: 400 });
		await deleteRedirect(client, ACME, added.id);
		expect(await listRedirects(client, ACME)).toHaveLength(start.length);
		await expect(listRedirects(client, GLOBEX)).rejects.toMatchObject({ status: 403 });
	});

	it('keeps robots.txt as text, or as rules', async () => {
		const { client, mock } = setup();
		expect(await readRobotsText(client, ACME)).toMatch(/GPTBot/);
		await writeRobotsText(client, ACME, '# all welcome\nUser-agent: *\nAllow: /\n');
		expect(mock.enterprise.robots(ACME)).toBe('# all welcome\nUser-agent: *\nAllow: /\n');
		expect(await writeRobotsText(client, ACME, '')).toBe('');

		await expect(readRobotsText(client, PLAIN)).rejects.toMatchObject({ status: 404 });
		await writeRobotsRules(client, PLAIN, {
			rules: [{ userAgent: '*', allows: [], disallows: ['/drafts/'] }],
			sitemap: 'https://plain.example/sitemap.xml'
		});
		expect(await readRobotsRules(client, PLAIN)).toEqual({
			rules: [{ userAgent: '*', allows: [], disallows: ['/drafts/'] }],
			sitemap: 'https://plain.example/sitemap.xml'
		});
	});

	it('needs site_config scopes for robots.txt and llms.txt', async () => {
		const { client } = setup(['sites:read']);
		await expect(readRobotsText(client, ACME)).rejects.toMatchObject({ status: 403 });
		await expect(readLlms(client, ACME)).rejects.toMatchObject({ status: 403 });
	});

	it('saves and clears llms.txt', async () => {
		const { client, mock } = setup();
		expect(await readLlms(client, ACME)).toMatch(/^# Acme/);
		expect(await writeLlms(client, ACME, '# Acme\n')).toBe('# Acme\n');
		expect(await writeLlms(client, ACME, '')).toBe('');
		expect(mock.enterprise.llms(ACME)).toBe('');
	});

	it('sets and removes well-known files', async () => {
		const { client, mock } = setup();
		await putWellKnown(client, ACME, {
			name: 'apple-app-site-association',
			data: '{"applinks":{}}',
			contentType: 'application/json'
		});
		expect(mock.enterprise.wellKnown(ACME).get('apple-app-site-association')?.data).toBe(
			'{"applinks":{}}'
		);
		await expect(
			putWellKnown(client, ACME, { name: 'x.html', data: 'x', contentType: 'text/plain' })
		).rejects.toMatchObject({ status: 400 });
		await deleteWellKnown(client, ACME, ['apple-app-site-association']);
		expect(mock.enterprise.wellKnown(ACME).size).toBe(0);
	});

	it('reads and changes the sitemap for pages and items, per language', async () => {
		const { client, cms } = setup();
		const pages = await pageSitemap(client, ACME, null);
		expect(pages.length).toBeGreaterThan(2);
		// Collection templates, archived and utility pages aren't listed.
		expect(pages.some((p) => p.slug === '404' || p.slug.startsWith('detail_'))).toBe(false);
		await setPageSitemap(client, ACME, null, [{ id: pages[0].id, included: false }]);
		expect((await pageSitemap(client, ACME, null))[0].included).toBe(false);
		expect((await pageSitemap(client, ACME, 'fr-locale'))[0].included).toBe(false);
		await setPageSitemap(client, ACME, 'fr-locale', [{ id: pages[0].id, included: true }]);
		expect((await pageSitemap(client, ACME, 'fr-locale'))[0].included).toBe(true);
		expect((await pageSitemap(client, ACME, null))[0].included).toBe(false);

		const posts = cms.find((c) => c.siteId === ACME && c.items.length > 100)!;
		const items = await itemSitemap(client, posts.id, null);
		expect(items.length).toBe(posts.items.filter((i) => !i.isArchived).length);
		// More than 100, so it goes in two requests.
		expect(items.length).toBeGreaterThan(100);
		const change = items.map((i) => ({ id: i.id, included: false }));
		await setItemSitemap(client, posts.id, null, change);
		const after = await itemSitemap(client, posts.id, null);
		expect(after.filter((i) => !i.included)).toHaveLength(items.length);
		await expect(pageSitemap(client, PLAIN, null)).rejects.toMatchObject({ status: 404 });
	});

	it('renames an Enterprise site only', async () => {
		const { client, mock } = setup();
		expect((await renameSite(client, ACME, 'Acme Inc.')).displayName).toBe('Acme Inc.');
		expect(mock.sites.get(ACME)?.displayName).toBe('Acme Inc.');
		await expect(renameSite(client, GLOBEX, 'x')).rejects.toMatchObject({ status: 403 });
	});
});

describe('who sees SEO settings', () => {
	it('gives presets their rights', () => {
		expect(presetPolicy('manager').enterprise).toEqual({ redirects: 'edit', indexing: 'edit' });
		expect(presetPolicy('editor').enterprise).toEqual({ redirects: 'edit', indexing: 'view' });
		expect(presetPolicy('viewer').enterprise).toEqual({ redirects: 'view', indexing: 'view' });
		expect(seesEnterprise(presetPolicy('author'))).toBe(false);
		expect(seesEnterprise(presetPolicy('reviewer'))).toBe(false);
	});

	it("gives roles saved before their preset's rights, one by one", () => {
		const old = { ...presetPolicy('editor') } as Partial<ReturnType<typeof presetPolicy>>;
		delete old.enterprise;
		expect(normalizePolicy(old, 'editor').enterprise).toEqual({
			redirects: 'edit',
			indexing: 'view'
		});
		expect(normalizePolicy(old, 'author').enterprise).toEqual({
			redirects: 'none',
			indexing: 'none'
		});
		expect(
			normalizePolicy({ ...old, enterprise: { redirects: 'none' } }, 'manager').enterprise
		).toEqual({ redirects: 'none', indexing: 'edit' });
		expect(
			normalizePolicy({ ...old, enterprise: { redirects: 'bogus' } }, 'viewer').enterprise
		).toEqual({ redirects: 'view', indexing: 'view' });
	});

	it('merges to the most of each', () => {
		const a = {
			...presetPolicy('author'),
			enterprise: { redirects: 'edit' as const, indexing: 'none' as const }
		};
		expect(mergePolicies([a, presetPolicy('viewer')]).enterprise).toEqual({
			redirects: 'edit',
			indexing: 'view'
		});
	});

	it('shows the sidebar entry only on Enterprise sites', () => {
		const on = { ...NOT_ENTERPRISE, enterprise: true };
		expect(enterpriseSummary(on, presetPolicy('editor'))).toEqual({
			redirects: 'edit',
			indexing: 'view'
		});
		expect(enterpriseSummary(NOT_ENTERPRISE, presetPolicy('manager'))).toBeNull();
		expect(enterpriseSummary(null, presetPolicy('manager'))).toBeNull();
		expect(enterpriseSummary(on, presetPolicy('author'))).toBeNull();
	});
});
