import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/d1';
import * as schema from '../lib/server/db/schema';
import { attemptDelivery, giveUp } from '../lib/server/outbound';

export interface DeliveryParams {
	deliveryId: string;
}

/** Thrown to retry a delivery the receiver could take later (5xx, timeouts, 429). */
class TryAgain extends Error {}

/**
 * Sends one outbound webhook delivery: up to six attempts over about 15 minutes (30 s, 1, 2, 4
 * and 8 minutes apart). A receiver that refuses outright (most 4xx) is not retried.
 */
export class DeliveryWorkflow extends WorkflowEntrypoint<Env, DeliveryParams> {
	async run(event: WorkflowEvent<DeliveryParams>, step: WorkflowStep) {
		const db = drizzle(this.env.DB, { schema });
		const { deliveryId } = event.payload;
		try {
			return await step.do(
				'deliver',
				{ retries: { limit: 5, delay: '30 seconds', backoff: 'exponential' }, timeout: '1 minute' },
				async () => {
					const result = await attemptDelivery(db, deliveryId);
					if (!result.ok && result.retry) throw new TryAgain(result.error);
					if (!result.ok) await giveUp(db, deliveryId);
					return { ok: result.ok, status: result.status ?? null };
				}
			);
		} catch {
			await step.do('give up', async () => giveUp(db, deliveryId));
			return { ok: false, status: null };
		}
	}
}
