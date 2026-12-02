// Publishing the site (to chosen domains) and scheduling item publishes. Jobs run in the
// PublishWorkflow, which waits out Webflow's one-publish-a-minute limit and scheduled times.
import { command, query, getRequestEvent } from '$app/server';
import { env } from 'cloudflare:workers';
import { error } from '@sveltejs/kit';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { newId } from '#lib/server/crypto.js';
import { schema } from '#lib/server/db/index.js';
import { requireSite } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { publish } from '#lib/server/realtime.js';
import { itemScopeSql } from '#lib/server/permissions.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { WebflowApiError } from '#lib/server/webflow/client.js';
import { topics } from '#lib/realtime/protocol.js';
import { canCms, collectionRule } from '#lib/permissions/policy.js';

const db = () => getRequestEvent().locals.db;
const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const When = v.optional(v.nullable(v.pipe(v.string(), v.isoTimestamp())));
const j = schema.publishJobs;

interface Domain {
	id: string;
	url: string;
	lastPublished: string | null;
}

/** The site's custom domains, from a cache on the site row refreshed every ten minutes. */
async function domainsFor(site: schema.Site, fresh = false): Promise<Domain[]> {
	if (
		!fresh &&
		site.domainsCache &&
		site.domainsAt &&
		Date.now() - site.domainsAt.getTime() < 10 * 60_000
	) {
		return site.domainsCache;
	}
	try {
		const result = await (
			await clientForSite(site)
		).request<{ customDomains?: Domain[] }>(
			'GET',
			`/sites/${encodeURIComponent(site.webflowSiteId)}/custom_domains`
		);
		const domains = result.customDomains ?? [];
		await db()
			.update(schema.sites)
			.set({ domainsCache: domains, domainsAt: new Date() })
			.where(eq(schema.sites.id, site.id));
		return domains;
	} catch (e) {
		if (e instanceof WebflowApiError && (e.isForbidden || e.status === 404)) return [];
		// Busy or unreachable: an older list is better than none.
		if (site.domainsCache) return site.domainsCache;
		throw e;
	}
}

async function startJob(values: Omit<typeof j.$inferInsert, 'id' | 'status'>) {
	const id = newId();
	const scheduled = values.scheduledFor && values.scheduledFor.getTime() > Date.now() + 30_000;
	await db()
		.insert(j)
		.values({ ...values, id, status: scheduled ? 'scheduled' : 'queued' });
	await env.PUBLISH_WORKFLOW.create({ id: `publish-${id}`, params: { jobId: id } });
	await publish(
		`site:${values.siteId}`,
		[topics.publishing(values.siteId)],
		values.requestedBy ?? null
	);
	return id;
}

export const getPublishing = query(Id, async (siteId) => {
	const { site, policy, user } = await requireSite(siteId);
	const canSite = policy.publishSite;
	const domains = canSite ? await domainsFor(site) : [];
	const t = schema.wfItems;
	// What a site publish would put live: items queued for the next publish, per collection.
	const queued = await db()
		.select({
			collectionId: t.collectionId,
			collection: schema.wfCollections.displayName,
			n: sql<number>`count(*)`
		})
		.from(t)
		.innerJoin(schema.wfCollections, eq(schema.wfCollections.id, t.collectionId))
		.where(
			and(
				eq(t.siteId, siteId),
				eq(t.localeId, ''),
				eq(t.isArchived, false),
				eq(t.isDraft, false),
				sql`(${t.lastPublished} is null or julianday(${t.lastUpdated}) > julianday(${t.lastPublished}) + 1.0 / 86400)`
			)
		)
		.groupBy(t.collectionId);
	const jobs = await db()
		.select({ job: j, by: schema.users.name })
		.from(j)
		.leftJoin(schema.users, eq(schema.users.id, j.requestedBy))
		.where(eq(j.siteId, siteId))
		.orderBy(desc(j.createdAt))
		.limit(30);
	return {
		site: {
			name: site.name,
			staging: site.shortName ? `${site.shortName}.webflow.io` : 'webflow.io'
		},
		can: { site: canSite, domains: policy.siteDomains },
		domains: policy.siteDomains === 'all' ? domains : [],
		queued: queued.filter((q) => canCms(policy, 'view', q.collectionId).ok),
		jobs: jobs.map(({ job, by }) => ({
			id: job.id,
			kind: job.kind,
			label: job.label,
			status: job.status,
			scheduledFor: job.scheduledFor?.toISOString() ?? null,
			createdAt: job.createdAt.toISOString(),
			finishedAt: job.finishedAt?.toISOString() ?? null,
			error: job.error,
			by: by ?? 'Someone',
			canCancel: job.status === 'scheduled' && (job.requestedBy === user.id || policy.publishSite)
		}))
	};
});

export const publishSite = command(
	v.object({
		siteId: Id,
		domainIds: v.pipe(v.array(v.string()), v.maxLength(50)),
		subdomain: v.boolean(),
		at: When
	}),
	async ({ siteId, domainIds, subdomain, at }) => {
		const { site, policy, user } = await requireSite(siteId);
		if (!policy.publishSite) error(403, "Your role can't publish the site.");
		if (domainIds.length && policy.siteDomains !== 'all') {
			error(403, 'Your role can publish to the webflow.io address only.');
		}
		if (!domainIds.length && !subdomain) error(400, 'Choose where to publish.');
		const domains = domainIds.length ? await domainsFor(site, true) : [];
		const chosen = domainIds.map((id) => domains.find((d) => d.id === id));
		if (chosen.some((d) => !d)) error(400, 'One of those domains is not on this site.');
		const label = [
			...chosen.map((d) => d!.url),
			...(subdomain ? [site.shortName ? `${site.shortName}.webflow.io` : 'webflow.io'] : [])
		].join(', ');
		const jobId = await startJob({
			siteId,
			kind: 'site',
			domainIds,
			subdomain,
			label,
			scheduledFor: at ? new Date(at) : null,
			requestedBy: user.id
		});
		await audit(db(), {
			actorUserId: user.id,
			action: at ? 'site.publish.schedule' : 'site.publish',
			siteId,
			target: jobId,
			data: { domains: label, at }
		});
		void getPublishing(siteId).refresh();
		return { jobId };
	}
);

export const scheduleItems = command(
	v.object({
		siteId: Id,
		collectionId: Id,
		itemIds: v.pipe(v.array(Id), v.minLength(1), v.maxLength(100)),
		at: v.pipe(v.string(), v.isoTimestamp())
	}),
	async ({ siteId, collectionId, itemIds, at }) => {
		const { policy, user } = await requireSite(siteId);
		const collection = await db()
			.select()
			.from(schema.wfCollections)
			.where(
				and(eq(schema.wfCollections.id, collectionId), eq(schema.wfCollections.siteId, siteId))
			)
			.get();
		if (!collection) error(404, 'Collection not found.');
		const decision = canCms(policy, 'publish', collectionId, collection.displayName);
		if (!decision.ok) error(403, decision.reason);
		const scope = itemScopeSql(collectionRule(policy, collectionId), user.id);
		const t = schema.wfItems;
		const rows = await db()
			.select({ id: t.id, name: t.name })
			.from(t)
			.where(
				and(
					eq(t.collectionId, collectionId),
					eq(t.localeId, ''),
					inArray(t.id, itemIds),
					...(scope ? [scope] : [])
				)
			);
		if (rows.length !== new Set(itemIds).size)
			error(403, 'Your role can only publish some of these items.');
		if (new Date(at).getTime() < Date.now()) error(400, 'Choose a time in the future.');
		const label =
			rows.length === 1
				? `“${rows[0].name}” in ${collection.displayName}`
				: `${rows.length} items in ${collection.displayName}`;
		const jobId = await startJob({
			siteId,
			kind: 'items',
			collectionId,
			itemIds,
			label,
			scheduledFor: new Date(at),
			requestedBy: user.id
		});
		await audit(db(), {
			actorUserId: user.id,
			action: 'cms.item.schedule',
			siteId,
			target: jobId,
			data: { label, at }
		});
		return { jobId };
	}
);

/** Scheduled publishes that include an item, for its page. */
export const itemSchedules = query(
	v.object({ siteId: Id, collectionId: Id, itemId: Id }),
	async ({ siteId, collectionId, itemId }) => {
		const { policy, user } = await requireSite(siteId);
		if (!canCms(policy, 'view', collectionId).ok) error(404, 'Not found.');
		const rows = await db()
			.select()
			.from(j)
			.where(
				and(eq(j.siteId, siteId), eq(j.collectionId, collectionId), eq(j.status, 'scheduled'))
			);
		return rows
			.filter((r) => (r.itemIds ?? []).includes(itemId))
			.map((r) => ({
				id: r.id,
				scheduledFor: r.scheduledFor?.toISOString() ?? null,
				canCancel: r.requestedBy === user.id || policy.publishSite
			}));
	}
);

export const cancelJob = command(v.object({ siteId: Id, jobId: Id }), async ({ siteId, jobId }) => {
	const { policy, user } = await requireSite(siteId);
	const job = await db()
		.select()
		.from(j)
		.where(and(eq(j.id, jobId), eq(j.siteId, siteId)))
		.get();
	if (!job) error(404, 'Not found.');
	if (job.status !== 'scheduled') error(400, 'Only scheduled publishes can be cancelled.');
	if (job.requestedBy !== user.id && !policy.publishSite) error(403, "You can't cancel this.");
	await db().update(j).set({ status: 'cancelled', finishedAt: new Date() }).where(eq(j.id, jobId));
	try {
		await (await env.PUBLISH_WORKFLOW.get(`publish-${jobId}`)).terminate();
	} catch {
		// Already finished or not found: the status above stops it anyway.
	}
	await audit(db(), { actorUserId: user.id, action: 'site.publish.cancel', siteId, target: jobId });
	await publish(`site:${siteId}`, [topics.publishing(siteId)], user.id);
	void getPublishing(siteId).refresh();
});
