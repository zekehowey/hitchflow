// Read-only dashboards for Webflow's analytics products: Analyze (visitors), AEO (how answer
// engines see and cite the site) and Optimize (tests and personalization). Each query is one
// section of a page; Webflow answers one analytics request per token at a time, so the pages ask
// for them one after another, and every report is kept in D1 for a few minutes.
import { query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import * as v from 'valibot';
import { requireSite } from '#lib/server/guard.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import {
	WebflowApiError,
	type RequestOptions,
	type WebflowClient
} from '#lib/server/webflow/client.js';
import {
	aeoExecution,
	aeoExecutions,
	aeoPrompts,
	aeoRecommendations,
	aeoRecommendationSummary,
	aeoReport,
	analyzeGoals as listGoals,
	analyzeReport,
	cachedReport,
	goalPerformance,
	listOptimizations,
	optimizeReport,
	siteAnalytics,
	type AudienceInsights,
	type BotTrafficPagesReport,
	type BotTrafficReport,
	type CitationRateReport,
	type CompetitorCitationsReport,
	type OptimizationStatus,
	type OptimizationSummary,
	type OptimizationTrend,
	type PageFlowReport,
	type ScrollDepthReport,
	type TimeOnPageReport,
	type TopCitedDomainsReport,
	type TopDimensionsReport,
	type TopEventsReport,
	type TopPagesReport,
	type TrafficReport,
	type VisibilityBreakdownReport,
	type VisibilityReport,
	type WindowHeightReport
} from '#lib/server/analytics/webflow.js';
import {
	DEVICES,
	ENGINES,
	isoZ,
	METRICS,
	NO_ANALYTICS,
	RANGES,
	rangeWindow,
	safeTimeZone,
	type Metric,
	type SiteAnalytics,
	type Window
} from '#lib/analytics.js';

type Query = RequestOptions['query'];
type Product = 'analyze' | 'aeo' | 'optimize' | 'recommendations';

const SiteId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const WfId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}$/));
const Cursor = v.optional(v.nullable(v.pipe(v.string(), v.maxLength(500))), null);
const Range = v.picklist(Object.keys(RANGES) as (keyof typeof RANGES)[]);
const Tz = v.optional(v.pipe(v.string(), v.maxLength(64)), 'UTC');
const Device = v.optional(v.nullable(v.picklist(DEVICES)), null);
const Engine = v.optional(v.nullable(v.picklist(ENGINES)), null);
const Common = { siteId: SiteId, range: Range, tz: Tz };

const db = () => getRequestEvent().locals.db;

const PRODUCT_NAME: Record<Product, string> = {
	analyze: 'Webflow Analyze',
	aeo: 'Webflow AEO analytics',
	optimize: 'Webflow Optimize',
	recommendations: 'AEO recommendations'
};

/** The site's analytics, for someone whose role includes them; refused when it lacks `product`. */
async function requireAnalytics(siteId: string, product: Product) {
	const access = await requireSite(siteId);
	if (!access.policy.modules.analytics) error(403, 'Your role does not include analytics.');
	const client = await clientForSite(access.site);
	const analytics: SiteAnalytics = await siteAnalytics(db(), access.site, async () => client).catch(
		() => access.site.analyticsCache ?? NO_ANALYTICS
	);
	const has = product === 'optimize' ? !!analytics.optimizeId : analytics[product];
	if (!has) error(404, `This site doesn’t have ${PRODUCT_NAME[product]}.`);
	return { ...access, client, analytics, wf: access.site.webflowSiteId };
}

function explain(e: unknown, product: Product): never {
	if (e instanceof WebflowApiError) {
		if (e.isAuthError) error(400, "Webflow rejected this site's token. Reconnect the site.");
		if (e.status === 403) {
			error(
				403,
				`Webflow says this site's plan or token doesn't include ${PRODUCT_NAME[product]}.`
			);
		}
		if (e.status === 404) error(404, 'Webflow couldn’t find that.');
		if (e.status === 429) error(429, e.message);
		if (e.status === 400 || e.status === 409) error(400, e.message);
		error(502, 'Webflow didn’t answer. Try again in a moment.');
	}
	throw e;
}

/** Visibility needs the organization's name in the site's settings in Webflow. */
class BrandMissing extends Error {}

/** Runs report loaders one at a time, through the D1 cache; returns when the oldest was fetched. */
function reports(siteId: string, product: Product) {
	let oldest: Date | null = null;
	return {
		async get<T>(request: unknown, load: () => Promise<T>, ttlMs?: number): Promise<T> {
			const { data, fetchedAt } = await cachedReport(
				db(),
				siteId,
				[product, request],
				load,
				ttlMs
			).catch((e: unknown) => {
				if (e instanceof WebflowApiError && e.code === 'brand_not_configured') {
					throw new BrandMissing();
				}
				return explain(e, product);
			});
			if (!oldest || fetchedAt < oldest) oldest = fetchedAt;
			return data;
		},
		get updatedAt() {
			return (oldest ?? new Date()).toISOString();
		}
	};
}

/** The window for a range, and (when Webflow's 100-day limit allows) one twice as long. */
function windows(range: keyof typeof RANGES, tz: string) {
	const days = RANGES[range];
	const now = Date.now();
	const current = rangeWindow(days, tz, now);
	const previous = days * 2 <= 100 ? rangeWindow(days, tz, now, 1) : null;
	return { days, current, previous };
}

const inWindow = (ts: string, w: Window) =>
	Date.parse(ts) >= Date.parse(w.startTime) && Date.parse(ts) < Date.parse(w.endTime);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

// --- Analyze -------------------------------------------------------------------------------

const AnalyzeArgs = v.object({ ...Common, device: Device });

function analyzeFilters(device: string | null) {
	return device ? { deviceType: device } : {};
}

/** Headline numbers and the daily traffic chart, with the period before for comparison. */
export const analyzeSummary = query(AnalyzeArgs, async ({ siteId, range, tz: rawTz, device }) => {
	const { wf, client } = await requireAnalytics(siteId, 'analyze');
	const tz = safeTimeZone(rawTz);
	const { current, previous } = windows(range, tz);
	const span = { startTime: previous?.startTime ?? current.startTime, endTime: current.endTime };
	const filters = analyzeFilters(device);
	const r = reports(siteId, 'analyze');

	type Day = { date: string; count: number };
	const metrics = {} as Record<
		Metric,
		{ total: number; previous: number | null; series: Day[]; previousSeries: Day[] }
	>;
	for (const metric of METRICS) {
		const q: Query = { ...span, metricScope: metric, bucketTimeZone: tz, ...filters };
		const res = await r.get(['traffic', q], () =>
			analyzeReport<TrafficReport>(client, wf, 'traffic', q)
		);
		const now = res.data.filter((p) => inWindow(p.timestamp, current));
		const before = previous ? res.data.filter((p) => inWindow(p.timestamp, previous)) : [];
		// Visitors are counted per day; their daily average compares fairly between periods.
		const total =
			metric === 'user'
				? now.length
					? sum(now.map((p) => p.count)) / now.length
					: 0
				: sum(now.map((p) => p.count));
		const prev = previous
			? metric === 'user'
				? before.length
					? sum(before.map((p) => p.count)) / before.length
					: null
				: sum(before.map((p) => p.count))
			: null;
		metrics[metric] = {
			total,
			previous: prev,
			series: now.map((p) => ({ date: p.timestamp, count: p.count })),
			previousSeries: before.map((p) => ({ date: p.timestamp, count: p.count }))
		};
	}
	const q = { ...current, ...filters };
	const time = await r.get(['time_on_page', q], () =>
		analyzeReport<TimeOnPageReport>(client, wf, 'time_on_page', { ...q, metricScope: 'pageview' })
	);
	const scroll = await r.get(['scroll_depth', q], () =>
		analyzeReport<ScrollDepthReport>(client, wf, 'scroll_depth', q)
	);
	const height = await r.get(['browser_window_height', q], () =>
		analyzeReport<WindowHeightReport>(client, wf, 'browser_window_height', q)
	);
	return {
		window: current,
		previousWindow: previous,
		metrics,
		timeOnPageSeconds: time.data[0]?.averageSeconds ?? null,
		scroll: [...scroll.data].sort((a, b) => b.pageviewSharePercent - a.pageviewSharePercent),
		windowHeight: height.data[0]?.averageBrowserWindowHeightPixels ?? null,
		updatedAt: r.updatedAt
	};
});

/** The most-visited pages, each with its daily page views. */
export const analyzePages = query(
	v.object({
		...AnalyzeArgs.entries,
		sortBy: v.optional(v.picklist(METRICS), 'pageview')
	}),
	async ({ siteId, range, tz: rawTz, device, sortBy }) => {
		const { wf, client } = await requireAnalytics(siteId, 'analyze');
		const tz = safeTimeZone(rawTz);
		const { current } = windows(range, tz);
		const q: Query = {
			...current,
			...analyzeFilters(device),
			sortBy,
			limit: 25,
			'timeseries[bucketTimeZone]': tz
		};
		const r = reports(siteId, 'analyze');
		const res = await r.get(['top_pages', q], () =>
			analyzeReport<TopPagesReport>(client, wf, 'top_pages', q)
		);
		return {
			pages: res.data.map((p) => ({
				pageId: p.pageId,
				title: p.title,
				sessions: p.sessionCount,
				users: p.userCount,
				pageviews: p.pageviewCount,
				collectionId: p.collectionId ?? null,
				itemSlug: p.itemSlug ?? null,
				series: (p.timeseries ?? []).map((t) => t.pageviewCount)
			})),
			updatedAt: r.updatedAt
		};
	}
);

const BREAKDOWNS = ['trafficSource', 'referrer', 'country', 'deviceType', 'utmCampaign'] as const;

/** Where visitors come from: sources, referrers, countries, devices and campaigns. */
export const analyzeSources = query(AnalyzeArgs, async ({ siteId, range, tz: rawTz, device }) => {
	const { wf, client } = await requireAnalytics(siteId, 'analyze');
	const tz = safeTimeZone(rawTz);
	const { current } = windows(range, tz);
	const r = reports(siteId, 'analyze');
	const out = {} as Record<
		(typeof BREAKDOWNS)[number],
		{ key: string; name: string; count: number }[]
	>;
	for (const dimension of BREAKDOWNS) {
		// Splitting by device while filtered to one device says nothing.
		if (dimension === 'deviceType' && device) {
			out[dimension] = [];
			continue;
		}
		const q: Query = {
			...current,
			...analyzeFilters(device),
			dimension,
			metricScope: 'session',
			limit: 8
		};
		const res = await r.get(['top_dimensions', q], () =>
			analyzeReport<TopDimensionsReport>(client, wf, 'top_dimensions', q)
		);
		out[dimension] = res.data.map((d) => ({ key: d.attributeKey, name: d.name, count: d.count }));
	}
	return { ...out, updatedAt: r.updatedAt };
});

/** The events visitors triggered most (clicks, form submissions, custom events). */
export const analyzeEvents = query(AnalyzeArgs, async ({ siteId, range, tz: rawTz, device }) => {
	const { wf, client } = await requireAnalytics(siteId, 'analyze');
	const tz = safeTimeZone(rawTz);
	const { current } = windows(range, tz);
	const q: Query = { ...current, ...analyzeFilters(device), limit: 25 };
	const r = reports(siteId, 'analyze');
	const res = await r.get(['top_events', q], () =>
		analyzeReport<TopEventsReport>(client, wf, 'top_events', q)
	);
	return {
		events: res.data
			.map((e) => ({
				id: e.eventId,
				name: e.name ?? null,
				page: e.pageName ?? null,
				count: e.count
			}))
			.sort((a, b) => b.count - a.count),
		updatedAt: r.updatedAt
	};
});

/** Most goals shown, each needing its own Webflow request. */
const MAX_GOALS = 8;

/** The site's goals and their conversions over the range. */
export const analyzeGoals = query(AnalyzeArgs, async ({ siteId, range, tz: rawTz, device }) => {
	const { wf, client } = await requireAnalytics(siteId, 'analyze');
	const tz = safeTimeZone(rawTz);
	const { current } = windows(range, tz);
	const r = reports(siteId, 'analyze');
	const goals = await r.get(['goals'], () => listGoals(client, wf));
	// Site goals (the site's headline conversions) first.
	const ordered = [...goals].sort((a, b) => Number(b.isSiteGoal) - Number(a.isSiteGoal));
	const shown = [];
	for (const goal of ordered.slice(0, MAX_GOALS)) {
		const q: Query = { ...current, ...analyzeFilters(device), bucketTimeZone: tz };
		const res = await r.get(['goal', goal.goalId, q], () =>
			goalPerformance(client, wf, goal.goalId, q)
		);
		const conversions = sum(res.data.map((d) => d.count));
		shown.push({
			id: goal.goalId,
			name: goal.name,
			isSiteGoal: goal.isSiteGoal,
			goalType: goal.goalType,
			source: goal.integrationSource ?? null,
			conversions,
			// Static value goals: what the conversions were worth, in US cents.
			valueCents:
				goal.type === 'value' && goal.valueType === 'static' && goal.value !== undefined
					? Math.round(conversions * goal.value)
					: null,
			series: res.data.map((d) => ({ date: d.timestamp, count: d.count }))
		});
	}
	return { goals: shown, more: Math.max(0, goals.length - MAX_GOALS), updatedAt: r.updatedAt };
});

/** The pages visitors saw just before and just after one page. */
export const analyzePageFlow = query(
	v.object({
		...AnalyzeArgs.entries,
		pageId: WfId,
		collectionId: v.optional(v.nullable(WfId), null),
		itemSlug: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(256))), null)
	}),
	async ({ siteId, range, tz: rawTz, device, pageId, collectionId, itemSlug }) => {
		const { wf, client } = await requireAnalytics(siteId, 'analyze');
		const tz = safeTimeZone(rawTz);
		const { current } = windows(range, tz);
		const r = reports(siteId, 'analyze');
		const anchor = collectionId && itemSlug ? { pageId, collectionId, itemSlug } : { pageId };
		const out = {} as Record<
			'previous' | 'next',
			{ pageId: string; title: string; count: number }[]
		>;
		for (const direction of ['previous', 'next'] as const) {
			const q: Query = {
				...current,
				...analyzeFilters(device),
				...anchor,
				direction,
				metricScope: 'session',
				limit: 8
			};
			const res = await r.get(['page_flow', q], () =>
				analyzeReport<PageFlowReport>(client, wf, 'page_flow', q)
			);
			out[direction] = res.data.map((p) => ({ pageId: p.pageId, title: p.title, count: p.count }));
		}
		return { ...out, updatedAt: r.updatedAt };
	}
);

// --- AEO -----------------------------------------------------------------------------------

const AeoArgs = v.object({ ...Common, engine: Engine });

/** Visibility (how often answers mention the brand), AI bot visits, and both per topic. */
export const aeoSummary = query(AeoArgs, async ({ siteId, range, tz: rawTz, engine }) => {
	const { wf, client } = await requireAnalytics(siteId, 'aeo');
	const tz = safeTimeZone(rawTz);
	const { days, current, previous } = windows(range, tz);
	const r = reports(siteId, 'aeo');
	const one = engine ? { answerEngine: engine } : {};
	const many = engine ? { answerEngines: [engine] } : {};

	// Visibility needs the organization's name in Webflow; without it, say so and go on.
	let brandMissing = false;
	async function visibility(q: Query) {
		try {
			return await r.get(['visibility', q], () =>
				aeoReport<VisibilityReport>(client, wf, 'visibility', q)
			);
		} catch (e) {
			if (isBrandMissing(e)) {
				brandMissing = true;
				return null;
			}
			throw e;
		}
	}
	const score = await visibility({ ...current, ...one });
	const before = previous && !brandMissing ? await visibility({ ...previous, ...one }) : null;
	const series = brandMissing
		? null
		: await visibility({
				...current,
				...one,
				'timeseries[granularityPeriod]': days <= 28 ? 'day' : 'week',
				'timeseries[bucketTimeZone]': tz
			});
	const bots = await r.get(['bot_traffic', current], () =>
		aeoReport<BotTrafficReport>(client, wf, 'bot_traffic', current)
	);
	const botsBefore = previous
		? await r.get(['bot_traffic', previous], () =>
				aeoReport<BotTrafficReport>(client, wf, 'bot_traffic', previous)
			)
		: null;
	const byTopic = brandMissing
		? null
		: await r
				.get(['visibility_breakdown', current, one], () =>
					aeoReport<VisibilityBreakdownReport>(client, wf, 'visibility_breakdown', {
						...current,
						...one,
						breakdown: 'topic'
					})
				)
				.catch((e: unknown) => {
					if (isBrandMissing(e)) return null;
					throw e;
				});
	const citations = await r.get(['citation_rate', current, many], () =>
		aeoReport<CitationRateReport>(client, wf, 'citation_rate', {
			...current,
			...many,
			breakdown: 'topic'
		})
	);
	const topics = new Map<
		string,
		{ id: string; name: string; visibility: number | null; citationRate: number | null }
	>();
	for (const row of byTopic?.data ?? []) {
		if (!row.topic) continue;
		topics.set(row.topic.id, {
			id: row.topic.id,
			name: row.topic.name ?? 'Unnamed topic',
			visibility: row.visibilityScore,
			citationRate: null
		});
	}
	for (const row of citations.data) {
		if (!row.topic) continue;
		const t = topics.get(row.topic.id) ?? {
			id: row.topic.id,
			name: row.topic.name ?? 'Unnamed topic',
			visibility: null,
			citationRate: null
		};
		t.citationRate = row.citationRate;
		topics.set(row.topic.id, t);
	}
	return {
		window: current,
		brandMissing,
		brandNames: score?.brandNames ?? [],
		visibility: score?.data[0]?.visibilityScore ?? null,
		visibilityBefore: before?.data[0]?.visibilityScore ?? null,
		series: (series?.data ?? []).map((p) => ({ date: p.timestamp, value: p.visibilityScore })),
		granularity: days <= 28 ? ('day' as const) : ('week' as const),
		botRequests: bots.totalRequestCount,
		botRequestsBefore: botsBefore?.totalRequestCount ?? null,
		domains: citations.domains,
		topics: [...topics.values()].sort((a, b) => (b.visibility ?? -1) - (a.visibility ?? -1)),
		updatedAt: r.updatedAt
	};
});

const isBrandMissing = (e: unknown) => e instanceof BrandMissing;

/** The domains answers cite most, and answers that cited a competitor instead of the site. */
export const aeoCitations = query(AeoArgs, async ({ siteId, range, tz: rawTz, engine }) => {
	const { wf, client } = await requireAnalytics(siteId, 'aeo');
	const tz = safeTimeZone(rawTz);
	const { current } = windows(range, tz);
	const r = reports(siteId, 'aeo');
	const many = engine ? { answerEngines: [engine] } : {};
	const top = await r.get(['top_cited_domains', current, many], () =>
		aeoReport<TopCitedDomainsReport>(client, wf, 'top_cited_domains', {
			...current,
			...many,
			limit: 10
		})
	);
	const rivals = await r.get(['competitor_citations', current, many], () =>
		aeoReport<CompetitorCitationsReport>(client, wf, 'competitor_citations', {
			...current,
			...many,
			limit: 10
		})
	);
	return {
		domains: top.data.map((d) => ({
			domain: d.domain,
			share: d.citationRate,
			paths: (d.paths ?? []).slice(0, 5).map((p) => ({
				path: p.path,
				share: p.citationRate,
				title: p.page?.title ?? null
			})),
			distinctPaths: d.distinctPathCount ?? null
		})),
		competitorDomains: rivals.competitorDomains,
		competitorAnswers: rivals.data.map((a) => ({
			at: a.timestamp,
			prompt: a.prompt.text ?? null,
			topic: a.topic.name ?? null,
			engine: a.answerEngine.name,
			citations: a.citations.slice(0, 6)
		})),
		updatedAt: r.updatedAt
	};
});

const BOT_CATEGORIES = ['agent', 'indexer', 'training', 'multiple'] as const;

/** The pages AI bots fetched most. */
export const aeoBotPages = query(
	v.object({ ...Common, category: v.optional(v.nullable(v.picklist(BOT_CATEGORIES)), null) }),
	async ({ siteId, range, tz: rawTz, category }) => {
		const { wf, client } = await requireAnalytics(siteId, 'aeo');
		const tz = safeTimeZone(rawTz);
		const { current } = windows(range, tz);
		const q: Query = { ...current, limit: 25, ...(category ? { botCategory: category } : {}) };
		const r = reports(siteId, 'aeo');
		const res = await r.get(['bot_traffic_pages', q], () =>
			aeoReport<BotTrafficPagesReport>(client, wf, 'bot_traffic_pages', q)
		);
		return {
			pages: res.data.map((p) => ({
				requests: p.requestCount,
				title: p.page?.title ?? null,
				pageId: p.page?.pageId ?? null,
				itemSlug: p.page?.itemSlug ?? null
			})),
			updatedAt: r.updatedAt
		};
	}
);

/** The questions Webflow asks the answer engines every day for this site. */
export const aeoPromptList = query(
	v.object({
		siteId: SiteId,
		status: v.optional(v.picklist(['current', 'archived', 'all']), 'current'),
		cursor: Cursor
	}),
	async ({ siteId, status, cursor }) => {
		const { wf, client } = await requireAnalytics(siteId, 'aeo');
		const q: Query = {
			limit: 50,
			...(status === 'current' ? {} : { status }),
			...(cursor ? { cursor } : {})
		};
		const r = reports(siteId, 'aeo');
		const res = await r.get(['prompts', q], () => aeoPrompts(client, wf, q));
		return {
			prompts: res.items.map((p) => ({
				id: p.id,
				text: p.text,
				topic: p.topic.name,
				status: p.status,
				tags: p.tags,
				language: p.language ?? null,
				region: p.region ?? null,
				lastRunAt: p.lastRunAt ?? null
			})),
			nextCursor: res.nextCursor ?? null,
			updatedAt: r.updatedAt
		};
	}
);

/** The engines' recent answers to those questions, newest first. */
export const aeoAnswers = query(
	v.object({
		...AeoArgs.entries,
		promptId: v.optional(v.nullable(WfId), null),
		cursor: Cursor
	}),
	async ({ siteId, range, tz: rawTz, engine, promptId, cursor }) => {
		const { wf, client } = await requireAnalytics(siteId, 'aeo');
		const tz = safeTimeZone(rawTz);
		const { current } = windows(range, tz);
		const q: Query = {
			...current,
			limit: 25,
			...(engine ? { answerEngine: engine } : {}),
			...(promptId ? { promptId } : {}),
			...(cursor ? { cursor } : {})
		};
		const r = reports(siteId, 'aeo');
		const res = await r.get(['prompt_executions', q], () => aeoExecutions(client, wf, q));
		return {
			answers: res.items.map((a) => ({
				id: a.id,
				prompt: a.prompt.text ?? null,
				topic: a.topic?.name ?? null,
				engine: a.answerEngine.name,
				ok: a.status === 'completed',
				mentions: a.mentions,
				citations: a.citations,
				preview: a.preview ?? null,
				at: a.createdAt
			})),
			nextCursor: res.nextCursor ?? null,
			updatedAt: r.updatedAt
		};
	}
);

/** One answer in full. */
export const aeoAnswer = query(
	v.object({ siteId: SiteId, answerId: WfId }),
	async ({ siteId, answerId }) => {
		const { wf, client } = await requireAnalytics(siteId, 'aeo');
		const r = reports(siteId, 'aeo');
		const a = await r.get(
			['prompt_execution', answerId],
			() => aeoExecution(client, wf, answerId),
			60 * 60 * 1000
		);
		return {
			id: a.id,
			prompt: a.prompt.text ?? null,
			topic: a.topic?.name ?? null,
			engine: a.answerEngine.name,
			ok: a.status === 'completed',
			mentions: a.mentions,
			citations: a.citations,
			text: a.rawResponse ?? a.preview ?? null,
			full: !!a.rawResponse,
			at: a.createdAt
		};
	}
);

/** Page titles and paths by id, to name the pages recommendations point at (best effort). */
async function pageNames(
	siteId: string,
	client: WebflowClient,
	wf: string
): Promise<Record<string, { title: string | null; path: string | null }>> {
	try {
		const { data } = await cachedReport(
			db(),
			siteId,
			['pages', 'names'],
			async () => {
				const res = await client.request<{
					pages?: { id: string; title?: string | null; publishedPath?: string | null }[];
				}>('GET', `/sites/${encodeURIComponent(wf)}/pages`, { query: { limit: 100 } });
				return Object.fromEntries(
					(res.pages ?? []).map((p) => [
						p.id,
						{ title: p.title ?? null, path: p.publishedPath ?? null }
					])
				);
			},
			60 * 60 * 1000
		);
		return data;
	} catch {
		return {};
	}
}

const REC_STATUSES = ['active', 'applied', 'dismissed', 'generating', 'stale', 'failed'] as const;

/** Webflow's AEO recommendations (beta): counts, and the list for one status. */
export const aeoRecommendationList = query(
	v.object({
		siteId: SiteId,
		status: v.optional(v.picklist(REC_STATUSES), 'active'),
		cursor: Cursor
	}),
	async ({ siteId, status, cursor }) => {
		const { wf, client, policy } = await requireAnalytics(siteId, 'recommendations');
		const r = reports(siteId, 'recommendations');
		const summary = await r.get(['summary'], () => aeoRecommendationSummary(client, wf));
		const q: Query = { status: [status], limit: 50, ...(cursor ? { cursor } : {}) };
		const res = await r.get(['list', q], () => aeoRecommendations(client, wf, q));
		const pages = res.items.some((rec) => rec.target && 'pageId' in rec.target)
			? await pageNames(siteId, client, wf)
			: {};
		return {
			canOpenPages: policy.modules.pages,
			summary: {
				active: summary.active.total,
				applied: summary.applied.total,
				dismissed: summary.dismissed.total,
				activeByPriority: summary.active.byPriority
			},
			items: res.items.map((rec) => ({
				id: rec.id,
				rule: rec.rule,
				priority: rec.priority,
				topic: rec.topic,
				type: rec.type,
				target: rec.target,
				page:
					rec.target && 'pageId' in rec.target && rec.target.pageId
						? {
								id: rec.target.pageId,
								title: pages[rec.target.pageId]?.title ?? null,
								path: pages[rec.target.pageId]?.path ?? null
							}
						: null,
				proposal: proposalText(rec.proposal),
				evidence: rec.evidence ?? null,
				action: rec.action ?? null,
				at: rec.createdOn
			})),
			nextCursor: res.nextCursor ?? null,
			updatedAt: r.updatedAt
		};
	}
);

/** What a recommendation proposes, in words (read-only: applying happens in Webflow). */
function proposalText(p: Record<string, unknown> | null): { label: string; value: string } | null {
	if (!p) return null;
	const str = (x: unknown) => (typeof x === 'string' ? x : null);
	switch (p.kind) {
		case 'page_title':
			return str(p.seoTitle) ? { label: 'Suggested title', value: str(p.seoTitle)! } : null;
		case 'page_description':
			return str(p.seoDesc) ? { label: 'Suggested description', value: str(p.seoDesc)! } : null;
		case 'asset_alt_text':
			return str(p.altText) ? { label: 'Suggested alt text', value: str(p.altText)! } : null;
		case 'page_schema':
			return { label: 'Suggested schema markup', value: JSON.stringify(p.jsonLdSchema, null, 2) };
		case 'broken_link':
			return {
				label: 'Link problem',
				value: (str(p.errorType) ?? 'broken link').replaceAll('_', ' ')
			};
		case 'content_brief': {
			const brief = (p.brief as { content?: string } | undefined)?.content;
			return brief ? { label: 'Content brief', value: brief } : null;
		}
		default:
			return null;
	}
}

// --- Optimize ------------------------------------------------------------------------------

const ALL_STATUSES: OptimizationStatus[] = ['live', 'draft', 'ready', 'archived', 'off'];

type Access = Awaited<ReturnType<typeof requireAnalytics>>;

async function allOptimizations(access: Access) {
	const r = reports(access.site.id, 'optimize');
	const list = await r.get(['optimizations', ALL_STATUSES], () =>
		listOptimizations(access.client, access.analytics.optimizeId!, ALL_STATUSES)
	);
	return { ...access, r, list, optimizeId: access.analytics.optimizeId! };
}

/** The site's tests and personalizations. */
export const optimizations = query(
	v.object({ siteId: SiteId, status: v.optional(v.picklist(['current', 'all']), 'current') }),
	async ({ siteId, status }) => {
		const { list, r } = await allOptimizations(await requireAnalytics(siteId, 'optimize'));
		const shown =
			status === 'all' ? list : list.filter((o) => o.status !== 'archived' && o.status !== 'off');
		return {
			optimizations: shown.map((o) => ({
				id: o.optimizationId,
				name: o.name,
				type: o.optimizationType,
				status: o.status,
				variations: o.variationCount,
				updatedAt: o.updatedAt ?? null,
				startedAt: o.intervals[0]?.start ?? null,
				goal:
					o.intervals.at(-1)?.goals.find((g) => g.isPrimary)?.name ??
					o.currentGoals[0]?.name ??
					null
			})),
			hidden: list.length - shown.length,
			updatedAt: r.updatedAt
		};
	}
);

const OptimizationArgs = {
	siteId: SiteId,
	optimizationId: WfId,
	/** Which interval (a snapshot of the setup); the latest when omitted. */
	interval: v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))), null),
	goalId: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(200))), null)
};

/** An interval's date range: its start to its end, or to now (in five-minute steps) if ongoing. */
function intervalRange(interval: { start: string; end?: string }) {
	const step = 5 * 60 * 1000;
	const end = interval.end ? Date.parse(interval.end) : Math.floor(Date.now() / step) * step;
	return {
		intervalStart: isoZ(Date.parse(interval.start)),
		intervalEnd: isoZ(Math.max(end, Date.parse(interval.start) + 60_000))
	};
}

async function optimizationContext(access: Access, optimizationId: string, index: number | null) {
	const ctx = await allOptimizations(access);
	const o = ctx.list.find((x) => x.optimizationId === optimizationId);
	if (!o) error(404, 'That optimization isn’t on this site.');
	if (!o.intervals.length) error(404, 'This optimization hasn’t run yet.');
	const at = index === null ? o.intervals.length - 1 : Math.min(index, o.intervals.length - 1);
	return { ...ctx, o, at, range: intervalRange(o.intervals[at]) };
}

/** An optimization's results: each variation against the base, and over time. */
export const optimizationResults = query(
	v.object(OptimizationArgs),
	async ({ siteId, optimizationId, interval, goalId }) => {
		const { client, optimizeId, o, at, range, r } = await optimizationContext(
			await requireAnalytics(siteId, 'optimize'),
			optimizationId,
			interval
		);
		const goal = goalId ? { goalId } : {};
		const days = (Date.parse(range.intervalEnd) - Date.parse(range.intervalStart)) / 86_400_000;
		const summary = await r.get(['summary', optimizationId, range, goal], () =>
			optimizeReport<OptimizationSummary>(client, optimizeId, optimizationId, 'summary', {
				...range,
				...goal
			})
		);
		const granularity = days > 60 ? 'weekly' : 'daily';
		const trend = await r.get(['trend', optimizationId, range, goal, granularity], () =>
			optimizeReport<OptimizationTrend>(client, optimizeId, optimizationId, 'trend', {
				...range,
				...goal,
				granularity
			})
		);
		const dimensions = await r.get(['dimensions', optimizationId, range], () =>
			optimizeReport<{ dimensions?: { id: string; name: string }[] }>(
				client,
				optimizeId,
				optimizationId,
				'dimensions',
				range
			)
		);
		return {
			optimization: {
				id: o.optimizationId,
				name: o.name,
				type: o.optimizationType,
				status: o.status,
				variations: o.variationCount,
				intervals: o.intervals.map((i) => ({ start: i.start, end: i.end ?? null }))
			},
			interval: at,
			range,
			goals: o.intervals[at].goals.map((g) => ({
				id: g.goalId,
				name: g.name,
				primary: !!g.isPrimary,
				metricType: g.metricType
			})),
			goal: summary.goal,
			variations: summary.variations,
			trend: {
				granularity: trend.granularity,
				timeZone: trend.timeZone,
				series: trend.series.map((s) => ({
					date: s.date,
					rates: Object.fromEntries(s.variations.map((x) => [x.variationId, x.conversionRate]))
				}))
			},
			dimensions: (dimensions.dimensions ?? []).filter((d) => d.id !== 'urlParameter'),
			updatedAt: r.updatedAt
		};
	}
);

/** An optimization's results split by one dimension (device, country, …). */
export const optimizationAudience = query(
	v.object({ ...OptimizationArgs, groupBy: v.pipe(v.string(), v.minLength(1), v.maxLength(200)) }),
	async ({ siteId, optimizationId, interval, goalId, groupBy }) => {
		const { client, optimizeId, range, r } = await optimizationContext(
			await requireAnalytics(siteId, 'optimize'),
			optimizationId,
			interval
		);
		const q: Query = { ...range, groupBy, ...(goalId ? { goalId } : {}) };
		const res = await r.get(['audience-insights', optimizationId, q], () =>
			optimizeReport<AudienceInsights>(client, optimizeId, optimizationId, 'audience-insights', q)
		);
		return {
			dimension: res.groupedBy,
			variations: res.variations.map((x) => ({
				id: x.variationId,
				name: x.name,
				segments: x.segments.slice(0, 20)
			})),
			updatedAt: r.updatedAt
		};
	}
);
