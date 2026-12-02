// Analytics (Analyze, AEO, Optimize): report windows in the viewer's time zone, the one-at-a-time
// 429s, telling which products a site has, the D1 report cache, and who may see the dashboards.
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import * as schema from '../../src/lib/server/db/schema';
import { createWebflowClient, WebflowApiError } from '../../src/lib/server/webflow/client';
import { createMockWebflow } from '../mock-webflow/mock';
import { database } from './cms-fixture';
import {
	change,
	formatChange,
	formatDuration,
	NO_ANALYTICS,
	rangeWindow,
	safeTimeZone
} from '../../src/lib/analytics';
import {
	cachedReport,
	call,
	pruneReportCache,
	readAnalytics,
	REPORT_KEEP_MS,
	siteAnalytics
} from '../../src/lib/server/analytics/webflow';
import { analyticsSummary } from '../../src/lib/server/sites';
import { mergePolicies, normalizePolicy, presetPolicy } from '../../src/lib/permissions/policy';

const ACME = '6407f0b1a6d5cba5bd2a1e83';
const GLOBEX = '6407f0b1a6d5cba5bd2a1e84';
const ALL = { analyze: true, aeo: true, optimize: true, recommendations: true, brand: 'Acme' };

function setup(
	options: {
		scopes?: string[];
		delayMs?: number;
		fetch?: (input: URL, init: RequestInit) => Promise<Response> | null;
	} = {}
) {
	const mock = createMockWebflow({
		analyticsDelayMs: options.delayMs ?? 0,
		sites: [
			{ id: ACME, displayName: 'Acme', analytics: ALL },
			{ id: GLOBEX, displayName: 'Globex' }
		],
		tokens: {
			t: {
				scopes: options.scopes ?? ['sites:read', 'recommendations:read'],
				siteIds: [ACME, GLOBEX],
				rateLimit: 10_000
			}
		}
	});
	const reports: (number | null)[] = [];
	const client = createWebflowClient({
		token: 't',
		baseUrl: 'https://mock.webflow.test/v2',
		fetch: ((input: URL, init: RequestInit) =>
			options.fetch?.(input, init) ?? mock.fetch(input, init)) as typeof fetch,
		gate: {
			acquire: () => ({ ok: true as const, retryInMs: 0 }),
			report: (r) => void reports.push(r.retryAfterSec ?? null)
		}
	});
	return { mock, client, reports };
}

async function sites() {
	const { db } = database();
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
	return db;
}

describe('report windows', () => {
	it('covers whole days in the viewer’s time zone, today included', () => {
		const now = Date.parse('2026-12-02T10:00:00Z');
		expect(rangeWindow(7, 'UTC', now)).toEqual({
			startTime: '2026-11-26T00:00:00Z',
			endTime: '2026-12-03T00:00:00Z'
		});
		expect(rangeWindow(7, 'UTC', now, 1)).toEqual({
			startTime: '2026-11-19T00:00:00Z',
			endTime: '2026-11-26T00:00:00Z'
		});
		// 3am UTC is still the evening before in Los Angeles.
		expect(rangeWindow(1, 'America/Los_Angeles', Date.parse('2026-12-02T03:00:00Z'))).toEqual({
			startTime: '2026-12-01T08:00:00Z',
			endTime: '2026-12-02T08:00:00Z'
		});
		// Across the end of daylight saving time, each end keeps its own offset.
		expect(rangeWindow(90, 'America/Los_Angeles', Date.parse('2026-12-02T20:00:00Z'))).toEqual({
			startTime: '2026-09-04T07:00:00Z',
			endTime: '2026-12-03T08:00:00Z'
		});
		expect(rangeWindow(7, 'Asia/Kolkata', now).endTime).toBe('2026-12-02T18:30:00Z');
	});

	it('falls back to UTC for a time zone it doesn’t know', () => {
		expect(safeTimeZone('Europe/Berlin')).toBe('Europe/Berlin');
		expect(safeTimeZone('Mars/Olympus_Mons')).toBe('UTC');
		expect(safeTimeZone(null)).toBe('UTC');
		expect(safeTimeZone('x'.repeat(80))).toBe('UTC');
	});

	it('describes changes and durations', () => {
		expect(change(120, 100)).toBeCloseTo(0.2);
		expect(change(5, 0)).toBeNull();
		expect(change(5, null)).toBeNull();
		expect(formatChange(0.124)).toBe('+12%');
		expect(formatChange(-0.03)).toBe('−3%');
		expect(formatChange(0.001)).toBe('±0%');
		expect(formatDuration(45)).toBe('45s');
		expect(formatDuration(125)).toBe('2m 5s');
		expect(formatDuration(120)).toBe('2m');
	});
});

describe('one analytics request at a time', () => {
	it('waits for the other request instead of pausing the whole token', async () => {
		const { client, reports } = setup({ delayMs: 40 });
		const path = `/sites/${ACME}/analyze/goals`;
		const [a, b] = await Promise.all([
			call<{ goals: unknown[] }>(client, path),
			call<{ goals: unknown[] }>(
				client,
				path,
				{},
				{ sleep: (ms) => new Promise((r) => setTimeout(r, ms / 10)) }
			)
		]);
		expect(a.goals.length).toBeGreaterThan(0);
		expect(b.goals).toEqual(a.goals);
		// The 429 was seen, but not passed to the shared gate as a rate-limit pause.
		expect(reports.every((r) => r === null)).toBe(true);
	});

	it('gives up with a clear message when Webflow stays busy', async () => {
		let sent = 0;
		const { client } = setup({
			fetch: () => {
				sent++;
				return Promise.resolve(
					new Response(
						JSON.stringify({ code: 'too_many_requests', message: 'Too Many Requests' }),
						{
							status: 429,
							headers: { 'retry-after': '1', 'content-type': 'application/json' }
						}
					)
				);
			}
		});
		const waits: number[] = [];
		const error = await call(
			client,
			`/sites/${ACME}/analyze/goals`,
			{},
			{
				maxWaitMs: 5_000,
				sleep: async (ms) => void waits.push(ms)
			}
		).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(WebflowApiError);
		expect((error as WebflowApiError).code).toBe('analytics_busy');
		expect(sent).toBe(waits.length + 1);
		expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(5_000);
		expect(Math.min(...waits)).toBeGreaterThanOrEqual(800 * 0.8);
	});

	it('passes other errors straight through', async () => {
		const { client } = setup();
		const error = await call(client, `/sites/${GLOBEX}/analyze/goals`).catch((e: unknown) => e);
		expect((error as WebflowApiError).status).toBe(403);
	});

	it('sends array filters as repeated keys', async () => {
		const seen: string[] = [];
		const { client, mock } = setup({
			fetch: (input, init) => (seen.push(String(input)), mock.fetch(input, init))
		});
		await call(client, `/sites/${ACME}/aeo/reports/bot_traffic`, {
			startTime: '2026-11-01T00:00:00Z',
			endTime: '2026-11-08T00:00:00Z',
			answerEngines: ['claude', 'gemini']
		});
		expect(seen[0]).toContain('answerEngines=claude&answerEngines=gemini');
	});
});

describe('which analytics products a site has', () => {
	it('reads them from Webflow and keeps them on the site', async () => {
		const db = await sites();
		const { client } = setup();
		expect(await readAnalytics(db, 'acme', client, ACME)).toEqual({
			analyze: true,
			aeo: true,
			optimizeId: 'optz-2a1e83',
			recommendations: true
		});
		expect(await readAnalytics(db, 'globex', client, GLOBEX)).toEqual(NO_ANALYTICS);
		const row = await db.select().from(schema.sites).where(eq(schema.sites.id, 'acme')).get();
		expect(row?.analyticsCache?.analyze).toBe(true);
		expect(row?.analyticsAt).toBeInstanceOf(Date);
	});

	it('treats a token without the beta scope as having no recommendations', async () => {
		const db = await sites();
		const { client } = setup({ scopes: ['sites:read'] });
		expect(await readAnalytics(db, 'acme', client, ACME)).toMatchObject({
			analyze: true,
			recommendations: false
		});
	});

	it('keeps what it knew when Webflow fails for another reason', async () => {
		const db = await sites();
		const broken = () =>
			Promise.resolve(new Response('{"code":"internal","message":"boom"}', { status: 500 }));
		const flaky = setup({
			fetch: (input) => (String(input).includes('/aeo/prompts') ? broken() : null)
		});
		const known = { analyze: false, aeo: true, optimizeId: null, recommendations: false };
		expect(await readAnalytics(db, 'acme', flaky.client, ACME, known)).toMatchObject({
			analyze: true,
			aeo: true
		});
		// Nothing known and nothing answered: an error, not "no analytics".
		const down = setup({ fetch: () => broken() });
		await expect(readAnalytics(db, 'acme', down.client, ACME)).rejects.toThrow();
	});

	it('re-reads a stale copy, and falls back to it when Webflow is down', async () => {
		const db = await sites();
		const { client } = setup();
		const stale = {
			id: 'acme',
			webflowSiteId: ACME,
			analyticsCache: NO_ANALYTICS,
			analyticsAt: new Date(Date.now() - 7 * 3600_000)
		};
		expect((await siteAnalytics(db, stale, async () => client)).analyze).toBe(true);
		const recent = { ...stale, analyticsAt: new Date() };
		expect(await siteAnalytics(db, recent, async () => client)).toBe(NO_ANALYTICS);
		expect(
			await siteAnalytics(db, stale, async () => {
				throw new Error('no token');
			})
		).toBe(NO_ANALYTICS);
	});
});

describe('report cache', () => {
	it('serves a recent report from D1 and asks Webflow again once it’s old', async () => {
		const db = await sites();
		let loads = 0;
		const load = async () => ({ n: ++loads });
		const request = ['analyze', { report: 'traffic', range: '7d' }];
		expect((await cachedReport(db, 'acme', request, load)).data).toEqual({ n: 1 });
		expect((await cachedReport(db, 'acme', request, load)).data).toEqual({ n: 1 });
		// Another site, or another request, is its own entry.
		expect((await cachedReport(db, 'globex', request, load)).data).toEqual({ n: 2 });
		expect((await cachedReport(db, 'acme', ['analyze', { range: '28d' }], load)).data).toEqual({
			n: 3
		});
		expect((await cachedReport(db, 'acme', request, load, 0)).data).toEqual({ n: 4 });
		expect((await cachedReport(db, 'acme', request, load)).data).toEqual({ n: 4 });
	});

	it('doesn’t keep errors, and the cron drops old reports', async () => {
		const db = await sites();
		await expect(
			cachedReport(db, 'acme', ['x'], async () => {
				throw new Error('nope');
			})
		).rejects.toThrow('nope');
		expect((await cachedReport(db, 'acme', ['x'], async () => 'ok')).data).toBe('ok');
		await pruneReportCache(db, Date.now() + REPORT_KEEP_MS - 60_000);
		expect(await db.select().from(schema.reportCache).all()).toHaveLength(1);
		await pruneReportCache(db, Date.now() + REPORT_KEEP_MS + 60_000);
		expect(await db.select().from(schema.reportCache).all()).toHaveLength(0);
	});
});

describe('who sees analytics', () => {
	it('gives it to managers, editors and viewers, and keeps it from authors and reviewers', () => {
		for (const base of ['manager', 'editor', 'viewer'] as const) {
			expect(presetPolicy(base).modules.analytics).toBe(true);
		}
		for (const base of ['author', 'reviewer'] as const) {
			expect(presetPolicy(base).modules.analytics).toBe(false);
		}
	});

	it('reads roles saved before analytics as their preset, and keeps a choice once made', () => {
		const old = presetPolicy('editor') as ReturnType<typeof presetPolicy>;
		const { analytics: _analytics, ...before } = old.modules;
		expect(normalizePolicy({ ...old, modules: before as never }, 'editor').modules.analytics).toBe(
			true
		);
		expect(normalizePolicy({ ...old, modules: before as never }, 'author').modules.analytics).toBe(
			false
		);
		expect(
			normalizePolicy({ ...old, modules: { ...old.modules, analytics: false } }, 'editor').modules
				.analytics
		).toBe(false);
		expect(mergePolicies([presetPolicy('author'), presetPolicy('viewer')]).modules.analytics).toBe(
			true
		);
	});

	it('shows the dashboards only when the role allows it and the site has a product', () => {
		const viewer = presetPolicy('viewer');
		const all = { analyze: true, aeo: false, optimizeId: 'o1', recommendations: false };
		expect(analyticsSummary(all, viewer)).toEqual({
			analyze: true,
			aeo: false,
			optimize: true,
			recommendations: false
		});
		expect(analyticsSummary(all, presetPolicy('author'))).toBeNull();
		expect(analyticsSummary(NO_ANALYTICS, viewer)).toBeNull();
		expect(analyticsSummary(null, viewer)).toBeNull();
	});
});

describe('the mock’s reports', () => {
	it('validates windows like Webflow and asks for the brand name', async () => {
		const { client } = setup();
		const errorOf = (path: string, query: Record<string, string>) =>
			call(client, path, query).catch((e: WebflowApiError) => e.code);
		expect(
			await errorOf(`/sites/${ACME}/analyze/reports/traffic`, {
				startTime: '2026-01-01T00:00:00Z',
				endTime: '2026-11-01T00:00:00Z'
			})
		).toBe('time_range_too_wide');
		const noBrand = createMockWebflow({
			sites: [{ id: ACME, displayName: 'Acme', analytics: { ...ALL, brand: null } }],
			tokens: { t: { scopes: ['sites:read'], siteIds: [ACME], rateLimit: 10_000 } }
		});
		const res = await noBrand.fetch(
			`https://x/v2/sites/${ACME}/aeo/reports/visibility?startTime=2026-11-01T00:00:00Z&endTime=2026-11-08T00:00:00Z`,
			{ headers: { authorization: 'Bearer t' } }
		);
		expect(res.status).toBe(400);
		expect(((await res.json()) as { code: string }).code).toBe('brand_not_configured');
	});
});
