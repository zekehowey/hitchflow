// Site settings that Webflow's API can change: custom fonts, Google tags and the site's Webflow
// webhooks, plus the site's details and domains to read. Font files upload through /api/fonts.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import type { Policy } from '#lib/permissions/policy.js';
import { schema } from '#lib/server/db/index.js';
import { requireSite } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { publish } from '#lib/server/realtime.js';
import { topics } from '#lib/realtime/protocol.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { WebflowApiError } from '#lib/server/webflow/client.js';
import { webflowSaid } from '#lib/server/cms/guard.js';
import { hookUrlProblem, maskUrl } from '#lib/server/outbound.js';
import {
	FONT_DISPLAYS,
	FONT_WEIGHTS,
	type CustomFont,
	type FontDisplay
} from '#lib/server/webflow/fonts.js';
import type { WebflowSite } from '#lib/server/webflow/types.js';
import { renameSite as renameInWebflow, siteEnterprise } from '#lib/server/enterprise/webflow.js';

const db = () => getRequestEvent().locals.db;
const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const WebflowId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}$/));

/** Google tag IDs: GA4 (G-), Google tag (GT-), Ads (AW-) and Floodlight (DC-). */
const TagId = v.pipe(
	v.string(),
	v.trim(),
	v.toUpperCase(),
	v.regex(/^(G|GT|AW|DC)-[A-Z0-9]{4,20}$/, 'Use a Google tag ID like G-ABC123XYZ or AW-123456789.')
);
const MAX_TAGS = 25;

const WEBHOOK_TRIGGERS = [
	'form_submission',
	'site_publish',
	'page_created',
	'page_metadata_updated',
	'page_deleted',
	'collection_item_created',
	'collection_item_changed',
	'collection_item_deleted',
	'collection_item_published',
	'collection_item_unpublished',
	'comment_created',
	'ecomm_new_order',
	'ecomm_order_changed',
	'ecomm_inventory_changed'
] as const;

/**
 * The events a person may send to a webhook: those whose data their role sees (form submissions
 * need Forms, CMS events the CMS, orders the orders, stock the products), since a webhook hands
 * every such event's data to the address it names.
 */
function triggersFor(policy: Policy) {
	return WEBHOOK_TRIGGERS.filter((t) => {
		if (t === 'form_submission') return policy.modules.forms;
		if (t.startsWith('collection_item_')) return policy.modules.cms;
		if (t === 'ecomm_new_order' || t === 'ecomm_order_changed') {
			return policy.ecommerce.orders !== 'none';
		}
		if (t === 'ecomm_inventory_changed') return policy.ecommerce.products !== 'none';
		return true;
	});
}

/**
 * A Google tag adds Google's script, as configured in Google's console, to every page: as much
 * trust as adding scripts yourself, so it needs the custom code right too.
 */
const mayTag = (policy: Policy) => policy.customCode === 'edit';

async function requireSettings(siteId: string) {
	const access = await requireSite(siteId);
	if (!access.policy.settings) error(403, 'Your role on this site cannot change its settings.');
	return { ...access, client: await clientForSite(access.site) };
}

/** Why a read failed, in words for the screen; other failures are thrown. */
function readProblem(e: unknown, what: string): string {
	if (e instanceof WebflowApiError) {
		if (e.isAuthError) return "Webflow rejected this site's token. Reconnect the site.";
		if (e.isForbidden)
			return `This site's Webflow token can't read ${what}. Reconnect it with sites:read.`;
		if (e.status === 429) return 'Webflow is busy for this site. Try again in a moment.';
		return webflowSaid(e);
	}
	throw e;
}

function explain(e: unknown, what: string): never {
	if (e instanceof WebflowApiError) {
		if (e.isAuthError) error(400, "Webflow rejected this site's token. Reconnect the site.");
		if (e.isForbidden) {
			error(403, `This site's Webflow token can't change ${what}. Reconnect it with sites:write.`);
		}
		if (e.status === 429) error(429, 'Webflow is busy for this site. Try again in a moment.');
		error(e.status >= 500 ? 502 : 400, webflowSaid(e));
	}
	throw e;
}

const changed = (siteId: string, by: string) =>
	publish(`site:${siteId}`, [topics.settings(siteId)], by);
const sitePath = (webflowSiteId: string) => `/sites/${encodeURIComponent(webflowSiteId)}`;

// ------------------------------------------------------------------ general

export const siteDetails = query(Id, async (siteId) => {
	const { site, client } = await requireSettings(siteId);
	try {
		const wf = await client.request<WebflowSite>('GET', sitePath(site.webflowSiteId));
		// Enterprise sites can be renamed through the API, and say which plan they're on.
		const enterprise = await siteEnterprise(db(), site, async () => client).catch(
			() => site.enterpriseCache
		);
		return {
			problem: null,
			name: wf.displayName,
			canRename: !!enterprise?.enterprise,
			plan: enterprise?.plan ?? null,
			shortName: wf.shortName ?? site.shortName,
			webflowSiteId: site.webflowSiteId,
			region: site.region,
			timeZone: wf.timeZone ?? null,
			createdOn: wf.createdOn ?? null,
			lastPublished: wf.lastPublished ?? null,
			lastUpdated: wf.lastUpdated ?? null,
			stagingUrl: wf.shortName ? `https://${wf.shortName}.webflow.io` : null,
			domains: (wf.customDomains ?? []).map((d) => ({
				id: d.id,
				url: d.url,
				lastPublished: d.lastPublished ?? null
			})),
			locales: wf.locales
				? [wf.locales.primary, ...(wf.locales.secondary ?? [])].map((l, i) => ({
						name: l.displayName ?? l.tag ?? l.cmsLocaleId ?? 'Locale',
						tag: l.tag ?? null,
						primary: i === 0
					}))
				: []
		};
	} catch (e) {
		return { problem: readProblem(e, 'the site') };
	}
});

/** Renames the site in Webflow (Enterprise sites only) and here. */
export const renameSite = command(
	v.object({
		siteId: Id,
		name: v.pipe(v.string(), v.trim(), v.minLength(1, 'Give the site a name.'), v.maxLength(255))
	}),
	async ({ siteId, name }) => {
		const { site, client, user } = await requireSettings(siteId);
		const enterprise = await siteEnterprise(db(), site, async () => client).catch(
			() => site.enterpriseCache
		);
		if (!enterprise?.enterprise) {
			error(400, 'Only sites on a Webflow Enterprise plan can be renamed from here.');
		}
		try {
			const res = await renameInWebflow(client, site.webflowSiteId, name);
			name = res?.displayName ?? name;
		} catch (e) {
			explain(e, 'the site’s name');
		}
		await db()
			.update(schema.sites)
			.set({ name, updatedAt: new Date() })
			.where(eq(schema.sites.id, siteId));
		await audit(db(), {
			actorUserId: user.id,
			action: 'site.rename',
			siteId,
			data: { before: site.name, after: name }
		});
		await changed(siteId, user.id);
		await publish('deployment', [topics.sites], user.id);
		void siteDetails(siteId).refresh();
		return { name };
	}
);

// ------------------------------------------------------------------ fonts

export const customFonts = query(Id, async (siteId) => {
	const { site, client } = await requireSettings(siteId);
	try {
		const fonts: CustomFont[] = [];
		for (let offset = 0; offset < 1000; offset += 100) {
			const page = await client.request<{
				customFonts: CustomFont[];
				pagination?: { total: number };
			}>('GET', `${sitePath(site.webflowSiteId)}/custom_fonts`, { query: { offset, limit: 100 } });
			fonts.push(...(page.customFonts ?? []));
			if (!page.pagination || fonts.length >= page.pagination.total || !page.customFonts?.length) {
				break;
			}
		}
		fonts.sort(
			(a, b) =>
				a.fontFamily.localeCompare(b.fontFamily) ||
				a.weight - b.weight ||
				Number(a.italic) - Number(b.italic)
		);
		return { problem: null, fonts };
	} catch (e) {
		return { problem: readProblem(e, 'fonts'), fonts: [] as CustomFont[] };
	}
});

export const updateFont = command(
	v.object({
		siteId: Id,
		fontId: WebflowId,
		fontFamily: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100))),
		weight: v.optional(v.picklist(FONT_WEIGHTS)),
		italic: v.optional(v.boolean()),
		fontDisplay: v.optional(v.picklist(FONT_DISPLAYS))
	}),
	async ({ siteId, fontId, ...changes }) => {
		const { user, site, client } = await requireSettings(siteId);
		const body: Partial<{
			fontFamily: string;
			weight: number;
			italic: boolean;
			fontDisplay: FontDisplay;
		}> = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
		if (!Object.keys(body).length) return;
		try {
			await client.request(
				'PATCH',
				`${sitePath(site.webflowSiteId)}/custom_fonts/${encodeURIComponent(fontId)}`,
				{ body }
			);
		} catch (e) {
			explain(e, 'fonts');
		}
		await audit(db(), {
			actorUserId: user.id,
			action: 'site.font.update',
			siteId,
			target: fontId,
			data: body
		});
		await changed(siteId, user.id);
		void customFonts(siteId).refresh();
	}
);

export const deleteFont = command(
	v.object({
		siteId: Id,
		fontId: WebflowId,
		name: v.optional(v.pipe(v.string(), v.maxLength(200)))
	}),
	async ({ siteId, fontId, name }) => {
		const { user, site, client } = await requireSettings(siteId);
		try {
			await client.request(
				'DELETE',
				`${sitePath(site.webflowSiteId)}/custom_fonts/${encodeURIComponent(fontId)}`
			);
		} catch (e) {
			explain(e, 'fonts');
		}
		await audit(db(), {
			actorUserId: user.id,
			action: 'site.font.delete',
			siteId,
			target: fontId,
			data: { name }
		});
		await changed(siteId, user.id);
		void customFonts(siteId).refresh();
	}
);

// ------------------------------------------------------------------ Google tags

interface GoogleTag {
	order?: number;
	displayName: string;
	tagId: string;
}

export const googleTags = query(Id, async (siteId) => {
	const { site, client, policy } = await requireSettings(siteId);
	try {
		const { googleTagIds } = await client.request<{ googleTagIds: GoogleTag[] }>(
			'GET',
			`${sitePath(site.webflowSiteId)}/integrations/google_tags`
		);
		return {
			problem: null,
			tags: [...(googleTagIds ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
			max: MAX_TAGS,
			canEdit: mayTag(policy)
		};
	} catch (e) {
		return {
			problem: readProblem(e, 'Google tags'),
			tags: [] as GoogleTag[],
			max: MAX_TAGS,
			canEdit: mayTag(policy)
		};
	}
});

/** Adds a Google tag, or renames one that is already there. */
export const saveGoogleTag = command(
	v.object({
		siteId: Id,
		tagId: TagId,
		displayName: v.pipe(v.string(), v.trim(), v.minLength(1, 'Give it a name.'), v.maxLength(100))
	}),
	async ({ siteId, tagId, displayName }) => {
		const { user, site, client, policy } = await requireSettings(siteId);
		if (!mayTag(policy)) error(403, 'Adding Google tags needs the custom code right.');
		try {
			const { googleTagIds } = await client.request<{ googleTagIds: GoogleTag[] }>(
				'GET',
				`${sitePath(site.webflowSiteId)}/integrations/google_tags`
			);
			const exists = (googleTagIds ?? []).some((t) => t.tagId.toUpperCase() === tagId);
			if (!exists && (googleTagIds ?? []).length >= MAX_TAGS) {
				error(400, `A site can have ${MAX_TAGS} Google tags. Remove one first.`);
			}
			await client.request('PATCH', `${sitePath(site.webflowSiteId)}/integrations/google_tags`, {
				body: { googleTagIds: [{ tagId, displayName }] }
			});
			await audit(db(), {
				actorUserId: user.id,
				action: exists ? 'site.google_tag.update' : 'site.google_tag.add',
				siteId,
				target: tagId,
				data: { displayName }
			});
		} catch (e) {
			explain(e, 'Google tags');
		}
		await changed(siteId, user.id);
		void googleTags(siteId).refresh();
	}
);

export const deleteGoogleTag = command(
	v.object({ siteId: Id, tagId: TagId }),
	async ({ siteId, tagId }) => {
		const { user, site, client } = await requireSettings(siteId);
		try {
			await client.request(
				'DELETE',
				`${sitePath(site.webflowSiteId)}/integrations/google_tags/${encodeURIComponent(tagId)}`
			);
		} catch (e) {
			explain(e, 'Google tags');
		}
		await audit(db(), {
			actorUserId: user.id,
			action: 'site.google_tag.delete',
			siteId,
			target: tagId
		});
		await changed(siteId, user.id);
		void googleTags(siteId).refresh();
	}
);

// ------------------------------------------------------------------ Webflow webhooks

interface WebflowWebhook {
	id: string;
	triggerType: string;
	url: string;
	createdOn?: string;
	lastTriggered?: string | null;
}

export const webflowWebhooks = query(Id, async (siteId) => {
	const { site, client, policy } = await requireSettings(siteId);
	// The ones Hitchflow registered for live updates.
	const ours = new Set(
		(
			await db()
				.select({ id: schema.webhooks.id })
				.from(schema.webhooks)
				.where(eq(schema.webhooks.siteId, siteId))
		).map((h) => h.id)
	);
	try {
		const { webhooks } = await client.request<{ webhooks: WebflowWebhook[] }>(
			'GET',
			`${sitePath(site.webflowSiteId)}/webhooks`
		);
		return {
			problem: null,
			triggers: triggersFor(policy),
			hooks: (webhooks ?? [])
				.map((h) => ({
					id: h.id,
					triggerType: h.triggerType,
					url: maskUrl(h.url),
					createdOn: h.createdOn ?? null,
					lastTriggered: h.lastTriggered ?? null,
					ours: ours.has(h.id)
				}))
				.sort((a, b) => a.triggerType.localeCompare(b.triggerType))
		};
	} catch (e) {
		return {
			problem: readProblem(e, 'webhooks'),
			triggers: triggersFor(policy),
			hooks: []
		};
	}
});

export const addWebflowWebhook = command(
	v.object({
		siteId: Id,
		triggerType: v.picklist(WEBHOOK_TRIGGERS),
		url: v.pipe(v.string(), v.trim(), v.maxLength(2000))
	}),
	async ({ siteId, triggerType, url }) => {
		const { user, site, client, policy } = await requireSettings(siteId);
		if (!triggersFor(policy).includes(triggerType)) {
			error(403, 'Your role can’t see the data this event sends.');
		}
		const problem = hookUrlProblem(url);
		if (problem) error(400, problem);
		let id: string;
		try {
			({ id } = await client.request<{ id: string }>(
				'POST',
				`${sitePath(site.webflowSiteId)}/webhooks`,
				{ body: { triggerType, url } }
			));
		} catch (e) {
			if (e instanceof WebflowApiError && (e.isForbidden || e.status === 400)) {
				error(
					e.isForbidden ? 403 : 400,
					e.isForbidden
						? "Webflow only lets app tokens create webhooks, not this site's token. Add it in Webflow's site settings instead."
						: webflowSaid(e)
				);
			}
			explain(e, 'webhooks');
		}
		await audit(db(), {
			actorUserId: user.id,
			action: 'site.webhook.add',
			siteId,
			target: id,
			data: { triggerType, host: new URL(url).host }
		});
		await changed(siteId, user.id);
		void webflowWebhooks(siteId).refresh();
	}
);

export const deleteWebflowWebhook = command(
	v.object({ siteId: Id, webhookId: WebflowId }),
	async ({ siteId, webhookId }) => {
		const { user, site, client } = await requireSettings(siteId);
		// Only this site's webhooks: Webflow's delete takes any webhook id the token can reach.
		const { webhooks } = await client
			.request<{ webhooks: WebflowWebhook[] }>('GET', `${sitePath(site.webflowSiteId)}/webhooks`)
			.catch((e) => explain(e, 'webhooks'));
		const hook = (webhooks ?? []).find((h) => h.id === webhookId);
		if (!hook) error(404, 'Webhook not found on this site.');
		try {
			await client.request('DELETE', `/webhooks/${encodeURIComponent(webhookId)}`);
		} catch (e) {
			if (!(e instanceof WebflowApiError && e.status === 404)) explain(e, 'webhooks');
		}
		// One of ours: live updates no longer get that event.
		await db()
			.delete(schema.webhooks)
			.where(and(eq(schema.webhooks.id, webhookId), eq(schema.webhooks.siteId, siteId)));
		await audit(db(), {
			actorUserId: user.id,
			action: 'site.webhook.delete',
			siteId,
			target: webhookId,
			data: { triggerType: hook.triggerType }
		});
		await changed(siteId, user.id);
		void webflowWebhooks(siteId).refresh();
	}
);
