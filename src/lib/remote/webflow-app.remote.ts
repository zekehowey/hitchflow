// The optional Webflow app, for owners and admins: its credentials (one per region) and the
// authorizations people granted it in Webflow. Approving it happens at /oauth/webflow/start.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import * as v from 'valibot';
import { requireAdmin } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { schema } from '#lib/server/db/index.js';
import { publish } from '#lib/server/realtime.js';
import { disconnectGrant, removeApp, saveAppCredentials } from '#lib/server/webflow-app.js';
import { APP_SCOPES, CALLBACK_PATH } from '#lib/server/webflow/oauth.js';
import { topics } from '#lib/realtime/protocol.js';
import { getMySites } from './app.remote.js';

const db = () => getRequestEvent().locals.db;
const Region = v.picklist(['us', 'eu']);
const Credential = (what: string) =>
	v.pipe(
		v.string(),
		v.trim(),
		v.minLength(8, `Paste the full ${what}.`),
		v.maxLength(300),
		v.regex(/^\S+$/, `The ${what} has no spaces in it.`)
	);

export const webflowAppSettings = query(async () => {
	requireAdmin();
	const apps = await db().select().from(schema.webflowApps);
	const grants = await db().select().from(schema.webflowAppGrants);
	const sites = await db()
		.select({
			id: schema.sites.id,
			name: schema.sites.name,
			region: schema.sites.region,
			appGrantId: schema.sites.appGrantId
		})
		.from(schema.sites);
	const app = (region: 'us' | 'eu') => {
		const row = apps.find((a) => a.region === region);
		return row ? { clientId: row.clientId, updatedAt: row.updatedAt.toISOString() } : null;
	};
	return {
		/** Added to the deployment's address on the page. */
		callbackPath: CALLBACK_PATH,
		scopes: [...APP_SCOPES],
		apps: { us: app('us'), eu: app('eu') },
		grants: grants
			.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
			.map((g) => {
				const reached = sites.filter((s) => s.appGrantId === g.id);
				return {
					id: g.id,
					region: g.region,
					appName: g.appName,
					authorizedBy: g.authorizedBy,
					sites: reached.map(({ id, name }) => ({ id, name })),
					/** Sites it reaches in Webflow that aren't connected here. */
					elsewhere: Math.max(0, g.webflowSiteIds.length - reached.length),
					missingScopes: ['custom_code:read', 'custom_code:write'].filter(
						(s) => !g.scopes.includes(s)
					),
					createdAt: g.createdAt.toISOString()
				};
			}),
		/** Connected sites no authorization reaches. */
		unreached: sites
			.filter((s) => !s.appGrantId)
			.map(({ id, name, region }) => ({ id, name, region }))
	};
});

async function announce(userId: string, siteIds: string[]) {
	await publish('deployment', [topics.sites], userId);
	for (const id of siteIds) await publish(`site:${id}`, [topics.customCode(id)], userId);
	void webflowAppSettings().refresh();
	void getMySites().refresh();
}

export const saveWebflowApp = command(
	v.object({
		region: Region,
		clientId: Credential('client ID'),
		// Empty keeps the saved secret.
		clientSecret: v.optional(v.union([v.literal(''), Credential('client secret')]))
	}),
	async ({ region, clientId, clientSecret }) => {
		const user = requireAdmin();
		let changed: { changedApp: boolean };
		try {
			changed = await saveAppCredentials(db(), user.id, {
				region,
				clientId,
				clientSecret: clientSecret || null
			});
		} catch (e) {
			error(400, e instanceof Error ? e.message : 'Could not save the app.');
		}
		// Authorizations belong to the app that was approved: a different app starts over.
		let dropped: string[] = [];
		if (changed.changedApp) {
			const grants = await db()
				.select({ id: schema.webflowAppGrants.id, clientId: schema.webflowAppGrants.clientId })
				.from(schema.webflowAppGrants);
			for (const g of grants.filter((g) => g.clientId !== clientId)) {
				const gone = await disconnectGrant(db(), g.id);
				if (gone) dropped = [...dropped, ...gone.webflowSiteIds];
			}
		}
		await audit(db(), {
			actorUserId: user.id,
			action: 'webflow_app.configure',
			data: { region, clientId, newSecret: !!clientSecret, newApp: changed.changedApp }
		});
		await announce(user.id, []);
		return { disconnected: dropped.length };
	}
);

export const removeWebflowApp = command(Region, async (region) => {
	const user = requireAdmin();
	const linked = await db()
		.select({ id: schema.sites.id, appGrantId: schema.sites.appGrantId })
		.from(schema.sites);
	const { grants } = await removeApp(db(), region);
	await audit(db(), {
		actorUserId: user.id,
		action: 'webflow_app.remove',
		data: { region, authorizations: grants }
	});
	await announce(
		user.id,
		linked.filter((s) => s.appGrantId).map((s) => s.id)
	);
	return { authorizations: grants };
});

export const disconnectWebflowGrant = command(
	v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/)),
	async (grantId) => {
		const user = requireAdmin();
		const linked = await db()
			.select({ id: schema.sites.id, appGrantId: schema.sites.appGrantId })
			.from(schema.sites);
		const grant = await disconnectGrant(db(), grantId);
		if (!grant) error(404, 'That authorization is already gone.');
		await audit(db(), {
			actorUserId: user.id,
			action: 'webflow_app.disconnect',
			target: grantId,
			data: { app: grant.appName, by: grant.authorizedBy?.email ?? null }
		});
		await announce(
			user.id,
			linked.filter((s) => s.appGrantId === grantId).map((s) => s.id)
		);
		return { ok: true };
	}
);
