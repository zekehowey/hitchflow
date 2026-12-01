import {
	DurableObject,
	WorkflowEntrypoint,
	type WorkflowEvent,
	type WorkflowStep
} from 'cloudflare:workers';

const DEBOUNCE_MS = 5_000;

/**
 * One instance per connected site. Webhook deliveries call `enqueue`; bursts (a bulk import
 * fires one webhook per item) are coalesced by an alarm into a single targeted refresh.
 */
export class SiteSync extends DurableObject<Env> {
	enqueue(change: { collectionId?: string; itemId?: string; kind: string }) {
		const pending = this.ctx.storage.kv.get<(typeof change)[]>('pending') ?? [];
		pending.push(change);
		this.ctx.storage.kv.put('pending', pending);
		this.ctx.storage.kv.put('siteId', this.ctx.id.name ?? null);
		return this.ctx.storage.setAlarm(Date.now() + DEBOUNCE_MS);
	}

	pendingCount(): number {
		return (this.ctx.storage.kv.get<unknown[]>('pending') ?? []).length;
	}

	async alarm() {
		const pending = this.ctx.storage.kv.get<unknown[]>('pending') ?? [];
		if (pending.length === 0) return;
		this.ctx.storage.kv.delete('pending');
		const siteId = this.ctx.storage.kv.get<string>('siteId');
		if (!siteId) return;
		await this.env.SITE_SYNC_WORKFLOW.create({
			params: { siteId, mode: 'targeted', changes: pending }
		});
	}
}

export interface SiteSyncParams {
	siteId: string;
	mode: 'full' | 'targeted';
	changes?: unknown[];
}

/**
 * Pages through a site's Webflow content into the D1 mirror. Each step stays small so it
 * fits the per-invocation subrequest budget and can be retried on its own. Phase 0 proves
 * the Workflow is wired up; the mirror itself lands in phase 2.
 */
export class SiteSyncWorkflow extends WorkflowEntrypoint<Env, SiteSyncParams> {
	async run(event: WorkflowEvent<SiteSyncParams>, step: WorkflowStep) {
		const started = await step.do('record start', async () => ({
			siteId: event.payload.siteId,
			mode: event.payload.mode,
			at: new Date().toISOString()
		}));
		return started;
	}
}
