// Webflow's analytics products (Analyze, AEO and Optimize): types and helpers shared by the server
// and the browser. Every dashboard is read-only.

/** Which of Webflow's analytics products a site has, as last read. */
export interface SiteAnalytics {
	/** Analyze: visitor traffic, pages, sources, events and goals. */
	analyze: boolean;
	/** AEO analytics: how answer engines (ChatGPT, Claude, …) see and cite the site. */
	aeo: boolean;
	/** The site's Optimize configuration, for tests and personalization. */
	optimizeId: string | null;
	/** AEO recommendations (beta; needs the recommendations:read scope). */
	recommendations: boolean;
}

export const NO_ANALYTICS: SiteAnalytics = {
	analyze: false,
	aeo: false,
	optimizeId: null,
	recommendations: false
};

export const RANGES = { '7d': 7, '28d': 28, '90d': 90 } as const;
export type Range = keyof typeof RANGES;
export const RANGE_LABEL: Record<Range, string> = {
	'7d': 'Last 7 days',
	'28d': 'Last 28 days',
	'90d': 'Last 90 days'
};

export const DEFAULT_RANGE: Range = '28d';
export const isRange = (s: string | null | undefined): s is Range => !!s && s in RANGES;

/** What a range's change is measured against, or null when Webflow can't reach that far back. */
export function comparedTo(range: Range): string | null {
	const days = RANGES[range];
	return days * 2 <= 100 ? `the ${days} days before` : null;
}

/** The viewer's time zone, so "today" and each day's totals match their calendar. */
export function browserTimeZone(): string {
	try {
		return safeTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
	} catch {
		return 'UTC';
	}
}

export const DEVICES = ['desktop', 'mobile', 'tablet'] as const;
export type Device = (typeof DEVICES)[number];
export const DEVICE_LABEL: Record<Device, string> = {
	desktop: 'Desktop',
	mobile: 'Mobile',
	tablet: 'Tablet'
};

export const METRICS = ['session', 'user', 'pageview'] as const;
export type Metric = (typeof METRICS)[number];
export const METRIC_LABEL: Record<Metric, string> = {
	session: 'Sessions',
	user: 'Visitors',
	pageview: 'Page views'
};

export const ENGINES = ['chat-gpt', 'claude', 'gemini', 'perplexity'] as const;
export type Engine = (typeof ENGINES)[number];
export const ENGINE_LABEL: Record<Engine, string> = {
	'chat-gpt': 'ChatGPT',
	claude: 'Claude',
	gemini: 'Gemini',
	perplexity: 'Perplexity'
};

/** A report's time range: UTC timestamps, start inclusive, end exclusive. */
export type Window = { startTime: string; endTime: string };

/** A time zone the browser and Webflow both understand, or UTC. */
export function safeTimeZone(tz: string | null | undefined): string {
	if (!tz || tz.length > 64) return 'UTC';
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: tz });
		return tz;
	} catch {
		return 'UTC';
	}
}

/** How far `tz`'s clock is ahead of UTC at an instant, in milliseconds. */
function offsetMs(utc: number, tz: string): number {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone: tz,
		hourCycle: 'h23',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit'
	}).formatToParts(new Date(utc));
	const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
	const asUtc = Date.UTC(
		get('year'),
		get('month') - 1,
		get('day'),
		get('hour'),
		get('minute'),
		get('second')
	);
	return asUtc - (utc - (utc % 1000));
}

/** The UTC instant of midnight at the start of a local date in `tz` (day may overflow). */
function localMidnight(year: number, month: number, day: number, tz: string): number {
	const guess = Date.UTC(year, month, day);
	const first = guess - offsetMs(guess, tz);
	return guess - offsetMs(first, tz);
}

/** Webflow wants UTC timestamps ending in Z, without milliseconds. */
export const isoZ = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * The last `days` whole local days in `tz`, today included, as Webflow's report window; `before`
 * gives the same length of time just before it, for comparisons.
 */
export function rangeWindow(days: number, tz: string, now = Date.now(), before = 0): Window {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone: tz,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit'
	}).formatToParts(new Date(now));
	const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
	const [y, m, d] = [get('year'), get('month') - 1, get('day')];
	const end = d + 1 - before * days;
	return {
		startTime: isoZ(localMidnight(y, m, end - days, tz)),
		endTime: isoZ(localMidnight(y, m, end, tz))
	};
}

/** The change from `previous` to `current` as a fraction, or null when there's nothing to compare. */
export function change(current: number, previous: number | null | undefined): number | null {
	if (previous === null || previous === undefined || previous === 0) return null;
	return (current - previous) / previous;
}

export function formatCount(n: number): string {
	return new Intl.NumberFormat(undefined, {
		notation: n >= 100_000 ? 'compact' : 'standard',
		maximumFractionDigits: n >= 100_000 ? 1 : 0
	}).format(n);
}

/** A fraction (0.19) as a percentage ("19%"). */
export function formatPercent(fraction: number, digits = 0): string {
	return new Intl.NumberFormat(undefined, {
		style: 'percent',
		maximumFractionDigits: digits,
		minimumFractionDigits: digits
	}).format(fraction);
}

/** A change as "+12%" or "−3%". */
export function formatChange(fraction: number): string {
	const pct = Math.round(fraction * 100);
	return pct === 0 ? '±0%' : `${pct > 0 ? '+' : '−'}${Math.abs(pct)}%`;
}

export function formatDuration(seconds: number): string {
	const s = Math.round(seconds);
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
}

/** Cents in US dollars, as Analyze reports goal values. */
export function formatUsd(cents: number): string {
	return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(
		cents / 100
	);
}

/** Webflow's AEO recommendation rules, in words. */
const RULE_LABEL: Record<string, string> = {
	asset_alt_text_required: 'Image needs alt text',
	page_title_required: 'Page needs a title',
	page_title_length_invalid: 'Page title is too long or too short',
	page_title_stale: 'Page title is out of date',
	page_description_required: 'Page needs a description',
	page_description_length_invalid: 'Page description is too long or too short',
	page_description_stale: 'Page description is out of date',
	page_schema_required: 'Page needs schema markup',
	page_schema_stale: 'Schema markup is out of date',
	broken_link: 'Broken link',
	item_recommendation: 'CMS item suggestion'
};
export const ruleLabel = (rule: string) =>
	RULE_LABEL[rule] ?? rule.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());

export const PRIORITIES = ['critical', 'high', 'medium', 'low'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABEL: Record<Priority, string> = {
	critical: 'Critical',
	high: 'High',
	medium: 'Medium',
	low: 'Low'
};

/** A change in a share, in percentage points ("+4 pts"). */
export function formatPoints(fraction: number): string {
	const pts = Math.round(fraction * 100);
	return pts === 0 ? '±0 pts' : `${pts > 0 ? '+' : '−'}${Math.abs(pts)} pts`;
}

export const OPTIMIZATION_TYPE_LABEL: Record<string, string> = {
	test: 'A/B test',
	personalize: 'Personalization',
	aiOptimize: 'AI optimization'
};
export const OPTIMIZATION_STATUS_LABEL: Record<string, string> = {
	live: 'Live',
	draft: 'Draft',
	ready: 'Ready',
	archived: 'Archived',
	off: 'Off'
};
