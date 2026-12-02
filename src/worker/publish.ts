import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/d1';
import { eq } from 'drizzle-orm';
import * as schema from '../lib/server/db/schema';
import { clientForSite } from '../lib/server/webflow/access';
import { WebflowApiError } from '../lib/server/webflow/client';
import { resolveSiteAccess } from '../lib/server/permissions';
import { canCms } from '../lib/permissions/policy';
import { applyItemAction } from '../lib/server/cms/write';
import { recordRevision } from '../lib/server/cms/history';
import { publish } from '../lib/server/realtime';
import { topics } from '../lib/realtime/protocol';
import { startSync } from '../lib/server/cms/start';

export interface PublishParams {
	jobId: string;
}

/** Thrown to make a step retry later, e.g. inside Webflow's one-publish-a-minute limit. */
class RetryLater extends Error {}

/**
 * Runs a publish job: waits until its scheduled time (if any), checks the person who asked may
 * still do it, then publishes the site to the chosen domains or the chosen items. Site publishes
 * wait out Webflow's limit of one per minute by retrying.
 */
export class PublishWorkflow extends WorkflowEntrypoint<Env, PublishParams> {
	async run(event: WorkflowEvent<PublishParams>, step: WorkflowStep) {
		const db = drizzle(this.env.DB, { schema });
		const { jobId } = event.payload;
		const load = () =>
			db.select().from(schema.publishJobs).where(eq(schema.publishJobs.id, jobId)).get();
		const setStatus = async (patch: Partial<schema.PublishJob>) => {
			await db.update(schema.publishJobs).set(patch).where(eq(schema.publishJobs.id, jobId));
			const job = await load();
			if (job) await publish(`site:${job.siteId}`, [topics.publishing(job.siteId)]);
		};

		const scheduledFor = await step.do(
			'read job',
			async () => (await load())?.scheduledFor?.getTime() ?? null
		);
		if (scheduledFor && scheduledFor > Date.now()) {
			await step.sleepUntil('wait for the scheduled time', new Date(scheduledFor));
		}

		const ready = await step.do('check', async () => {
			const job = await load();
			if (!job || job.status === 'cancelled') return false;
			const user = job.requestedBy
				? await db.select().from(schema.users).where(eq(schema.users.id, job.requestedBy)).get()
				: null;
			const access =
				user && !user.disabledAt ? await resolveSiteAccess(db, user, job.siteId) : null;
			const allowed =
				!!access &&
				(job.kind === 'site'
					? access.policy.publishSite &&
						(access.policy.siteDomains === 'all' || !(job.domainIds ?? []).length)
					: canCms(access.policy, 'publish', job.collectionId ?? '').ok);
			if (!allowed) {
				await setStatus({
					status: 'failed',
					error: 'The person who asked can no longer publish this.',
					finishedAt: new Date()
				});
				return false;
			}
			await setStatus({ status: 'publishing' });
			return true;
		});
		if (!ready) return { done: false };

		try {
			await step.do(
				'publish',
				{ retries: { limit: 6, delay: '65 seconds', backoff: 'constant' }, timeout: '2 minutes' },
				async () => {
					const job = (await load())!;
					const site = await db
						.select()
						.from(schema.sites)
						.where(eq(schema.sites.id, job.siteId))
						.get();
					if (!site) throw new Error('The site was disconnected.');
					const client = await clientForSite(site);
					try {
						if (job.kind === 'site') {
							await client.request(
								'POST',
								`/sites/${encodeURIComponent(site.webflowSiteId)}/publish`,
								{
									body: {
										customDomains: job.domainIds ?? [],
										publishToWebflowSubdomain: job.subdomain
									},
									priority: 'background',
									ownLimit: true
								}
							);
						} else {
							const { errors } = await applyItemAction(db, client, {
								siteId: job.siteId,
								collectionId: job.collectionId!,
								itemIds: job.itemIds ?? [],
								action: 'publish'
							});
							if (errors.length) throw new Error(errors.join(' '));
							for (const itemId of job.itemIds ?? []) {
								await recordRevision(db, {
									siteId: job.siteId,
									collectionId: job.collectionId!,
									itemId,
									actorUserId: job.requestedBy,
									kind: 'publish'
								});
							}
							await publish(`site:${job.siteId}`, [
								...(job.itemIds ?? []).map((id) => topics.item(job.siteId, job.collectionId!, id)),
								topics.cms(job.siteId)
							]);
						}
					} catch (e) {
						if (e instanceof WebflowApiError && e.status === 429)
							throw new RetryLater('Waiting for Webflow.');
						throw e;
					}
				}
			);
		} catch (error) {
			await step.do('record failure', async () =>
				setStatus({
					status: 'failed',
					error: (error instanceof Error ? error.message : String(error)).slice(0, 500),
					finishedAt: new Date()
				})
			);
			return { done: false };
		}
		await step.do('done', async () =>
			setStatus({ status: 'done', error: null, finishedAt: new Date() })
		);
		// A site publish changes every queued item's status: bring the copy up to date.
		await step.do('refresh the copy', async () => {
			const job = await load();
			if (job?.kind === 'site') await startSync(db, job.siteId, 'manual');
		});
		return { done: true };
	}
}
