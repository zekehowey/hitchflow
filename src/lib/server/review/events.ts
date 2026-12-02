// Review events for outbound webhooks: loads what a delivery describes and queues it.
// Called after the change is saved; never throws, so a webhook can't break commenting.
import { and, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import * as schema from '../db/schema';
import { newId } from '../crypto';
import { enqueue, type OutboundEvent, type Person, type ReviewEventType } from '../outbound';
import { pageLabel, pageOnSite } from '../../review/types';

type Db = DrizzleD1Database<typeof schema>;

export interface ReviewEventInput {
	type: ReviewEventType;
	projectId: string;
	threadId?: string;
	commentId?: string;
	actor: Person;
	change?: OutboundEvent['change'];
	round?: OutboundEvent['round'];
}

const assignee = alias(schema.users, 'assignee');
const commenter = alias(schema.users, 'commenter');

/** Builds the event and queues it for the site's matching hooks. `origin` is this app's. */
export async function emitReviewEvent(db: Db, origin: string, input: ReviewEventInput) {
	try {
		const project = await db
			.select({
				id: schema.reviewProjects.id,
				name: schema.reviewProjects.name,
				siteId: schema.reviewProjects.siteId,
				baseUrl: schema.reviewProjects.baseUrl,
				siteName: schema.sites.name
			})
			.from(schema.reviewProjects)
			.innerJoin(schema.sites, eq(schema.sites.id, schema.reviewProjects.siteId))
			.where(eq(schema.reviewProjects.id, input.projectId))
			.get();
		if (!project) return;
		// Most sites have no hooks: stop before loading anything else.
		const any = await db
			.select({ id: schema.outboundHooks.id })
			.from(schema.outboundHooks)
			.where(
				and(eq(schema.outboundHooks.siteId, project.siteId), eq(schema.outboundHooks.active, true))
			)
			.get();
		if (!any) return;

		const reviewUrl = `${origin}/s/${project.siteId}/review/${project.id}`;
		const event: OutboundEvent = {
			id: newId(),
			type: input.type,
			createdAt: new Date().toISOString(),
			site: { id: project.siteId, name: project.siteName },
			review: { id: project.id, name: project.name, url: reviewUrl },
			actor: input.actor,
			...(input.change ? { change: input.change } : {}),
			...(input.round ? { round: input.round } : {})
		};

		if (input.threadId) {
			const t = await db
				.select({
					thread: schema.reviewThreads,
					authorName: schema.users.name,
					assigneeName: assignee.name
				})
				.from(schema.reviewThreads)
				.leftJoin(schema.users, eq(schema.users.id, schema.reviewThreads.authorUserId))
				.leftJoin(assignee, eq(assignee.id, schema.reviewThreads.assigneeUserId))
				.where(
					and(
						eq(schema.reviewThreads.id, input.threadId),
						eq(schema.reviewThreads.projectId, project.id)
					)
				)
				.get();
			if (!t) return;
			const th = t.thread;
			event.thread = {
				id: th.id,
				number: th.number,
				status: th.status,
				visibility: th.visibility,
				priority: th.priority,
				labels: th.labels,
				page: pageLabel(th),
				pageUrl:
					project.baseUrl && !th.pagePath.startsWith('/file/')
						? pageOnSite(th.pagePath, project.baseUrl)
						: null,
				url: `${reviewUrl}?thread=${th.id}`,
				author: {
					id: th.authorUserId,
					name: t.authorName ?? th.guestName ?? 'Someone',
					guest: !th.authorUserId
				},
				assignee: th.assigneeUserId
					? { id: th.assigneeUserId, name: t.assigneeName ?? 'Someone' }
					: null
			};
		}

		if (input.commentId) {
			const c = await db
				.select({ comment: schema.reviewComments, authorName: commenter.name })
				.from(schema.reviewComments)
				.leftJoin(commenter, eq(commenter.id, schema.reviewComments.authorUserId))
				.where(eq(schema.reviewComments.id, input.commentId))
				.get();
			if (c) {
				event.comment = {
					id: c.comment.id,
					body: c.comment.body,
					internal: c.comment.internal,
					author: {
						id: c.comment.authorUserId,
						name: c.authorName ?? c.comment.guestName ?? 'Someone',
						guest: !c.comment.authorUserId
					}
				};
			}
		}

		await enqueue(db, { siteId: project.siteId, projectId: project.id, event });
	} catch (error) {
		console.error(JSON.stringify({ event: 'review_event_failed', error: String(error) }));
	}
}
