// Webflow's analytics APIs: Analyze (visitor traffic), AEO (answer engines) and Optimize (tests
// and personalization). All read-only. Each product answers one request per token at a time, and
// a second one in flight gets a 429, so calls here wait their turn instead of tripping the
// token's rate gate, and reports are kept in D1 for a few minutes. Worker-safe.
import { and, eq, lt } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from '../db/schema';
import { WebflowApiError, type RequestOptions, type WebflowClient } from '../webflow/client';
import { NO_ANALYTICS, type SiteAnalytics } from '../../analytics';

type Db = DrizzleD1Database<typeof schema>;
type Query = RequestOptions['query'];

/** Which products a site has rarely changes; re-read it at most this often. */
export const ANALYTICS_MAX_AGE_MS = 6 * 60 * 60 * 1000;
/** How long a report is served from D1 before Webflow is asked again. */
export const REPORT_TTL_MS = 15 * 60 * 1000;
/** Reports older than this are deleted by the cron. */
export const REPORT_KEEP_MS = 24 * 60 * 60 * 1000;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface CallOptions {
	beta?: boolean;
	/** Give up after waiting this long for another analytics request to finish. */
	maxWaitMs?: number;
	sleep?: (ms: number) => Promise<void>;
}

/**
 * One analytics GET. A 429 here usually means another analytics request for this token is still
 * running (Webflow allows one at a time), not that the token's rate limit is spent, so it isn't
 * reported to the shared gate (which would pause the CMS too); it's retried after a short wait.
 */
export async function call<T>(
	client: WebflowClient,
	path: string,
	query: Query = {},
	options: CallOptions = {}
): Promise<T> {
	const sleep = options.sleep ?? defaultSleep;
	const maxWaitMs = options.maxWaitMs ?? 20_000;
	let waited = 0;
	for (;;) {
		try {
			return await client.request<T>('GET', path, { query, beta: options.beta, ownLimit: true });
		} catch (e) {
			if (!(e instanceof WebflowApiError) || e.status !== 429) throw e;
			const asked = (e.retryAfterSec ?? 1) * 1000;
			const wait = Math.min(Math.max(asked, 300), 3000) * (0.8 + Math.random() * 0.4);
			if (waited + wait > maxWaitMs) {
				throw new WebflowApiError(
					429,
					'analytics_busy',
					'Webflow is still working on another analytics request for this site. Try again in a moment.',
					[],
					Math.ceil(asked / 1000)
				);
			}
			await sleep(wait);
			waited += wait;
		}
	}
}

/** A product the site's plan or token doesn't include: Webflow answers 403 (or 404). */
export function isUnavailable(e: unknown): boolean {
	return e instanceof WebflowApiError && (e.status === 403 || e.status === 404);
}

const site = (id: string) => `/sites/${encodeURIComponent(id)}`;

/** Which analytics products the site has, read from Webflow and stored on the site. */
export async function readAnalytics(
	db: Db,
	siteId: string,
	client: WebflowClient,
	webflowSiteId: string,
	previous: SiteAnalytics | null = null,
	options: CallOptions = {}
): Promise<SiteAnalytics> {
	const before = previous ?? NO_ANALYTICS;
	let failures = 0;
	// A product counts as missing only when Webflow says so; other errors keep what we knew.
	async function probe<K extends keyof SiteAnalytics>(
		key: K,
		read: () => Promise<SiteAnalytics[K]>,
		missing: SiteAnalytics[K]
	): Promise<SiteAnalytics[K]> {
		try {
			return await read();
		} catch (e) {
			if (isUnavailable(e) || (e instanceof WebflowApiError && e.status === 400)) return missing;
			failures++;
			return before[key];
		}
	}
	const wf = site(webflowSiteId);
	const analyze = await probe(
		'analyze',
		() => call(client, `${wf}/analyze/goals`, {}, options).then(() => true),
		false
	);
	const aeo = await probe(
		'aeo',
		() => call(client, `${wf}/aeo/prompts`, { limit: 1 }, options).then(() => true),
		false
	);
	const optimizeId = await probe(
		'optimizeId',
		async () => {
			const res = await call<{ references?: OptimizeReference[] }>(
				client,
				'/optimize',
				{},
				options
			);
			return (
				res.references?.find(
					(r) => r.resource.type === 'webflow-site' && r.resource.siteId === webflowSiteId
				)?.optimizeId ?? null
			);
		},
		null
	);
	const recommendations = await probe(
		'recommendations',
		() =>
			call(client, `${wf}/aeo/recommendations/summary`, {}, { ...options, beta: true }).then(
				() => true
			),
		false
	);
	if (failures === 4 && !previous) throw new Error('Webflow didn’t answer.');
	const result: SiteAnalytics = { analyze, aeo, optimizeId, recommendations };
	await db
		.update(schema.sites)
		.set({ analyticsCache: result, analyticsAt: new Date() })
		.where(eq(schema.sites.id, siteId));
	return result;
}

/** The site's analytics products, re-read when the copy is old (or `fresh`). */
export async function siteAnalytics(
	db: Db,
	s: Pick<schema.Site, 'id' | 'webflowSiteId' | 'analyticsCache' | 'analyticsAt'>,
	client: () => Promise<WebflowClient>,
	options: { fresh?: boolean } = {}
): Promise<SiteAnalytics> {
	const age = s.analyticsAt ? Date.now() - s.analyticsAt.getTime() : Infinity;
	if (s.analyticsCache && !options.fresh && age < ANALYTICS_MAX_AGE_MS) return s.analyticsCache;
	try {
		return await readAnalytics(db, s.id, await client(), s.webflowSiteId, s.analyticsCache);
	} catch (e) {
		if (s.analyticsCache) return s.analyticsCache;
		throw e;
	}
}

async function hash(text: string): Promise<string> {
	const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A report from D1 when it's recent, else from Webflow (and stored). Errors aren't stored. */
export async function cachedReport<T>(
	db: Db,
	siteId: string,
	request: unknown,
	load: () => Promise<T>,
	ttlMs = REPORT_TTL_MS
): Promise<{ data: T; fetchedAt: Date }> {
	const key = await hash(JSON.stringify(request));
	const row = await db
		.select({ data: schema.reportCache.data, fetchedAt: schema.reportCache.fetchedAt })
		.from(schema.reportCache)
		.where(and(eq(schema.reportCache.siteId, siteId), eq(schema.reportCache.key, key)))
		.get();
	if (row && Date.now() - row.fetchedAt.getTime() < ttlMs) {
		return { data: row.data as T, fetchedAt: row.fetchedAt };
	}
	const data = await load();
	const fetchedAt = new Date();
	await db
		.insert(schema.reportCache)
		.values({ siteId, key, data, fetchedAt })
		.onConflictDoUpdate({
			target: [schema.reportCache.siteId, schema.reportCache.key],
			set: { data, fetchedAt }
		});
	return { data, fetchedAt };
}

export async function pruneReportCache(db: Db, now = Date.now()) {
	await db
		.delete(schema.reportCache)
		.where(lt(schema.reportCache.fetchedAt, new Date(now - REPORT_KEEP_MS)));
}

// --- Analyze -------------------------------------------------------------------------------

export interface TimeCount {
	timestamp: string;
	count: number;
}

export interface TrafficReport {
	data: TimeCount[];
}

export interface TopPagesReport {
	data: {
		pageId: string;
		title: string;
		sessionCount: number;
		userCount: number;
		pageviewCount: number;
		collectionId?: string;
		itemSlug?: string;
		timeseries?: { timestamp: string; pageviewCount: number }[];
	}[];
}

export interface TopDimensionsReport {
	data: { attributeKey: string; name: string; count: number }[];
}

export interface TopEventsReport {
	data: {
		eventId: string;
		name?: string;
		pageId?: string;
		pageName?: string;
		count: number;
		timeseries?: TimeCount[];
	}[];
}

export interface TimeOnPageReport {
	data: { timestamp: string; averageSeconds: number }[];
}

export interface ScrollDepthReport {
	data: { pageviewSharePercent: number; depthPixels: number }[];
}

export interface WindowHeightReport {
	data: { averageBrowserWindowHeightPixels: number }[];
}

export interface PageFlowReport {
	data: {
		pageId: string;
		title: string;
		pageName: string;
		count: number;
		collectionId?: string;
		itemSlug?: string;
	}[];
}

export interface AnalyzeGoal {
	goalId: string;
	name: string;
	isSiteGoal: boolean;
	goalType: 'click' | 'view' | 'integration' | 'custom';
	integrationSource?: 'hubspot' | 'marketo' | 'shopify';
	scope: 'session' | 'user' | 'pageview';
	type: 'conversion' | 'value';
	valueType?: 'static' | 'dynamic';
	value?: number;
}

export interface GoalPerformance {
	goal: AnalyzeGoal;
	data: TimeCount[];
}

/** An Analyze report: `report` is the path's last part, e.g. `traffic` or `top_pages`. */
export function analyzeReport<T>(
	client: WebflowClient,
	webflowSiteId: string,
	report: string,
	query: Query,
	options?: CallOptions
): Promise<T> {
	return call<T>(client, `${site(webflowSiteId)}/analyze/reports/${report}`, query, options);
}

export function analyzeGoals(client: WebflowClient, webflowSiteId: string, options?: CallOptions) {
	return call<{ goals?: AnalyzeGoal[] }>(
		client,
		`${site(webflowSiteId)}/analyze/goals`,
		{},
		options
	).then((r) => r.goals ?? []);
}

export function goalPerformance(
	client: WebflowClient,
	webflowSiteId: string,
	goalId: string,
	query: Query,
	options?: CallOptions
) {
	return call<GoalPerformance>(
		client,
		`${site(webflowSiteId)}/analyze/goals/${encodeURIComponent(goalId)}/performance`,
		query,
		options
	);
}

// --- AEO -----------------------------------------------------------------------------------

export interface Ref {
	id: string;
	name?: string;
	text?: string;
}

export interface AeoPage {
	pageId?: string;
	collectionId?: string;
	itemSlug?: string;
	title?: string;
}

export interface VisibilityReport {
	brandNames: string[];
	data: { timestamp: string; visibilityScore: number }[];
}

export interface VisibilityBreakdownReport {
	data: { visibilityScore: number; topic?: Ref; prompt?: Ref }[];
}

export interface CitationRateReport {
	domains: string[];
	data: { citationRate: number; topic?: Ref; prompt?: Ref }[];
}

export interface TopCitedDomainsReport {
	data: {
		domain: string;
		citationRate: number;
		paths?: { path: string; citationRate: number; page?: AeoPage }[];
		distinctPathCount?: number;
	}[];
}

export interface CompetitorCitationsReport {
	competitorDomains: string[];
	data: {
		timestamp: string;
		topic: Ref;
		prompt: Ref;
		answerEngine: { key: string; name: string };
		citations: string[];
	}[];
}

export interface BotTrafficReport {
	totalRequestCount: number;
}

export interface BotTrafficPagesReport {
	data: { requestCount: number; page?: AeoPage }[];
}

export interface AeoPrompt {
	id: string;
	text: string;
	topic: { id: string; name: string };
	language?: string;
	region?: string;
	persona?: string;
	tags: string[];
	status: 'active' | 'paused' | 'pending' | 'archived';
	createdAt: string;
	lastRunAt?: string;
}

export interface PromptExecution {
	id: string;
	prompt: { id: string; text?: string };
	promptStatus: string;
	topic?: { id: string; name: string };
	answerEngine: { key: string; name: string };
	status: 'completed' | 'failed';
	mentions: string[];
	citations: string[];
	tags: string[];
	preview?: string;
	createdAt: string;
	rawResponse?: string;
}

export interface Paged<T> {
	items: T[];
	nextCursor?: string;
}

export const RECOMMENDATION_RULES = [
	'asset_alt_text_required',
	'page_title_required',
	'page_title_length_invalid',
	'page_title_stale',
	'page_description_required',
	'page_description_length_invalid',
	'page_description_stale',
	'page_schema_required',
	'page_schema_stale',
	'broken_link',
	'item_recommendation'
] as const;

export interface Recommendation {
	id: string;
	rule: string;
	status: 'generating' | 'active' | 'applied' | 'dismissed' | 'stale' | 'failed';
	priority: 'low' | 'medium' | 'high' | 'critical';
	topic: string;
	type: 'gap' | 'opportunity';
	target:
		| { kind: 'page'; pageId: string; elementId?: string }
		| { kind: 'asset'; assetId: string; assetUrl?: string }
		| {
				kind: 'cms_item';
				collectionId: string;
				itemId?: string;
				fieldSlug?: string;
				pageId?: string;
		  }
		| null;
	proposal: Record<string, unknown> | null;
	evidence?: string;
	action?: string;
	createdOn: string;
	updatedOn: string;
}

export interface RecommendationSummary {
	active: { total: number; byPriority: Record<string, number> };
	applied: { total: number; byPriority: Record<string, number> };
	dismissed: { total: number; byPriority: Record<string, number> };
}

/** An AEO report: `report` is the path's last part, e.g. `visibility` or `top_cited_domains`. */
export function aeoReport<T>(
	client: WebflowClient,
	webflowSiteId: string,
	report: string,
	query: Query,
	options?: CallOptions
): Promise<T> {
	return call<T>(client, `${site(webflowSiteId)}/aeo/reports/${report}`, query, options);
}

export function aeoPrompts(
	client: WebflowClient,
	webflowSiteId: string,
	query: Query,
	options?: CallOptions
) {
	return call<Paged<AeoPrompt>>(client, `${site(webflowSiteId)}/aeo/prompts`, query, options);
}

export function aeoExecutions(
	client: WebflowClient,
	webflowSiteId: string,
	query: Query,
	options?: CallOptions
) {
	return call<Paged<PromptExecution>>(
		client,
		`${site(webflowSiteId)}/aeo/prompt_executions`,
		query,
		options
	);
}

export function aeoExecution(
	client: WebflowClient,
	webflowSiteId: string,
	executionId: string,
	options?: CallOptions
) {
	return call<PromptExecution>(
		client,
		`${site(webflowSiteId)}/aeo/prompt_executions/${encodeURIComponent(executionId)}`,
		{},
		options
	);
}

export function aeoRecommendations(
	client: WebflowClient,
	webflowSiteId: string,
	query: Query,
	options?: CallOptions
) {
	return call<Paged<Recommendation>>(client, `${site(webflowSiteId)}/aeo/recommendations`, query, {
		...options,
		beta: true
	});
}

export function aeoRecommendationSummary(
	client: WebflowClient,
	webflowSiteId: string,
	options?: CallOptions
) {
	return call<RecommendationSummary>(
		client,
		`${site(webflowSiteId)}/aeo/recommendations/summary`,
		{},
		{ ...options, beta: true }
	);
}

// --- Optimize ------------------------------------------------------------------------------

export interface OptimizeReference {
	optimizeId: string;
	resource:
		| { type: 'webflow-site'; siteId: string; displayName: string; workspaceId: string | null }
		| { type: 'optimize-site'; optimizeSiteId: string; name: string | null };
}

export type OptimizationStatus = 'live' | 'draft' | 'ready' | 'archived' | 'off';
export type OptimizationType = 'test' | 'personalize' | 'aiOptimize';

export interface OptimizeGoal {
	goalId: string;
	name: string;
	isPrimary?: boolean;
	metricType: 'conversion' | 'value';
	scope: 'pageview' | 'user' | 'session';
	countingMethod: 'unique' | 'cumulative';
	source?: 'site' | 'existing' | 'optimization';
}

export interface Optimization {
	optimizationId: string;
	name: string;
	optimizationType: OptimizationType;
	status: OptimizationStatus;
	variationCount: number;
	updatedAt?: string;
	intervals: { start: string; end?: string; goals: OptimizeGoal[] }[];
	currentGoals: OptimizeGoal[];
}

export interface VariationResult {
	variationId: string;
	name: string;
	sessions: number;
	users: number;
	conversions: number;
	conversionRate: number;
	value?: number;
	valuePerConversion?: number;
	comparison?: {
		isBaseline: boolean;
		isWinner?: boolean;
		lift?: number;
		statisticalSignificance?: number;
		strength?: number;
	};
}

export interface OptimizationSummary {
	goal: { goalId: string; name: string };
	optimizationType: OptimizationType;
	variations: VariationResult[];
}

export interface OptimizationTrend {
	goal: { goalId: string; name: string };
	granularity: 'daily' | 'weekly';
	timeZone: string;
	series: { date: string; variations: VariationResult[] }[];
}

export interface AudienceInsights {
	goal: { goalId: string; name: string };
	groupedBy: { id: string; name: string };
	variations: {
		variationId: string;
		name: string;
		segments: {
			segment: string;
			segmentLabel: string;
			sessions: number;
			users: number;
			conversions: number;
			conversionRate: number;
			lift?: number;
			trendDirection?: 'up' | 'down' | 'sideways' | 'unsure';
			confidence?: number;
		}[];
	}[];
}

const optimization = (optimizeId: string, optimizationId: string) =>
	`/optimize/${encodeURIComponent(optimizeId)}/optimizations/${encodeURIComponent(optimizationId)}`;

export function listOptimizations(
	client: WebflowClient,
	optimizeId: string,
	status: OptimizationStatus[],
	options?: CallOptions
) {
	return call<{ optimizations?: Optimization[]; nextCursor?: string }>(
		client,
		`/optimize/${encodeURIComponent(optimizeId)}/optimizations`,
		{ status, pageSize: 200 },
		options
	).then((r) => r.optimizations ?? []);
}

/** An Optimize report: `summary`, `trend`, `audience-insights` or `dimensions`. */
export function optimizeReport<T>(
	client: WebflowClient,
	optimizeId: string,
	optimizationId: string,
	report: string,
	query: Query,
	options?: CallOptions
): Promise<T> {
	return call<T>(client, `${optimization(optimizeId, optimizationId)}/${report}`, query, options);
}
