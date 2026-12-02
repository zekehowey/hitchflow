import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { eq, inArray } from 'drizzle-orm';
import { startSync } from '#lib/server/cms/start.js';
import * as v from 'valibot';
import { schema } from '#lib/server/db/index.js';
import { requireAdmin } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { publish } from '#lib/server/realtime.js';
import { connectSites as connect, inspectToken, SCOPE_GROUPS } from '#lib/server/sites.js';
import { WebflowApiError } from '#lib/server/webflow/client.js';
import { linkAppGrants } from '#lib/server/webflow-app.js';
import {
	disableLiveUpdates,
	enableLiveUpdates,
	LIVE_TRIGGERS,
	type LiveUpdatesResult
} from '#lib/server/webflow/webhooks.js';
import { topics } from '#lib/realtime/protocol.js';
import { getMySites } from './app.remote.js';

export const listConnectedSites = query(async () => {
	requireAdmin();
	const sites = await getRequestEvent()
		.locals.db.select({
			id: schema.sites.id,
			name: schema.sites.name,
			webflowSiteId: schema.sites.webflowSiteId,
			region: schema.sites.region,
			scopes: schema.sites.scopes,
			createdAt: schema.sites.createdAt
		})
		.from(schema.sites)
		.orderBy(schema.sites.name);
	return { sites, scopeGroups: SCOPE_GROUPS };
});

const TokenInput = v.object({
	token: v.pipe(v.string(), v.trim(), v.minLength(20, 'Paste the full API token.')),
	region: v.picklist(['us', 'eu'])
});

function explain(e: unknown): never {
	if (e instanceof WebflowApiError) {
		if (e.isAuthError) {
			error(
				400,
				'Webflow rejected that token. Check you copied all of it and that it has not been revoked.'
			);
		}
		if (e.isForbidden) error(400, 'The token is missing the sites:read scope.');
		error(400, `Webflow said: ${e.message}`);
	}
	error(502, 'Could not reach Webflow. Try again in a moment.');
}

export const checkToken = command(TokenInput, async ({ token, region }) => {
	requireAdmin();
	try {
		return await inspectToken(token, region);
	} catch (e) {
		explain(e);
	}
});

export const connectSites = command(
	v.object({
		...TokenInput.entries,
		siteIds: v.pipe(v.array(v.string()), v.minLength(1, 'Choose at least one site.'))
	}),
	async ({ token, region, siteIds }) => {
		const user = requireAdmin();
		const { db } = getRequestEvent().locals;
		let webflowIds: string[];
		try {
			// Re-inspect rather than trusting the browser's copy of the result.
			webflowIds = await connect(db, user, {
				token,
				region,
				inspection: await inspectToken(token, region),
				siteIds
			});
		} catch (e) {
			explain(e);
		}
		// Copy each site's CMS straight away.
		const connected = await db
			.select({ id: schema.sites.id })
			.from(schema.sites)
			.where(inArray(schema.sites.webflowSiteId, webflowIds));
		for (const site of connected) await startSync(db, site.id, 'connect');
		// A Webflow app authorization that already reaches a new site serves it straight away.
		await linkAppGrants(db);
		await publish('deployment', [topics.sites], user.id);
		void listConnectedSites().refresh();
		void getMySites().refresh();
		return { connected: webflowIds.length };
	}
);

export const disconnectSite = command(v.string(), async (id) => {
	const user = requireAdmin();
	const { db } = getRequestEvent().locals;
	const site = await db.select().from(schema.sites).where(eq(schema.sites.id, id)).get();
	if (!site) error(404, 'Site not found.');
	await db.delete(schema.sites).where(eq(schema.sites.id, id));
	await audit(db, {
		actorUserId: user.id,
		action: 'site.disconnect',
		target: site.webflowSiteId,
		data: { name: site.name }
	});
	await publish('deployment', [topics.sites], user.id);
	void listConnectedSites().refresh();
	void getMySites().refresh();
	return { disconnected: site.name };
});

// ------------------------------------------------------------ live updates (Webflow webhooks)

export const getLiveUpdates = query(v.string(), async (siteId) => {
	requireAdmin();
	const { db } = getRequestEvent().locals;
	const site = await db.select().from(schema.sites).where(eq(schema.sites.id, siteId)).get();
	if (!site) error(404, 'Site not found.');
	const hooks = await db
		.select({ triggerType: schema.webhooks.triggerType })
		.from(schema.webhooks)
		.where(eq(schema.webhooks.siteId, siteId));
	return {
		on: !!site.hookTokenHash,
		registered: hooks.length,
		lastDeliveryAt: site.hookLastAt?.toISOString() ?? null,
		triggers: LIVE_TRIGGERS
	};
});

export const setLiveUpdates = command(
	v.object({ siteId: v.string(), on: v.boolean() }),
	async ({ siteId, on }) => {
		const user = requireAdmin();
		const { db } = getRequestEvent().locals;
		const site = await db.select().from(schema.sites).where(eq(schema.sites.id, siteId)).get();
		if (!site) error(404, 'Site not found.');
		let result: LiveUpdatesResult | null = null;
		try {
			if (on) result = await enableLiveUpdates(db, site, getRequestEvent().url.origin);
			else await disableLiveUpdates(db, site);
		} catch (e) {
			explain(e);
		}
		await audit(db, {
			actorUserId: user.id,
			action: on ? 'site.live.on' : 'site.live.off',
			target: site.webflowSiteId,
			data: { name: site.name, mode: result?.mode }
		});
		void getLiveUpdates(siteId).refresh();
		return result;
	}
);
