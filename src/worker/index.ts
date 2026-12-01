// Everything the Worker exports besides SvelteKit's fetch handler.
// scripts/postbuild.mjs bundles this file and re-exports it from the deployed entry:
// named exports become Durable Object / Workflow classes; the default export's `fetch`
// serves the paths in routes.json, and `scheduled` is the cron handler.

import { handleRealtime } from './realtime-route';

export { WebflowGate } from './webflow-gate';
export { ReviewRoom } from './review-room';
export { RealtimeHub } from './realtime-hub';
export { SiteSync, SiteSyncWorkflow } from './site-sync';

export default {
	async fetch(request, env) {
		const { pathname } = new URL(request.url);
		if (pathname === '/api/realtime') return handleRealtime(request, env);
		return new Response('Not found', { status: 404 });
	},
	/** Cron trigger: mirror reconciliation and webhook health check (implemented in phase 2). */
	async scheduled(controller: ScheduledController) {
		console.log(
			JSON.stringify({ event: 'cron', cron: controller.cron, at: controller.scheduledTime })
		);
	}
} satisfies ExportedHandler<Env>;
