// Everything the Worker exports besides SvelteKit's fetch handler.
// scripts/postbuild.mjs bundles this file and re-exports it from the deployed entry:
// named exports become Durable Object / Workflow classes; the default export's `fetch`
// serves the paths in routes.json, and `scheduled` is the cron handler.

import { drizzle } from 'drizzle-orm/d1';
import * as schema from '../lib/server/db/schema';
import { startSync } from '../lib/server/cms/start';
import { handleAssetUpload } from './assets-route';
import { handleFontUpload } from './fonts-route';
import { handleWebhook } from './webhook-route';
import { handleReviewProxy } from './review-proxy';
import { handleFormUploads } from './form-uploads-route';
import { handleReviewEmbed } from './review-embed-route';
import { cleanUpFormUploads } from '../lib/server/forms/uploads-cleanup';
import { pruneNotifications, sendDigests } from '../lib/server/notifications';
import { pruneDeliveries } from '../lib/server/outbound';
import { pruneReportCache } from '../lib/server/analytics/webflow';
import { handleRealtime } from './realtime-route';

export { WebflowGate } from './webflow-gate';
export { ReviewRoom } from './review-room';
export { RealtimeHub } from './realtime-hub';
export { SiteSync, SiteSyncWorkflow } from './site-sync';
export { PublishWorkflow } from './publish';
export { DeliveryWorkflow } from './deliveries';

export default {
	async fetch(request, env) {
		const { pathname } = new URL(request.url);
		if (pathname === '/api/realtime') return handleRealtime(request, env);
		if (pathname === '/api/assets') return handleAssetUpload(request, env);
		if (pathname === '/api/fonts') return handleFontUpload(request, env);
		if (pathname.startsWith('/api/webhooks/webflow/')) return handleWebhook(request, env);
		if (pathname.startsWith('/_r/')) return handleReviewProxy(request, env);
		if (pathname.startsWith('/api/form-uploads/')) return handleFormUploads(request, env);
		if (pathname.startsWith('/api/review-embed/')) return handleReviewEmbed(request);
		return new Response('Not found', { status: 404 });
	},
	/** Cron trigger: re-syncs every site's CMS, catching changes made directly in Webflow. */
	async scheduled(controller: ScheduledController, env) {
		const db = drizzle(env.DB, { schema });
		const sites = await db.select({ id: schema.sites.id }).from(schema.sites);
		for (const site of sites) {
			try {
				await startSync(db, site.id, 'cron');
			} catch (error) {
				console.error(
					JSON.stringify({ event: 'cron_sync_failed', siteId: site.id, error: String(error) })
				);
			}
		}
		let digests: unknown = null;
		try {
			digests = await sendDigests(db);
			await pruneNotifications(db);
		} catch (error) {
			console.error(JSON.stringify({ event: 'cron_notifications_failed', error: String(error) }));
		}
		try {
			await pruneDeliveries(db);
		} catch (error) {
			console.error(
				JSON.stringify({ event: 'cron_deliveries_prune_failed', error: String(error) })
			);
		}
		try {
			await pruneReportCache(db);
		} catch (error) {
			console.error(JSON.stringify({ event: 'cron_reports_prune_failed', error: String(error) }));
		}
		let uploads: unknown = null;
		try {
			uploads = await cleanUpFormUploads(db, env.FILES);
		} catch (error) {
			console.error(JSON.stringify({ event: 'cron_uploads_cleanup_failed', error: String(error) }));
		}
		console.log(
			JSON.stringify({
				event: 'cron',
				cron: controller.cron,
				sites: sites.length,
				uploads,
				digests
			})
		);
	}
} satisfies ExportedHandler<Env>;
