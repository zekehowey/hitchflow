/**
 * Token bucket for one Webflow API token.
 *
 * Webflow allows 60 or 120 requests per minute per token depending on the site plan, and
 * reports the live numbers in `X-RateLimit-Limit` / `X-RateLimit-Remaining`. The bucket starts
 * from a conservative guess, then follows what the API reports. Background work (sync, bulk
 * jobs) cannot spend the last `interactiveReserve` share of tokens, so people clicking around
 * the editor are never stuck behind a sync.
 *
 * Webflow counts requests in fixed one-minute windows, so once it reports zero remaining the
 * bucket stops until the window it saw start has ended, instead of trickling requests into
 * 429s.
 */

export type Priority = 'interactive' | 'background';

export interface BucketState {
	capacity: number;
	tokens: number;
	/** Last refill time; null until first use. */
	updatedAt: number | null;
	blockedUntil: number;
	/** Estimated start of Webflow's current one-minute window (when Remaining was Limit - 1). */
	windowStart: number | null;
	lastPublishAt: number;
}

export interface AcquireResult {
	ok: boolean;
	/** When `ok` is false: how long to wait before asking again. */
	retryInMs: number;
}

export const DEFAULT_CAPACITY = 60;
export const PUBLISH_INTERVAL_MS = 60_000;

export class TokenBucket {
	state: BucketState;
	readonly interactiveReserve: number;

	constructor(state?: Partial<BucketState>, options: { interactiveReserve?: number } = {}) {
		this.state = {
			capacity: DEFAULT_CAPACITY,
			tokens: DEFAULT_CAPACITY,
			updatedAt: null,
			blockedUntil: 0,
			windowStart: null,
			lastPublishAt: 0,
			...state
		};
		this.interactiveReserve = options.interactiveReserve ?? 0.2;
	}

	private refill(now: number) {
		const { capacity, tokens, updatedAt } = this.state;
		if (updatedAt === null) {
			this.state.updatedAt = now;
			return;
		}
		const elapsed = Math.max(0, now - updatedAt);
		const perMs = capacity / 60_000;
		this.state.tokens = Math.min(capacity, tokens + elapsed * perMs);
		this.state.updatedAt = now;
	}

	acquire(priority: Priority, now: number, cost = 1): AcquireResult {
		if (now < this.state.blockedUntil) {
			return { ok: false, retryInMs: this.state.blockedUntil - now };
		}
		if (this.state.blockedUntil > 0) {
			// The window Webflow blocked us for has reset.
			this.state.blockedUntil = 0;
			this.state.tokens = this.state.capacity;
			this.state.updatedAt = now;
		}
		this.refill(now);
		const floor = priority === 'background' ? this.state.capacity * this.interactiveReserve : 0;
		const available = this.state.tokens - floor;
		if (available >= cost) {
			this.state.tokens -= cost;
			return { ok: true, retryInMs: 0 };
		}
		const perMs = this.state.capacity / 60_000;
		return { ok: false, retryInMs: Math.ceil((cost - available) / perMs) };
	}

	/** Align with the headers Webflow returned for a request. */
	report(
		input: { limit?: number | null; remaining?: number | null; retryAfterSec?: number | null },
		now: number
	) {
		this.refill(now);
		if (input.limit && input.limit > 0) {
			this.state.capacity = input.limit;
			this.state.tokens = Math.min(this.state.tokens, input.limit);
		}
		if (input.remaining != null && input.remaining >= 0) {
			this.state.tokens = Math.min(this.state.tokens, input.remaining);
			const limit = input.limit ?? this.state.capacity;
			if (input.remaining >= limit - 1) this.state.windowStart = now;
			if (input.remaining === 0) {
				const start = this.state.windowStart;
				const reset = start !== null && now - start < 60_000 ? start + 60_000 : now + 60_000;
				this.state.blockedUntil = Math.max(this.state.blockedUntil, reset);
			}
		}
		if (input.retryAfterSec != null && input.retryAfterSec > 0) {
			this.state.tokens = 0;
			this.state.blockedUntil = Math.max(this.state.blockedUntil, now + input.retryAfterSec * 1000);
		}
	}

	/** Webflow allows one successful site publish per minute. */
	acquirePublish(now: number): AcquireResult {
		const next = this.state.lastPublishAt + PUBLISH_INTERVAL_MS;
		if (now < next) return { ok: false, retryInMs: next - now };
		this.state.lastPublishAt = now;
		return { ok: true, retryInMs: 0 };
	}
}
