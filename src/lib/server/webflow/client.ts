import type { AcquireResult, Priority } from './rate-limit';
import {
	API_BASE,
	type TokenIntrospection,
	type WebflowErrorBody,
	type WebflowRegion,
	type WebflowSite
} from './types';

/** The rate limiter seen from the client: the WebflowGate Durable Object, or a test double. */
export interface Gate {
	acquire(priority: Priority, cost?: number): Promise<AcquireResult> | AcquireResult;
	report(input: {
		limit?: number | null;
		remaining?: number | null;
		retryAfterSec?: number | null;
	}): Promise<void> | void;
}

export class WebflowApiError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
		readonly details: unknown[] = [],
		readonly retryAfterSec: number | null = null
	) {
		super(message);
		this.name = 'WebflowApiError';
	}

	/** The token is wrong, revoked, or expired after a year of inactivity. */
	get isAuthError() {
		return this.status === 401;
	}

	/** The token is valid but lacks a scope (or the plan lacks the feature). */
	get isForbidden() {
		return this.status === 403;
	}
}

export interface ClientOptions {
	token: string;
	region?: WebflowRegion;
	/** Overrides the region's base URL (used by tests and the mock server). */
	baseUrl?: string;
	gate?: Gate | null;
	fetch?: typeof fetch;
	/** Retries after a 429. */
	maxRetries?: number;
	/** Interactive requests give up rather than wait longer than this for capacity. */
	maxInteractiveWaitMs?: number;
	sleep?: (ms: number) => Promise<void>;
}

export interface RequestOptions {
	/** Arrays repeat the key (`status=live&status=draft`), as Webflow's list filters expect. */
	query?: Record<
		string,
		string | number | boolean | undefined | null | readonly (string | number)[]
	>;
	/** Call Webflow's beta API (same paths, under /beta instead of /v2). */
	beta?: boolean;
	body?: unknown;
	priority?: Priority;
	signal?: AbortSignal;
	/**
	 * A limit of its own (site publishing: one a minute): a 429 here doesn't mean the token's
	 * rate limit is spent, so it isn't reported to the gate, and it isn't waited out here.
	 */
	ownLimit?: boolean;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function headerNumber(headers: Headers, name: string): number | null {
	const value = headers.get(name);
	if (value == null || value === '') return null;
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
}

export function createWebflowClient(options: ClientOptions) {
	const base = (options.baseUrl ?? API_BASE[options.region ?? 'us']).replace(/\/$/, '');
	const doFetch = options.fetch ?? fetch;
	const sleep = options.sleep ?? defaultSleep;
	const maxRetries = options.maxRetries ?? 3;
	const maxInteractiveWaitMs = options.maxInteractiveWaitMs ?? 15_000;

	async function waitForCapacity(priority: Priority) {
		if (!options.gate) return;
		let waited = 0;
		for (;;) {
			const result = await options.gate.acquire(priority);
			if (result.ok) return;
			if (priority === 'interactive' && waited + result.retryInMs > maxInteractiveWaitMs) {
				throw new WebflowApiError(
					429,
					'too_many_requests',
					'Webflow is busy for this site. Try again in a moment.',
					[],
					Math.ceil(result.retryInMs / 1000)
				);
			}
			await sleep(result.retryInMs);
			waited += result.retryInMs;
		}
	}

	async function request<T>(method: string, path: string, req: RequestOptions = {}): Promise<T> {
		const priority = req.priority ?? 'interactive';
		const url = new URL((req.beta ? base.replace(/\/v2$/, '/beta') : base) + path);
		for (const [k, v] of Object.entries(req.query ?? {})) {
			if (Array.isArray(v)) for (const each of v) url.searchParams.append(k, String(each));
			else if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
		}

		for (let attempt = 0; ; attempt++) {
			await waitForCapacity(priority);
			const response = await doFetch(url, {
				method,
				signal: req.signal,
				headers: {
					authorization: `Bearer ${options.token}`,
					accept: 'application/json',
					...(req.body !== undefined ? { 'content-type': 'application/json' } : {})
				},
				body: req.body !== undefined ? JSON.stringify(req.body) : undefined
			});

			const retryAfterSec =
				response.status === 429 ? (headerNumber(response.headers, 'retry-after') ?? 60) : null;
			await options.gate?.report({
				limit: headerNumber(response.headers, 'x-ratelimit-limit'),
				remaining: headerNumber(response.headers, 'x-ratelimit-remaining'),
				retryAfterSec: req.ownLimit ? null : retryAfterSec
			});

			if (response.status === 429 && attempt < maxRetries && !req.ownLimit) {
				if (priority === 'interactive' && retryAfterSec! * 1000 > maxInteractiveWaitMs) {
					throw new WebflowApiError(
						429,
						'too_many_requests',
						'Webflow rate limit reached. Try again in a minute.',
						[],
						retryAfterSec
					);
				}
				await sleep(retryAfterSec! * 1000);
				continue;
			}

			if (!response.ok) {
				let body: WebflowErrorBody = {};
				try {
					body = await response.json<WebflowErrorBody>();
				} catch {
					// non-JSON error body
				}
				throw new WebflowApiError(
					response.status,
					body.code ?? `http_${response.status}`,
					body.message ?? response.statusText ?? 'Webflow request failed',
					body.details ?? [],
					retryAfterSec
				);
			}

			if (response.status === 204) return undefined as T;
			const text = await response.text();
			return (text ? JSON.parse(text) : undefined) as T;
		}
	}

	return {
		request,
		introspect: () => request<TokenIntrospection>('GET', '/token/introspect'),
		listSites: () => request<{ sites: WebflowSite[] }>('GET', '/sites').then((r) => r.sites ?? []),
		getSite: (siteId: string) => request<WebflowSite>('GET', `/sites/${encodeURIComponent(siteId)}`)
	};
}

export type WebflowClient = ReturnType<typeof createWebflowClient>;
