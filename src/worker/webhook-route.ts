import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import * as schema from '../lib/server/db/schema';
import { parseDelivery, verifyDelivery } from '../lib/server/webflow/webhooks';
import { parseFormDelivery, recordDelivery } from '../lib/server/forms/mirror';
import { publish } from '../lib/server/realtime';
import { topics } from '../lib/realtime/protocol';
import { notify } from '../lib/server/notifications';
import { siteUsers } from '../lib/server/site-users';

/**
 * POST /api/webhooks/webflow/<siteId>/<token>: a delivery from Webflow. Checked, then handed
 * to the site's SiteSync Durable Object, which coalesces bursts into one targeted refresh.
 */
export async function handleWebhook(request: Request, env: Env): Promise<Response> {
	if (request.method !== 'POST') return new Response('Use POST', { status: 405 });
	const [, , , , siteId, token] = new URL(request.url).pathname.split('/');
	if (!siteId || !token) return new Response('Not found', { status: 404 });
	const body = await request.text();
	if (body.length > 512 * 1024) return new Response('Too large', { status: 413 });
	const db = drizzle(env.DB, { schema });
	const site = await verifyDelivery(db, siteId, token, body, request.headers);
	if (!site) return new Response('Not accepted', { status: 401 });

	// A form submission goes straight into the forms copy.
	const form = parseFormDelivery(body);
	if (form) {
		await recordDelivery(db, siteId, form);
		await publish(`site:${siteId}`, [topics.forms(siteId)]);
		const people = await siteUsers(db, siteId, (policy) => policy.modules.forms);
		const preview = Object.entries(form.data)
			.filter(([, v]) => typeof v === 'string' && v)
			.slice(0, 3)
			.map(([k, v]) => `${k}: ${String(v).slice(0, 80)}`)
			.join(' · ');
		await notify(db, {
			userIds: people.map((p) => p.id),
			kind: 'form_submission',
			siteId,
			title: `New “${form.name ?? 'form'}” submission on ${site.name}`,
			body: preview || null,
			href: `/s/${siteId}/forms/${form.formId}`,
			origin: new URL(request.url).origin
		});
	}

	const change = parseDelivery(body);
	if (change) {
		const sync = env.SITE_SYNC.get(env.SITE_SYNC.idFromName(siteId)) as unknown as {
			enqueue(siteId: string, change: unknown): Promise<void>;
		};
		await sync.enqueue(siteId, change);
	}
	// Remember deliveries are arriving (written at most once a minute).
	if (!site.hookLastAt || Date.now() - site.hookLastAt.getTime() > 60_000) {
		await db
			.update(schema.sites)
			.set({ hookLastAt: new Date() })
			.where(eq(schema.sites.id, siteId));
	}
	return new Response('ok');
}
