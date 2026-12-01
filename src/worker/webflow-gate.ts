import { DurableObject } from 'cloudflare:workers';
import {
	TokenBucket,
	type AcquireResult,
	type BucketState,
	type Priority
} from '../lib/server/webflow/rate-limit';

/**
 * One instance per Webflow API token (addressed by `idFromName(tokenFingerprint)`), so every
 * request made with that token, from any isolate, draws from the same bucket.
 */
export class WebflowGate extends DurableObject<Env> {
	private bucket: TokenBucket;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		const saved = ctx.storage.kv.get<BucketState>('bucket');
		this.bucket = new TokenBucket(saved);
	}

	private save() {
		this.ctx.storage.kv.put('bucket', this.bucket.state);
	}

	acquire(priority: Priority = 'interactive', cost = 1): AcquireResult {
		const result = this.bucket.acquire(priority, Date.now(), cost);
		this.save();
		return result;
	}

	report(input: {
		limit?: number | null;
		remaining?: number | null;
		retryAfterSec?: number | null;
	}) {
		this.bucket.report(input, Date.now());
		this.save();
	}

	acquirePublish(): AcquireResult {
		const result = this.bucket.acquirePublish(Date.now());
		this.save();
		return result;
	}

	snapshot(): BucketState {
		return { ...this.bucket.state };
	}
}
