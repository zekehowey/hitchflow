import { describe, expect, it } from 'vitest';
import { TokenBucket } from '../../src/lib/server/webflow/rate-limit';

describe('TokenBucket', () => {
	it('spends tokens and refills at capacity per minute', () => {
		const bucket = new TokenBucket({ capacity: 60, tokens: 2 });
		expect(bucket.acquire('interactive', 1_000).ok).toBe(true);
		expect(bucket.acquire('interactive', 1_000).ok).toBe(true);
		const denied = bucket.acquire('interactive', 1_000);
		expect(denied.ok).toBe(false);
		expect(denied.retryInMs).toBe(1_000); // 60/min = 1 token per second
		expect(bucket.acquire('interactive', 2_000).ok).toBe(true);
	});

	it('keeps a reserve that background work cannot spend', () => {
		const bucket = new TokenBucket({ capacity: 10, tokens: 3 }, { interactiveReserve: 0.2 });
		expect(bucket.acquire('background', 0).ok).toBe(true); // 3 -> 2
		expect(bucket.acquire('background', 0).ok).toBe(false); // 2 tokens are the reserve
		expect(bucket.acquire('interactive', 0).ok).toBe(true);
	});

	it('follows the limit and remaining count Webflow reports', () => {
		const bucket = new TokenBucket({ capacity: 60, tokens: 60 });
		bucket.report({ limit: 120, remaining: 5 }, 0);
		expect(bucket.state.capacity).toBe(120);
		expect(bucket.state.tokens).toBe(5);
	});

	it('blocks everything until Retry-After passes after a 429', () => {
		const bucket = new TokenBucket({ capacity: 60, tokens: 60 });
		bucket.report({ retryAfterSec: 30 }, 0);
		expect(bucket.acquire('interactive', 10_000)).toEqual({ ok: false, retryInMs: 20_000 });
		expect(bucket.acquire('interactive', 31_000).ok).toBe(true);
	});

	it('allows one site publish per minute', () => {
		const bucket = new TokenBucket();
		expect(bucket.acquirePublish(100_000).ok).toBe(true);
		expect(bucket.acquirePublish(130_000)).toEqual({ ok: false, retryInMs: 30_000 });
		expect(bucket.acquirePublish(160_000).ok).toBe(true);
	});
});
