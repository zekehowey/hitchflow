import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import * as schema from '../lib/server/db/schema';
import { parseDelivery, verifyDelivery } from '../lib/server/webflow/webhooks';
import { parseFormDelivery, recordDelivery } from '../lib/server/forms/mirror';
import { publish } from '../lib/server/realtime';
import { topics } from '../lib/realtime/protocol';
import { notify } from '../lib/server/notifications';
import { siteUsers } from '../lib/server/site-users';
import { orderMoney } from '../lib/ecommerce';
import { readCappedText } from '../lib/server/body';

/** An Ecommerce webhook body, or null for anything else. Only a hint: screens re-read Webflow. */
function parseShopDelivery(body: string) {
	let parsed: { triggerType?: unknown; payload?: Record<string, unknown> };
	try {
		parsed = JSON.parse(body) as typeof parsed;
	} catch {
		return null;
	}
	const kind = parsed.triggerType;
	if (
		kind !== 'ecomm_new_order' &&
		kind !== 'ecomm_order_changed' &&
		kind !== 'ecomm_inventory_changed'
	) {
		return null;
	}
	const p = parsed.payload ?? {};
	const orderId =
		typeof p.orderId === 'string' && /^[A-Za-z0-9-]{1,40}$/.test(p.orderId) ? p.orderId : null;
	const info = p.customerInfo as { fullName?: unknown } | undefined;
	const customer = typeof info?.fullName === 'string' ? info.fullName.slice(0, 120) : null;
	const paid = p.customerPaid as Parameters<typeof orderMoney>[0];
	const total = paid && typeof paid === 'object' ? orderMoney(paid).slice(0, 40) : null;
	return { kind, orderId, customer, total: total === '—' ? null : total };
}

/**
 * POST /api/webhooks/webflow/<siteId>/<token>: a delivery from Webflow. Checked, then handed
 * to the site's SiteSync Durable Object, which coalesces bursts into one targeted refresh.
 */
export async function handleWebhook(request: Request, env: Env): Promise<Response> {
	if (request.method !== 'POST') return new Response('Use POST', { status: 405 });
	const [, , , , siteId, token] = new URL(request.url).pathname.split('/');
	if (!siteId || !token) return new Response('Not found', { status: 404 });
	const body = await readCappedText(request, 512 * 1024);
	if (body === null) return new Response('Too large', { status: 413 });
	const db = drizzle(env.DB, { schema });
	const verified = await verifyDelivery(db, siteId, token, body, request.headers);
	if (!verified) return new Response('Not accepted', { status: 401 });
	const { site, trusted } = verified;

	// A form submission goes straight into the forms copy. An unsigned one, when deliveries are
	// signed, only has open pages read the forms again from Webflow.
	const form = parseFormDelivery(body);
	if (form && !trusted) await publish(`site:${siteId}`, [topics.forms(siteId)]);
	if (form && trusted) {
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

	// Shop events: open order and product screens refresh; new orders notify whoever sees them.
	const shop = parseShopDelivery(body);
	if (shop) {
		await publish(`site:${siteId}`, [topics.shop(siteId)]);
		if (trusted && shop.kind === 'ecomm_new_order' && shop.orderId) {
			const people = await siteUsers(db, siteId, (policy) => policy.ecommerce.orders !== 'none');
			await notify(db, {
				userIds: people.map((p) => p.id),
				kind: 'new_order',
				siteId,
				title: `New order #${shop.orderId} on ${site.name}`,
				body: [shop.customer, shop.total].filter(Boolean).join(' · ') || null,
				href: `/s/${siteId}/orders/${shop.orderId}`,
				origin: new URL(request.url).origin
			});
		}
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
