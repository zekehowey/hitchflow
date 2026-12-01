// Everything the Worker exports besides SvelteKit's fetch handler.
// scripts/postbuild.mjs bundles this file and re-exports it from the deployed entry:
// named exports become Durable Object / Workflow classes, the default export's handlers
// are merged into the Worker's default handler.

export { WebflowGate } from './webflow-gate';
export { ReviewRoom } from './review-room';
export { SiteSync, SiteSyncWorkflow } from './site-sync';

export default {
	/** Only reached in local dev, where this file runs as its own Worker (scripts/dev.mjs). */
	async fetch() {
		return new Response('hitchflow runtime worker', { status: 404 });
	},
	/** Cron trigger: mirror reconciliation and webhook health check (implemented in phase 2). */
	async scheduled(controller: ScheduledController) {
		console.log(
			JSON.stringify({ event: 'cron', cron: controller.cron, at: controller.scheduledTime })
		);
	}
} satisfies ExportedHandler<Env>;
