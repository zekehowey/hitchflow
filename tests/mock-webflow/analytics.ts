// Webflow's analytics APIs in the mock: Analyze, AEO (with the beta recommendations) and
// Optimize. Numbers are made up but stable: each comes from a hash of the site, the day and what
// is being counted, so the same request always gets the same answer. Like Webflow, each product
// answers one request per token at a time; a second one in flight gets a 429.
import type { MockPage } from './pages.ts';

type Json = (status: number, body: unknown, headers?: Record<string, string>) => Response;
type Fail = (
	status: number,
	code: string,
	message: string,
	headers?: Record<string, string>
) => Response;

export interface MockAnalytics {
	analyze?: boolean;
	aeo?: boolean;
	optimize?: boolean;
	recommendations?: boolean;
	/** The organization name AEO visibility looks for; null answers brand_not_configured. */
	brand?: string | null;
}

const DAY = 86_400_000;
const isoZ = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** A number in [0, 1) from a string, the same every time. */
function noise(key: string): number {
	let h = 2166136261;
	for (let i = 0; i < key.length; i++) {
		h ^= key.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return ((h >>> 0) % 10_000) / 10_000;
}

const SOURCES = [
	['SO', 'Organic Search', 0.38],
	['DI', 'Direct', 0.24],
	['RE', 'Referral', 0.14],
	['SOC', 'Organic Social', 0.1],
	['AI', 'AI Assistants', 0.07],
	['EM', 'Email', 0.05],
	['SP', 'Paid Search', 0.02]
] as const;
const REFERRERS = [
	['google.com', 'google.com', 0.4],
	['linkedin.com', 'linkedin.com', 0.18],
	['chatgpt.com', 'chatgpt.com', 0.12],
	['news.ycombinator.com', 'news.ycombinator.com', 0.1],
	['bing.com', 'bing.com', 0.08],
	['duckduckgo.com', 'duckduckgo.com', 0.05]
] as const;
const COUNTRIES = [
	['US', 'United States', 0.42],
	['GB', 'United Kingdom', 0.14],
	['DE', 'Germany', 0.11],
	['CA', 'Canada', 0.08],
	['FR', 'France', 0.07],
	['NL', 'Netherlands', 0.05],
	['AU', 'Australia', 0.04]
] as const;
const DEVICES = [
	['desktop', 'Desktop', 0.58],
	['mobile', 'Mobile', 0.37],
	['tablet', 'Tablet', 0.05]
] as const;
const CAMPAIGNS = [
	['spring-launch', 'spring-launch', 0.5],
	['newsletter-nov', 'newsletter-nov', 0.32],
	['webinar', 'webinar', 0.18]
] as const;
const DIMENSIONS: Record<string, readonly (readonly [string, string, number])[]> = {
	trafficSource: SOURCES,
	referrer: REFERRERS,
	country: COUNTRIES,
	deviceType: DEVICES,
	utmCampaign: CAMPAIGNS,
	region: [['CA-US', 'California', 0.3]],
	os: [
		['macOS', 'macOS', 0.4],
		['Windows', 'Windows', 0.35],
		['iOS', 'iOS', 0.15],
		['Android', 'Android', 0.1]
	],
	browser: [
		['Chrome', 'Chrome', 0.6],
		['Safari', 'Safari', 0.28],
		['Firefox', 'Firefox', 0.08],
		['Edge', 'Edge', 0.04]
	],
	language: [['en', 'English', 0.8]],
	locale: [['en-US', 'English (United States)', 0.7]],
	utmContent: [],
	utmMedium: [
		['email', 'email', 0.6],
		['social', 'social', 0.4]
	],
	utmSource: [
		['newsletter', 'newsletter', 0.6],
		['linkedin', 'linkedin', 0.4]
	],
	utmTerm: [],
	audienceIds: []
};
const DEVICE_SHARE: Record<string, number> = { desktop: 0.58, mobile: 0.37, tablet: 0.05 };

const ENGINES = [
	['chat-gpt', 'ChatGPT'],
	['claude', 'Claude'],
	['gemini', 'Gemini'],
	['perplexity', 'Perplexity']
] as const;

const TOPICS = [
	{ id: '66aa00000000000000000001', name: 'Website builders' },
	{ id: '66aa00000000000000000002', name: 'Design tools for teams' },
	{ id: '66aa00000000000000000003', name: 'Headless CMS' }
];
const PROMPTS = [
	['66bb00000000000000000001', 0, 'What is the best website builder for a marketing team?'],
	['66bb00000000000000000002', 0, 'Which website builders let designers work without developers?'],
	['66bb00000000000000000003', 1, 'What tools do design teams use to ship landing pages fast?'],
	['66bb00000000000000000004', 1, 'How do I hand off a website from design to marketing?'],
	['66bb00000000000000000005', 2, 'Which CMS works well for a company blog with many authors?'],
	['66bb00000000000000000006', 2, 'Headless CMS or visual CMS for a small team?']
] as const;
const CITED = [
	'g2.com',
	'reddit.com',
	'en.wikipedia.org',
	'capterra.com',
	'medium.com',
	'competitor.io',
	'rivalbuilder.com'
];
const COMPETITORS = ['competitor.io', 'rivalbuilder.com'];

interface Variation {
	id: string;
	name: string;
	/** Conversion rate around which the made-up results sit. */
	rate: number;
}
interface MockOptimization {
	id: string;
	name: string;
	type: 'test' | 'personalize' | 'aiOptimize';
	status: 'live' | 'draft' | 'ready' | 'archived' | 'off';
	variations: Variation[];
	/** Interval starts, days before now; the last runs until now (unless `ended`). */
	intervals: { startDaysAgo: number; endDaysAgo?: number }[];
	goals: { goalId: string; name: string; metricType: 'conversion' | 'value' }[];
}

const OPTIMIZATIONS: MockOptimization[] = [
	{
		id: 'opt-hero-headline',
		name: 'Homepage hero headline',
		type: 'test',
		status: 'live',
		variations: [
			{ id: 'var-base', name: 'Base', rate: 0.031 },
			{ id: 'var-b', name: 'Ship sites faster', rate: 0.038 },
			{ id: 'var-c', name: 'Your team’s website, without the wait', rate: 0.029 }
		],
		intervals: [{ startDaysAgo: 40, endDaysAgo: 21 }, { startDaysAgo: 21 }],
		goals: [
			{ goalId: 'goal-demo', name: 'Book a demo', metricType: 'conversion' },
			{ goalId: 'goal-signup', name: 'Sign up', metricType: 'conversion' }
		]
	},
	{
		id: 'opt-returning-offer',
		name: 'Returning visitors offer',
		type: 'personalize',
		status: 'live',
		variations: [
			{ id: 'var-p-base', name: 'Everyone else', rate: 0.02 },
			{ id: 'var-p-ret', name: 'Returning visitors', rate: 0.045 }
		],
		intervals: [{ startDaysAgo: 14 }],
		goals: [{ goalId: 'goal-signup', name: 'Sign up', metricType: 'conversion' }]
	},
	{
		id: 'opt-pricing-layout',
		name: 'Pricing page layout',
		type: 'aiOptimize',
		status: 'draft',
		variations: [
			{ id: 'var-ai-base', name: 'Base', rate: 0.05 },
			{ id: 'var-ai-1', name: 'Plans side by side', rate: 0.05 }
		],
		intervals: [],
		goals: [{ goalId: 'goal-upgrade', name: 'Start a paid plan', metricType: 'value' }]
	},
	{
		id: 'opt-old-cta',
		name: 'Footer call to action',
		type: 'test',
		status: 'archived',
		variations: [
			{ id: 'var-o-base', name: 'Base', rate: 0.012 },
			{ id: 'var-o-b', name: 'Talk to us', rate: 0.013 }
		],
		intervals: [{ startDaysAgo: 120, endDaysAgo: 90 }],
		goals: [{ goalId: 'goal-demo', name: 'Book a demo', metricType: 'conversion' }]
	}
];
const OPT_DIMENSIONS = [
	{ id: 'device', name: 'Device type' },
	{ id: 'country', name: 'Country' },
	{ id: 'visitorType', name: 'New or returning' },
	{ id: 'urlParameter', name: 'URL parameter' }
];
const OPT_SEGMENTS: Record<string, [string, string][]> = {
	device: [
		['desktop', 'Desktop'],
		['mobile', 'Mobile'],
		['tablet', 'Tablet']
	],
	country: [
		['US', 'United States'],
		['GB', 'United Kingdom'],
		['DE', 'Germany']
	],
	visitorType: [
		['new', 'New'],
		['returning', 'Returning']
	]
};

const GOALS = [
	{
		goalId: '101',
		name: 'Book a demo',
		isSiteGoal: true,
		goalType: 'click',
		scope: 'session',
		type: 'conversion',
		eventIds: ['ev-demo'],
		rate: 0.012
	},
	{
		goalId: '102',
		name: 'Newsletter sign-up',
		isSiteGoal: true,
		goalType: 'integration',
		integrationSource: 'hubspot',
		formId: 'hs-form-1',
		scope: 'session',
		type: 'conversion',
		eventIds: ['ev-news'],
		rate: 0.02
	},
	{
		goalId: '103',
		name: 'Pricing page visit',
		isSiteGoal: false,
		goalType: 'view',
		scope: 'pageview',
		type: 'value',
		valueType: 'static',
		value: 500,
		eventIds: ['ev-pricing'],
		rate: 0.06
	}
];

export function analyticsOps(
	json: Json,
	fail: Fail,
	sites: { id: string; displayName: string; analytics?: MockAnalytics | null }[],
	pages: Map<string, MockPage>,
	now: () => number,
	/** How long each analytics request takes, so overlapping ones collide as on Webflow. */
	delayMs = 0
) {
	const config = new Map(sites.map((s) => [s.id, s.analytics ?? null]));
	const names = new Map(sites.map((s) => [s.id, s.displayName]));
	const busy = new Set<string>();

	function sitePages(siteId: string) {
		return [...pages.values()].filter((p) => p.siteId === siteId && !p.archived && !p.draft);
	}

	/** Visitors to the whole site on one day. */
	function daily(siteId: string, day: number, metric: string, device: string | null) {
		const date = new Date(day);
		const weekend = date.getUTCDay() === 0 || date.getUTCDay() === 6 ? 0.62 : 1;
		// Steady growth, so comparisons with the period before show a change.
		const trend = 1 + ((day / DAY) % 365) / 220;
		const base = 420 * weekend * trend * (0.85 + noise(`${siteId}:${day}`) * 0.3);
		const share = device ? (DEVICE_SHARE[device] ?? 0) : 1;
		const per = metric === 'user' ? 0.78 : metric === 'pageview' ? 2.6 : 1;
		return Math.round(base * share * per);
	}

	function windowOf(url: URL, headers: Record<string, string>, maxDays = 100) {
		const start = url.searchParams.get('startTime');
		const end = url.searchParams.get('endTime');
		if (!start || !end || !/Z$/.test(start) || !/Z$/.test(end)) {
			return fail(400, 'analyze_input_validation', 'Invalid analyze request', headers);
		}
		const s = Date.parse(start);
		const e = Date.parse(end);
		if (!(e > s))
			return fail(400, 'invalid_time_range', 'endTime must be after startTime', headers);
		if (e - s > maxDays * DAY) {
			return fail(400, 'time_range_too_wide', 'The time range is longer than 100 days', headers);
		}
		return { s, e, window: { startTime: start, endTime: end } };
	}

	function days(s: number, e: number) {
		const out: number[] = [];
		for (let t = s; t < e; t += DAY) out.push(t);
		return out;
	}

	function totalFor(siteId: string, s: number, e: number, metric: string, device: string | null) {
		return days(s, e).reduce((acc, d) => acc + daily(siteId, d, metric, device), 0);
	}

	async function handle(
		request: Request,
		url: URL,
		template: string,
		params: Record<string, string>,
		grant: { siteIds: string[]; scopes: string[] },
		token: string,
		headers: Record<string, string>
	): Promise<Response | null> {
		if (request.method !== 'GET') return null;
		let product: 'analyze' | 'aeo' | 'optimize' | 'recommendations' | null = null;
		if (/^\/sites\/\{site_id\}\/analyze\//.test(template)) product = 'analyze';
		else if (/^\/sites\/\{site_id\}\/aeo\//.test(template)) product = 'aeo';
		else if (/^\/optimize/.test(template)) product = 'optimize';
		if (!product) return null;
		if (product !== 'optimize') {
			const c = config.get(params.site_id);
			if (!c?.[product]) {
				return fail(
					403,
					'forbidden',
					`This site doesn't have the ${product === 'analyze' ? 'Analyze add-on' : 'AEO analytics entitlement'}.`,
					headers
				);
			}
		}
		return exclusive(token, product, headers, () =>
			product === 'analyze'
				? analyze(url, template, params, headers)
				: product === 'aeo'
					? aeo(url, template, params, headers)
					: optimize(url, template, params, grant, headers)
		);
	}

	/** Beta: AEO recommendations, outside the v2 spec's routes. */
	async function beta(
		request: Request,
		url: URL,
		grant: { siteIds: string[]; scopes: string[] },
		token: string,
		headers: Record<string, string>
	): Promise<Response | null> {
		const m = url.pathname.match(
			/^\/beta\/sites\/([^/]+)\/aeo\/(recommendations(?:\/[^/]+)?|recommendation_settings)$/
		);
		if (!m || request.method !== 'GET') return null;
		const siteId = decodeURIComponent(m[1]);
		if (!grant.siteIds.includes(siteId)) {
			return fail(404, 'resource_not_found', 'Site not found', headers);
		}
		if (!grant.scopes.map((s) => s.toLowerCase()).includes('recommendations:read')) {
			return fail(
				403,
				'missing_scopes',
				'OAuthForbidden: missing scope recommendations:read',
				headers
			);
		}
		if (!config.get(siteId)?.recommendations) {
			return fail(403, 'forbidden', "This site doesn't have AEO recommendations.", headers);
		}
		return exclusive(token, 'aeo', headers, () => recommendations(siteId, m[2], url, headers));
	}

	async function exclusive(
		token: string,
		product: string,
		headers: Record<string, string>,
		run: () => Response
	): Promise<Response> {
		const key = `${token}:${product}`;
		if (busy.has(key)) {
			return fail(429, 'too_many_requests', 'Too Many Requests', {
				...headers,
				'retry-after': '1'
			});
		}
		busy.add(key);
		try {
			if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
			return run();
		} finally {
			busy.delete(key);
		}
	}

	// --- Analyze ---------------------------------------------------------------------------

	function analyze(
		url: URL,
		template: string,
		params: Record<string, string>,
		headers: Record<string, string>
	): Response {
		const siteId = params.site_id;
		const q = url.searchParams;
		const device = q.get('deviceType') ?? q.get('filter[deviceType][eq]');
		if (template.endsWith('/analyze/goals')) {
			return json(
				200,
				{
					goals: GOALS.map(({ rate: _rate, ...g }) => ({ ...g, updatedAt: '2026-06-01T00:00:00Z' }))
				},
				headers
			);
		}
		const w = windowOf(url, headers);
		if (w instanceof Response) return w;
		const { s, e, window } = w;
		const report = template.split('/').pop();
		if (template.endsWith('/goals/{goal_id}/performance')) {
			const goal = GOALS.find((g) => g.goalId === params.goal_id);
			if (!goal) return fail(404, 'resource_not_found', 'Goal not found', headers);
			const { rate: _rate, ...config } = goal;
			return json(
				200,
				{
					goal: config,
					window,
					bucketing: { granularityPeriod: 'day', bucketTimeZone: q.get('bucketTimeZone') ?? 'UTC' },
					data: days(s, e).map((d) => ({
						timestamp: isoZ(d),
						count: Math.round(
							daily(siteId, d, 'session', device) *
								goal.rate *
								(0.6 + noise(`${goal.goalId}:${d}`) * 0.8)
						)
					}))
				},
				headers
			);
		}
		switch (report) {
			case 'traffic': {
				const metric = q.get('metricScope') ?? 'session';
				return json(
					200,
					{
						report,
						window,
						metricScope: metric,
						bucketing: {
							granularityPeriod: 'day',
							bucketTimeZone: q.get('bucketTimeZone') ?? 'UTC'
						},
						data: days(s, e).map((d) => ({
							timestamp: isoZ(d),
							count: daily(siteId, d, metric, device)
						}))
					},
					headers
				);
			}
			case 'top_pages': {
				const list = sitePages(siteId);
				const sessions = totalFor(siteId, s, e, 'session', device);
				const tz = q.get('timeseries[bucketTimeZone]');
				const rows = list
					.map((p, i) => {
						const share = (1 / (i + 1.6)) * (0.7 + noise(p.id) * 0.6);
						return { p, share };
					})
					.map(({ p, share }) => ({
						pageId: p.id,
						title: p.seo.title || p.title,
						sessionCount: Math.round(sessions * share * 0.5),
						userCount: Math.round(sessions * share * 0.4),
						pageviewCount: Math.round(sessions * share * 0.9),
						...(p.collectionId ? { collectionId: p.collectionId, itemSlug: 'first-post' } : {}),
						...(tz
							? {
									timeseries: days(s, e).map((d) => ({
										timestamp: isoZ(d),
										pageviewCount: Math.round(daily(siteId, d, 'pageview', device) * share * 0.35)
									}))
								}
							: {})
					}));
				const sortBy = q.get('sortBy') ?? 'session';
				const key =
					sortBy === 'user'
						? 'userCount'
						: sortBy === 'pageview'
							? 'pageviewCount'
							: 'sessionCount';
				rows.sort((a, b) => b[key] - a[key]);
				const limit = Number(q.get('limit') ?? 25);
				return json(
					200,
					{
						report,
						window,
						sortBy,
						limit,
						...(tz ? { bucketing: { granularityPeriod: 'day', bucketTimeZone: tz } } : {}),
						data: rows.slice(0, limit)
					},
					headers
				);
			}
			case 'top_dimensions': {
				const dimension = q.get('dimension') ?? '';
				const values = DIMENSIONS[dimension];
				if (!values)
					return fail(400, 'analyze_input_validation', 'Invalid analyze request', headers);
				const metric = q.get('metricScope') ?? 'session';
				const total = totalFor(siteId, s, e, metric, device);
				const limit = Number(q.get('limit') ?? 25);
				return json(
					200,
					{
						report,
						window,
						dimension,
						metricScope: metric,
						limit,
						data: values
							.map(([key, name, share]) => ({
								attributeKey: key,
								name,
								count: Math.round(total * share * (0.9 + noise(`${siteId}:${key}`) * 0.2))
							}))
							.sort((a, b) => b.count - a.count)
							.slice(0, limit)
					},
					headers
				);
			}
			case 'top_events': {
				const sessions = totalFor(siteId, s, e, 'session', device);
				const events = [
					['ev-demo', 'Click: Book a demo', 'Home', 0.05],
					['ev-news', 'Form: Newsletter', 'Blog', 0.03],
					['ev-pricing', 'Click: See pricing', 'Home', 0.08],
					['ev-video', 'Play: Product video', 'Product', 0.04],
					['ev-contact', 'Form: Contact us', 'Contact', 0.01]
				] as const;
				return json(
					200,
					{
						report,
						window,
						limit: Number(q.get('limit') ?? 25),
						data: events.map(([id, name, page, rate]) => ({
							eventId: id,
							name,
							pageName: page,
							count: Math.round(sessions * rate)
						}))
					},
					headers
				);
			}
			case 'time_on_page':
				return json(
					200,
					{
						report,
						window,
						metricScope: q.get('metricScope') ?? 'pageview',
						data: [
							{ timestamp: window.startTime, averageSeconds: 74 + noise(siteId + device) * 40 }
						]
					},
					headers
				);
			case 'scroll_depth':
				return json(
					200,
					{
						report,
						window,
						data: [
							{ pageviewSharePercent: 75, depthPixels: 900 },
							{ pageviewSharePercent: 50, depthPixels: 1650 },
							{ pageviewSharePercent: 25, depthPixels: 3100 }
						]
					},
					headers
				);
			case 'browser_window_height':
				return json(
					200,
					{
						report,
						window,
						data: [{ averageBrowserWindowHeightPixels: device === 'mobile' ? 740 : 912 }]
					},
					headers
				);
			case 'page_flow': {
				const anchor = q.get('pageId');
				if (!anchor)
					return fail(400, 'analyze_input_validation', 'Invalid analyze request', headers);
				const direction = q.get('direction') ?? 'next';
				const others = sitePages(siteId).filter((p) => p.id !== anchor);
				const sessions = totalFor(siteId, s, e, 'session', device);
				return json(
					200,
					{
						report,
						window,
						direction,
						metricScope: q.get('metricScope') ?? 'session',
						pageId: anchor,
						limit: Number(q.get('limit') ?? 10),
						data: others
							.map((p) => ({
								pageId: p.id,
								title: p.seo.title || p.title,
								pageName: p.title,
								count: Math.round(sessions * 0.05 * noise(`${anchor}:${direction}:${p.id}`))
							}))
							.sort((a, b) => b.count - a.count)
							.slice(0, Number(q.get('limit') ?? 10))
					},
					headers
				);
			}
		}
		return fail(404, 'route_not_found', 'Not in the mock', headers);
	}

	// --- AEO -------------------------------------------------------------------------------

	/** Whether an answer mentions the brand: about a third of answers, more for some topics. */
	function mentions(siteId: string, promptIndex: number, engine: string, day: number) {
		const topic = PROMPTS[promptIndex][1];
		return noise(`${siteId}:${promptIndex}:${engine}:${day}`) < 0.22 + topic * 0.1;
	}

	function answers(
		siteId: string,
		s: number,
		e: number,
		engines: string[] | null,
		topicIds: string[] | null,
		promptIds: string[] | null
	) {
		const out: {
			day: number;
			prompt: number;
			engine: (typeof ENGINES)[number];
			mentioned: boolean;
			cited: string[];
		}[] = [];
		const today = Math.floor(now() / DAY) * DAY;
		for (const day of days(Math.max(s, today - 90 * DAY), Math.min(e, today + DAY))) {
			PROMPTS.forEach(([id, topic], prompt) => {
				if (topicIds && !topicIds.includes(TOPICS[topic].id)) return;
				if (promptIds && !promptIds.includes(id)) return;
				for (const engine of ENGINES) {
					if (engines && !engines.includes(engine[0])) continue;
					const n = noise(`${siteId}:${prompt}:${engine[0]}:${day}:cite`);
					const mentioned = mentions(siteId, prompt, engine[0], day);
					const own =
						names
							.get(siteId)
							?.toLowerCase()
							.replace(/[^a-z]+/g, '') ?? 'site';
					const cited = [
						CITED[Math.floor(n * CITED.length)],
						...(mentioned && n > 0.3 ? [`${own}.com`] : []),
						...(n > 0.6 ? [CITED[Math.floor(n * 13) % CITED.length]] : [])
					];
					out.push({ day, prompt, engine, mentioned, cited: [...new Set(cited)] });
				}
			});
		}
		return out;
	}

	function aeo(
		url: URL,
		template: string,
		params: Record<string, string>,
		headers: Record<string, string>
	): Response {
		const siteId = params.site_id;
		const q = url.searchParams;
		const c = config.get(siteId)!;
		const own =
			names
				.get(siteId)
				?.toLowerCase()
				.replace(/[^a-z]+/g, '') ?? 'site';
		const ownDomains = [`${own}.com`, `www.${own}.com`, `${own}.webflow.io`];
		const engineList = q.getAll('answerEngines').length
			? q.getAll('answerEngines')
			: q.get('answerEngine')
				? [q.get('answerEngine')!]
				: null;
		const topicIds = q.getAll('topicIds').length ? q.getAll('topicIds') : null;
		const promptIds = q.getAll('promptIds').length ? q.getAll('promptIds') : null;

		if (template.endsWith('/aeo/prompts')) {
			const status = q.get('status');
			const items = PROMPTS.map(([id, topic, text], i) => ({
				id,
				text,
				topic: TOPICS[topic],
				tags: i % 2 ? ['brand'] : [],
				status: i === 5 ? 'paused' : 'active',
				createdAt: '2026-09-01T00:00:00Z',
				lastRunAt: isoZ(Math.floor(now() / DAY) * DAY + 6 * 3600_000)
			})).filter(() => status !== 'archived');
			const limit = Number(q.get('limit') ?? 50);
			return json(200, { items: items.slice(0, limit) }, headers);
		}
		if (
			template.endsWith('/aeo/prompt_executions/{execution_id}') ||
			template.endsWith('/aeo/prompt_executions')
		) {
			const today = Math.floor(now() / DAY) * DAY;
			const start = q.get('startTime') ? Date.parse(q.get('startTime')!) : today - 89 * DAY;
			const end = q.get('endTime') ? Date.parse(q.get('endTime')!) : today + DAY;
			const promptFilter = q.get('promptId') ? [q.get('promptId')!] : null;
			const topicFilter = q.get('topicId') ? [q.get('topicId')!] : null;
			const all = answers(siteId, start, end, engineList, topicFilter, promptFilter)
				.sort((a, b) => b.day - a.day || a.prompt - b.prompt)
				.map((a) => {
					const [id, topic, text] = PROMPTS[a.prompt];
					const brand = names.get(siteId) ?? 'the site';
					const body = a.mentioned
						? `Good options include ${brand}, ${COMPETITORS[0]} and a few others. ${brand} stands out for visual editing and a built-in CMS, which suits marketing teams that want to publish without waiting on developers.`
						: `Popular choices include ${COMPETITORS[0]}, ${COMPETITORS[1]} and open-source tools. The right pick depends on your team's skills and how often you publish.`;
					return {
						id: `${id.slice(0, 12)}${a.engine[0].length.toString(16)}${(a.day / DAY).toString(16).padStart(11, '0')}`.slice(
							0,
							24
						),
						prompt: { id, text },
						promptStatus: 'active',
						topic: TOPICS[topic],
						answerEngine: { key: a.engine[0], name: a.engine[1] },
						status: 'completed',
						mentions: a.mentioned ? [brand] : [],
						citations: a.cited.map(
							(d) => `https://${d}/${d.includes(own) ? 'blog/why-teams-choose-us' : 'article'}`
						),
						tags: [],
						preview: body.slice(0, 500),
						createdAt: isoZ(a.day + 6 * 3600_000),
						updatedAt: isoZ(a.day + 6 * 3600_000),
						rawResponse: `${body}\n\nSources: ${a.cited.join(', ')}.`
					};
				});
			if (params.execution_id) {
				const hit = all.find((x) => x.id === params.execution_id);
				return hit
					? json(200, hit, headers)
					: fail(404, 'resource_not_found', 'Not found', headers);
			}
			const limit = Math.min(Number(q.get('limit') ?? 25), 25);
			const offset = Number(q.get('cursor') ?? 0) || 0;
			const page = all.slice(offset, offset + limit);
			const raw = q.get('includeRawResponse') === 'true';
			return json(
				200,
				{
					items: page.map(({ rawResponse, ...rest }) => (raw ? { ...rest, rawResponse } : rest)),
					...(offset + limit < all.length ? { nextCursor: String(offset + limit) } : {})
				},
				headers
			);
		}

		const w = windowOf(url, headers);
		if (w instanceof Response) return w;
		const { s, e, window } = w;
		const report = template.split('/').pop();
		const needsBrand = report === 'visibility' || report === 'visibility_breakdown';
		if (needsBrand && !c.brand) {
			return fail(
				400,
				'brand_not_configured',
				'Add your organization name in Organization info first.',
				headers
			);
		}
		const list = answers(siteId, s, e, engineList, topicIds, promptIds);
		const share = (xs: typeof list) =>
			xs.length ? xs.filter((a) => a.mentioned).length / xs.length : 0;
		const citeRate = (xs: typeof list) => {
			const withCites = xs.filter((a) => a.cited.length);
			return withCites.length
				? withCites.filter((a) => a.cited.some((d) => ownDomains.includes(d))).length /
						withCites.length
				: 0;
		};

		switch (report) {
			case 'bot_traffic':
				return json(
					200,
					{
						report,
						window,
						totalRequestCount: Math.round(((e - s) / DAY) * (180 + noise(siteId) * 60))
					},
					headers
				);
			case 'bot_traffic_pages': {
				const total = Math.round(((e - s) / DAY) * (180 + noise(siteId) * 60));
				const rows = sitePages(siteId).map((p, i) => ({
					requestCount: Math.round((total / (i + 2)) * (0.6 + noise(`${p.id}:bot`) * 0.4)),
					page: { pageId: p.id, title: p.seo.title || p.title }
				}));
				rows.push({ requestCount: Math.round(total * 0.3), page: undefined as never });
				return json(
					200,
					{
						report,
						window,
						data: rows
							.sort((a, b) => b.requestCount - a.requestCount)
							.slice(0, Number(q.get('limit') ?? 100))
							.map((r) => (r.page ? r : { requestCount: r.requestCount }))
					},
					headers
				);
			}
			case 'visibility': {
				const g = q.get('timeseries[granularityPeriod]');
				const step = g === 'week' ? 7 * DAY : DAY;
				const data = g
					? days(s, e)
							.filter((d) => (d - s) % step === 0)
							.map((d) => ({
								timestamp: isoZ(d),
								visibilityScore: share(list.filter((a) => a.day >= d && a.day < d + step))
							}))
					: [{ timestamp: window.startTime, visibilityScore: share(list) }];
				return json(
					200,
					{
						report,
						window,
						brandNames: [c.brand!],
						...(g
							? {
									bucketing: {
										granularityPeriod: g,
										bucketTimeZone: q.get('timeseries[bucketTimeZone]') ?? 'UTC'
									}
								}
							: {}),
						data
					},
					headers
				);
			}
			case 'visibility_breakdown':
			case 'citation_rate': {
				const by = q.get('breakdown') === 'prompt' ? 'prompt' : 'topic';
				const groups =
					by === 'topic'
						? TOPICS.map((t, i) => ({
								topic: t,
								rows: list.filter((a) => PROMPTS[a.prompt][1] === i)
							}))
						: PROMPTS.map(([id, , text], i) => ({
								prompt: { id, text },
								rows: list.filter((a) => a.prompt === i)
							}));
				const score = (rows: typeof list) =>
					report === 'citation_rate' ? citeRate(rows) : share(rows);
				const data = (groups as { rows: typeof list }[])
					.filter((g) => g.rows.length)
					.map(({ rows, ...ref }) => ({ value: score(rows), ...ref }))
					.sort((a, b) => b.value - a.value)
					.map(({ value, ...ref }) =>
						report === 'citation_rate'
							? { citationRate: value, ...ref }
							: { visibilityScore: value, ...ref }
					);
				return json(
					200,
					report === 'citation_rate'
						? { report, window, breakdown: by, domains: ownDomains, data }
						: { report, window, breakdown: by, brandNames: [c.brand!], data },
					headers
				);
			}
			case 'top_cited_domains': {
				const counts = new Map<string, number>();
				let all = 0;
				for (const a of list) {
					for (const d of a.cited) {
						counts.set(d, (counts.get(d) ?? 0) + 1);
						all++;
					}
				}
				return json(
					200,
					{
						report,
						window,
						data: [...counts.entries()]
							.sort((a, b) => b[1] - a[1])
							.slice(0, Number(q.get('limit') ?? 5))
							.map(([domain, n]) =>
								ownDomains.includes(domain)
									? {
											domain,
											citationRate: n / all,
											paths: [
												{
													path: '/blog/why-teams-choose-us',
													citationRate: (n / all) * 0.7,
													page: { pageId: sitePages(siteId)[0]?.id, title: 'Why teams choose us' }
												},
												{ path: '/pricing', citationRate: (n / all) * 0.3 }
											]
										}
									: {
											domain,
											citationRate: n / all,
											distinctPathCount: 3 + Math.floor(noise(domain) * 40)
										}
							)
					},
					headers
				);
			}
			case 'competitor_citations':
				return json(
					200,
					{
						report,
						window,
						competitorDomains: COMPETITORS,
						data: list
							.filter(
								(a) =>
									a.cited.some((d) => COMPETITORS.includes(d)) &&
									!a.cited.some((d) => ownDomains.includes(d))
							)
							.sort((a, b) => b.day - a.day)
							.slice(0, Number(q.get('limit') ?? 10))
							.map((a) => ({
								timestamp: isoZ(a.day + 6 * 3600_000),
								topic: TOPICS[PROMPTS[a.prompt][1]],
								prompt: { id: PROMPTS[a.prompt][0], text: PROMPTS[a.prompt][2] },
								answerEngine: { key: a.engine[0], name: a.engine[1] },
								citations: a.cited.map((d) => `https://${d}/article`)
							}))
					},
					headers
				);
		}
		return fail(404, 'route_not_found', 'Not in the mock', headers);
	}

	function recommendations(
		siteId: string,
		what: string,
		url: URL,
		headers: Record<string, string>
	) {
		const list = sitePages(siteId)
			.slice(0, 5)
			.map((p, i) => ({
				id: `${p.id.slice(0, 20)}rec${i}`.slice(0, 24).padEnd(24, '0'),
				rule: (
					[
						'page_description_required',
						'page_title_length_invalid',
						'page_schema_required',
						'broken_link',
						'page_description_stale'
					] as const
				)[i],
				status: i === 4 ? 'applied' : 'active',
				priority: (['high', 'medium', 'medium', 'critical', 'low'] as const)[i],
				topic: i === 2 ? 'schema' : i === 3 ? 'page' : 'metadata',
				type: 'gap',
				target: { kind: 'page', pageId: p.id },
				proposal:
					i === 0
						? {
								kind: 'page_description',
								seoDesc: `Learn how ${p.title.toLowerCase()} helps your team publish faster.`,
								currentValue: ''
							}
						: i === 1
							? {
									kind: 'page_title',
									seoTitle: `${p.title} | ${names.get(siteId)}`,
									currentValue: p.seo.title
								}
							: i === 2
								? {
										kind: 'page_schema',
										jsonLdSchema: {
											'@context': 'https://schema.org',
											'@type': 'WebPage',
											name: p.title
										}
									}
								: i === 3
									? { kind: 'broken_link', errorType: 'page_not_found' }
									: { kind: 'page_description', seoDesc: 'Updated description.' },
				evidence:
					i === 3
						? 'A link on this page points to /old-pricing, which no longer exists.'
						: `“${p.title}” is missing details answer engines use.`,
				action:
					i === 3
						? 'Point the link to a page that exists.'
						: 'Review the suggestion and apply it in Webflow.',
				audit: { id: '66cc00000000000000000001', runOn: '2026-11-30T03:00:00Z' },
				createdOn: '2026-11-30T03:05:00Z',
				updatedOn: '2026-11-30T03:05:00Z'
			}));
		if (what === 'recommendations/summary') {
			const by = (status: string) => {
				const rows = list.filter((r) => r.status === status);
				return {
					total: rows.length,
					byPriority: Object.fromEntries(
						['low', 'medium', 'high', 'critical'].map((p) => [
							p,
							rows.filter((r) => r.priority === p).length
						])
					)
				};
			};
			return json(
				200,
				{ active: by('active'), applied: by('applied'), dismissed: by('dismissed') },
				headers
			);
		}
		if (what === 'recommendations') {
			const statuses = url.searchParams.getAll('status');
			return json(
				200,
				{ items: list.filter((r) => !statuses.length || statuses.includes(r.status)) },
				headers
			);
		}
		if (what === 'recommendation_settings') {
			return json(
				200,
				{ ruleConfig: {}, recurringAuditsEnabled: true, lastAuditedOn: '2026-11-30T03:00:00Z' },
				headers
			);
		}
		const hit = list.find((r) => `recommendations/${r.id}` === what);
		return hit ? json(200, hit, headers) : fail(404, 'resource_not_found', 'Not found', headers);
	}

	// --- Optimize --------------------------------------------------------------------------

	function intervalsOf(o: MockOptimization) {
		const today = Math.floor(now() / DAY) * DAY;
		return o.intervals.map((i) => ({
			start: isoZ(today - i.startDaysAgo * DAY),
			...(i.endDaysAgo !== undefined ? { end: isoZ(today - i.endDaysAgo * DAY) } : {}),
			goals: o.goals.map((g, n) => ({
				...g,
				isPrimary: n === 0,
				scope: 'session',
				countingMethod: 'unique'
			}))
		}));
	}

	function results(o: MockOptimization, s: number, e: number, goalId: string, segment = '') {
		const sessionsPerDay = 140;
		const span = Math.max(1, (e - s) / DAY);
		const base = o.variations[0];
		return o.variations.map((v, i) => {
			const sessions = Math.round(
				((sessionsPerDay * span) / o.variations.length) * (0.9 + noise(`${v.id}:${segment}`) * 0.2)
			);
			const factor = goalId === o.goals[0]?.goalId ? 1 : 0.6;
			const rate = v.rate * factor * (0.92 + noise(`${v.id}:${goalId}:${segment}:${s}`) * 0.16);
			const conversions = Math.round(sessions * rate);
			const baseRate = base.rate * factor;
			// The modelled rate, not conversions / sessions: a day's handful of conversions would
			// make every variation's daily rate the same few values.
			return {
				variationId: v.id,
				name: v.name,
				sessions,
				users: Math.round(sessions * 0.82),
				conversions,
				conversionRate: sessions ? rate : 0,
				...(o.goals.find((g) => g.goalId === goalId)?.metricType === 'value'
					? { value: conversions * 4900, ...(conversions ? { valuePerConversion: 4900 } : {}) }
					: {}),
				...(o.type === 'personalize'
					? {}
					: {
							comparison: {
								isBaseline: i === 0,
								...(o.type === 'test' && i > 0
									? {
											isWinner:
												v.rate === Math.max(...o.variations.map((x) => x.rate)) && span > 10,
											lift: (rate - baseRate) / baseRate,
											statisticalSignificance: Math.min(
												0.99,
												(Math.abs(rate - baseRate) / baseRate) * 3 + span / 100
											)
										}
									: {}),
								...(o.type === 'aiOptimize' && i > 0 ? { strength: 0.4 + noise(v.id) * 0.5 } : {})
							}
						})
			};
		});
	}

	function optimize(
		url: URL,
		template: string,
		params: Record<string, string>,
		grant: { siteIds: string[] },
		headers: Record<string, string>
	): Response {
		const q = url.searchParams;
		const ids = sites.filter((x) => grant.siteIds.includes(x.id) && config.get(x.id)?.optimize);
		if (template === '/optimize') {
			return json(
				200,
				{
					references: ids.map((x) => ({
						optimizeId: `optz-${x.id.slice(-6)}`,
						resource: {
							type: 'webflow-site',
							siteId: x.id,
							workspaceId: 'ws1',
							displayName: x.displayName
						}
					}))
				},
				headers
			);
		}
		if (!ids.some((x) => `optz-${x.id.slice(-6)}` === params.optimize_id)) {
			return fail(404, 'resource_not_found', 'Optimize ID not found', headers);
		}
		if (template === '/optimize/{optimize_id}/optimizations') {
			const statuses = q.getAll('status').length ? q.getAll('status') : ['live', 'draft'];
			return json(
				200,
				{
					optimizations: OPTIMIZATIONS.filter((o) => statuses.includes(o.status)).map((o) => ({
						optimizationId: o.id,
						name: o.name,
						optimizationType: o.type,
						status: o.status,
						variationCount: o.variations.length,
						updatedAt: '2026-11-20T10:00:00Z',
						intervals: intervalsOf(o),
						currentGoals: o.goals.map((g) => ({
							...g,
							scope: 'session',
							countingMethod: 'unique',
							source: 'optimization'
						}))
					})),
					status: statuses
				},
				headers
			);
		}
		const o = OPTIMIZATIONS.find((x) => x.id === params.optimization_id);
		if (!o) return fail(404, 'resource_not_found', 'Optimization not found', headers);
		const start = Date.parse(q.get('intervalStart') ?? '');
		const end = Date.parse(q.get('intervalEnd') ?? '');
		if (!(end > start))
			return fail(400, 'validation_error', 'intervalEnd must be after intervalStart', headers);
		const intervals = intervalsOf(o);
		const inside = intervals.find(
			(i) =>
				start >= Date.parse(i.start) - 1000 &&
				end <= (i.end ? Date.parse(i.end) : now()) + 6 * 60_000
		);
		if (!inside)
			return fail(
				409,
				'interval_mismatch',
				'The date range must fall within one interval.',
				headers
			);
		const goalId = q.get('goalId') ?? inside.goals[0].goalId;
		const goal = o.goals.find((g) => g.goalId === goalId);
		if (!goal) return fail(400, 'validation_error', 'Unknown goalId', headers);
		const base = {
			intervalStart: new Date(start).toISOString(),
			intervalEnd: new Date(end).toISOString()
		};
		const report = template.split('/').pop();
		switch (report) {
			case 'summary':
				return json(
					200,
					{
						report: 'optimization_summary',
						...base,
						goal: { goalId, name: goal.name },
						optimizationType: o.type,
						variations: results(o, start, end, goalId)
					},
					headers
				);
			case 'trend': {
				const step = q.get('granularity') === 'weekly' ? 7 * DAY : DAY;
				const series = [];
				for (let t = start; t < end; t += step) {
					series.push({
						date: isoZ(t),
						variations: results(o, t, Math.min(end, t + step), goalId)
					});
				}
				return json(
					200,
					{
						report: 'optimization_trend',
						...base,
						goal: { goalId, name: goal.name },
						granularity: step === DAY ? 'daily' : 'weekly',
						timeZone: 'UTC',
						optimizationType: o.type,
						series
					},
					headers
				);
			}
			case 'audience-insights': {
				const groupBy = q.get('groupBy') ?? '';
				const dim = OPT_DIMENSIONS.find((d) => d.id === groupBy);
				if (!dim || groupBy === 'urlParameter')
					return fail(400, 'validation_error', 'Unknown groupBy', headers);
				const segments = OPT_SEGMENTS[groupBy] ?? [];
				return json(
					200,
					{
						report: 'optimization_audience_insights',
						...base,
						goal: { goalId, name: goal.name },
						optimizationType: o.type,
						groupedBy: dim,
						variations: o.variations.map((v, i) => ({
							variationId: v.id,
							name: v.name,
							segments: segments.map(([value, label]) => {
								const r = results(o, start, end, goalId, value)[i];
								const baseline = results(o, start, end, goalId, value)[0];
								const lift =
									i === 0
										? undefined
										: (r.conversionRate - baseline.conversionRate) / (baseline.conversionRate || 1);
								return {
									segment: value,
									segmentLabel: label,
									sessions: Math.round(r.sessions / segments.length),
									users: Math.round(r.users / segments.length),
									conversions: Math.round(r.conversions / segments.length),
									conversionRate: r.conversionRate,
									...(lift === undefined
										? {}
										: {
												lift,
												trendDirection: lift > 0.05 ? 'up' : lift < -0.05 ? 'down' : 'sideways',
												confidence: 0.5 + noise(`${v.id}:${value}`) * 0.45
											})
								};
							})
						}))
					},
					headers
				);
			}
			case 'goals':
				return json(
					200,
					{
						...base,
						goals: inside.goals,
						currentGoals: o.goals.map((g) => ({
							...g,
							scope: 'session',
							countingMethod: 'unique',
							source: 'optimization'
						}))
					},
					headers
				);
			case 'dimensions':
				return json(200, { ...base, dimensions: OPT_DIMENSIONS }, headers);
			case 'values': {
				const values = OPT_SEGMENTS[params.dimension_id] ?? [];
				return json(
					200,
					{
						...base,
						dimension: OPT_DIMENSIONS.find((d) => d.id === params.dimension_id),
						values: values.map(([value, label]) => ({
							value,
							label,
							eventCount: Math.round(noise(value) * 1000)
						}))
					},
					headers
				);
			}
		}
		return fail(404, 'route_not_found', 'Not in the mock', headers);
	}

	return { handle, beta };
}
