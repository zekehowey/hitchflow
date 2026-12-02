// Live updates from Webflow. Each site gets a webhook URL with a secret in its path; Hitchflow
// registers Webflow webhooks pointing at it, or, when Webflow won't let the site token do that,
// shows the URL for adding the webhooks by hand in Webflow's site settings. Deliveries are only
// hints: the receiver re-reads the items from Webflow's API, so a forged delivery can't change data.
// Worker-safe.
import { and, eq } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from '../db/schema';
import { decryptString, encryptString, randomToken, safeEqual, sha256 } from '../crypto';
import { webflowTokenKey } from '../secrets';
import { clientForSite } from './access';
import { WebflowApiError } from './client';

type Db = DrizzleD1Database<typeof schema>;

export const LIVE_TRIGGERS = [
	'collection_item_created',
	'collection_item_changed',
	'collection_item_deleted',
	'collection_item_published',
	'collection_item_unpublished',
	// Last: if the token can't read forms or the site has no shop, the item webhooks above
	// still work.
	'form_submission',
	'ecomm_new_order',
	'ecomm_order_changed',
	'ecomm_inventory_changed'
] as const;

export const hookUrl = (origin: string, siteId: string, token: string) =>
	`${origin}/api/webhooks/webflow/${siteId}/${token}`;

export type LiveUpdatesResult =
	| { mode: 'api'; registered: number; url: string }
	| { mode: 'manual'; url: string; reason: string };

/**
 * Turns live updates on: a fresh URL secret, then one Webflow webhook per trigger. Returns the
 * URL either way, so it can be added by hand if Webflow refused the registration.
 */
export async function enableLiveUpdates(
	db: Db,
	site: schema.Site,
	origin: string
): Promise<LiveUpdatesResult> {
	await disableLiveUpdates(db, site);
	const token = randomToken(24);
	await db
		.update(schema.sites)
		.set({ hookTokenHash: await sha256(token) })
		.where(eq(schema.sites.id, site.id));
	const url = hookUrl(origin, site.id, token);
	const client = await clientForSite(site);
	const key = await webflowTokenKey();
	let registered = 0;
	for (const triggerType of LIVE_TRIGGERS) {
		try {
			const hook = await client.request<{ id: string; secretKey?: string }>(
				'POST',
				`/sites/${encodeURIComponent(site.webflowSiteId)}/webhooks`,
				{ body: { triggerType, url } }
			);
			await db.insert(schema.webhooks).values({
				id: hook.id,
				siteId: site.id,
				triggerType,
				secretCiphertext: hook.secretKey ? await encryptString(key, hook.secretKey) : null
			});
			registered++;
		} catch (e) {
			if (registered === 0) {
				const reason =
					e instanceof WebflowApiError && (e.isForbidden || e.status === 400)
						? "Webflow didn't let this site's token create webhooks."
						: `Webflow said: ${e instanceof Error ? e.message : String(e)}`;
				return { mode: 'manual', url, reason };
			}
		}
	}
	return { mode: 'api', registered, url };
}

/** Removes the webhooks Hitchflow registered and invalidates the URL. */
export async function disableLiveUpdates(db: Db, site: schema.Site) {
	const hooks = await db.select().from(schema.webhooks).where(eq(schema.webhooks.siteId, site.id));
	if (hooks.length) {
		const client = await clientForSite(site);
		for (const hook of hooks) {
			try {
				await client.request('DELETE', `/webhooks/${encodeURIComponent(hook.id)}`);
			} catch (e) {
				if (!(e instanceof WebflowApiError && e.status === 404)) throw e;
			}
			await db.delete(schema.webhooks).where(eq(schema.webhooks.id, hook.id));
		}
	}
	await db.update(schema.sites).set({ hookTokenHash: null }).where(eq(schema.sites.id, site.id));
}

const hex = (buffer: ArrayBuffer) =>
	[...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function signWebhook(secret: string, timestamp: string, body: string) {
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	return hex(
		await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}:${body}`))
	);
}

/**
 * Checks a delivery. The URL secret must match. A signed delivery must be under five minutes old
 * and, when the site's webhooks have signing secrets, match one of them. An unsigned delivery
 * (from a webhook added by hand) is accepted on the URL secret alone, but once any webhook has a
 * secret it is only `trusted` as a hint to re-read Webflow, never for the data it carries.
 */
export async function verifyDelivery(
	db: Db,
	siteId: string,
	token: string,
	body: string,
	headers: Headers,
	now = Date.now()
): Promise<{ site: schema.Site; trusted: boolean } | null> {
	const site = await db.select().from(schema.sites).where(eq(schema.sites.id, siteId)).get();
	if (!site?.hookTokenHash || !(await safeEqual(await sha256(token), site.hookTokenHash)))
		return null;
	const hooks = await db
		.select({ secret: schema.webhooks.secretCiphertext })
		.from(schema.webhooks)
		.where(and(eq(schema.webhooks.siteId, siteId)));
	const secrets = hooks.map((h) => h.secret).filter((s): s is string => !!s);
	const signature = headers.get('x-webflow-signature');
	const timestamp = headers.get('x-webflow-timestamp');
	if (!signature) return { site, trusted: secrets.length === 0 };
	const at = Number(timestamp);
	if (!timestamp || !Number.isFinite(at) || Math.abs(now - at) > 5 * 60 * 1000) return null;
	if (!secrets.length) return { site, trusted: true };
	const key = await webflowTokenKey();
	for (const encrypted of secrets) {
		const expected = await signWebhook(await decryptString(key, encrypted), timestamp, body);
		if (await safeEqual(expected, signature)) return { site, trusted: true };
	}
	return null;
}

export interface ItemChange {
	collectionId: string | null;
	itemId: string;
	kind: 'changed' | 'deleted';
	/** The locale that changed, when Webflow says (localized sites). */
	cmsLocaleId?: string | null;
}

/** Reads what changed from a Webflow webhook body (v2 shape: { triggerType, payload }). */
export function parseDelivery(body: string): ItemChange | null {
	let data: { triggerType?: string; payload?: Record<string, unknown> };
	try {
		data = JSON.parse(body) as typeof data;
	} catch {
		return null;
	}
	const payload = data.payload ?? {};
	const itemId =
		typeof payload.id === 'string'
			? payload.id
			: typeof payload.itemId === 'string'
				? payload.itemId
				: null;
	if (!itemId || !data.triggerType?.startsWith('collection_item_')) return null;
	const collectionId =
		typeof payload.collectionId === 'string'
			? payload.collectionId
			: typeof payload._cid === 'string'
				? payload._cid
				: null;
	return {
		collectionId,
		itemId,
		kind: data.triggerType === 'collection_item_deleted' ? 'deleted' : 'changed',
		...(typeof payload.cmsLocaleId === 'string' && payload.cmsLocaleId
			? { cmsLocaleId: payload.cmsLocaleId }
			: {})
	};
}
