// The review tool: projects (a site's address shown in the canvas), share links for guests, and
// pinned comment threads. The team works signed in; guests use a share link (and its password).
import { command, query, getRequestEvent } from '$app/server';
import { env } from 'cloudflare:workers';
import { error } from '@sveltejs/kit';
import { and, asc, desc, eq, getTableColumns, isNull, max, ne, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { newId, randomToken, sha256 } from '#lib/server/crypto.js';
import { schema } from '#lib/server/db/index.js';
import { allowAnonymous, clientAddress, requireSite } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { publish } from '#lib/server/realtime.js';
import { hashPassword, verifyPassword } from '#lib/server/auth/password.js';
import { passwordPepper } from '#lib/server/secrets.js';
import { clear, hit } from '#lib/server/throttle.js';
import { isPrivateHost, signCanvasToken, verifyCanvasToken } from '#lib/server/review/tokens.js';
import { filePrefix, signedFileUrl } from '#lib/server/review/files.js';
import { embedUrl } from '#lib/server/review/embed.js';
import { reviewFilePath } from '#lib/review/types.js';
import { reviewPeople } from '#lib/server/review/people.js';
import { notify } from '#lib/server/notifications.js';
import { matchCmsPage, suggestionTarget as findTarget } from '#lib/server/review/cms-match.js';
import { alias } from 'drizzle-orm/sqlite-core';
import { topics } from '#lib/realtime/protocol.js';
import { emitReviewEvent, type ReviewEventInput } from '#lib/server/review/events.js';

const db = () => getRequestEvent().locals.db;
const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const Body = v.pipe(
	v.string(),
	v.trim(),
	v.minLength(1, 'Write something first.'),
	v.maxLength(10_000)
);
/** A path on the site under review: never another host ("//x", "/\x") or control characters. */
const Path = v.pipe(
	v.string(),
	v.maxLength(2000),
	v.check(
		(p) =>
			p.startsWith('/') &&
			!/^\/[/\\]/.test(p) &&
			!p.includes('\\') &&
			![...p].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127),
		'That is not a page address on this site.'
	)
);
const CANVAS_TTL = 12 * 60 * 60;
/** Keys of files uploaded through /api/review-files, attached to a comment. */
const Attachments = v.optional(
	v.pipe(v.array(v.pipe(v.string(), v.maxLength(400))), v.maxLength(10)),
	[]
);
const Mentions = v.optional(v.pipe(v.array(Id), v.maxLength(20)), []);
const Label = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(30));
/** A suggested text change from Edit text mode. */
const Suggestion = v.optional(
	v.object({
		before: v.pipe(v.string(), v.maxLength(5000)),
		after: v.pipe(v.string(), v.maxLength(5000))
	})
);

const Anchor = v.object({
	selector: v.nullable(v.pipe(v.string(), v.maxLength(2000))),
	text: v.nullable(v.pipe(v.string(), v.maxLength(500))),
	offsetX: v.number(),
	offsetY: v.number(),
	pageX: v.number(),
	pageY: v.number(),
	viewportWidth: v.number(),
	viewportHeight: v.number(),
	breakpoint: v.pipe(v.string(), v.maxLength(40)),
	devicePixelRatio: v.number(),
	userAgent: v.pipe(v.string(), v.maxLength(500))
});

// ------------------------------------------------------------------ access

async function requireReview(siteId: string) {
	const access = await requireSite(siteId);
	if (!access.policy.modules.review) error(403, 'Your role does not include reviews.');
	return { ...access, canManage: access.policy.people };
}

async function projectOf(siteId: string, projectId: string) {
	const project = await db()
		.select()
		.from(schema.reviewProjects)
		.where(and(eq(schema.reviewProjects.id, projectId), eq(schema.reviewProjects.siteId, siteId)))
		.get();
	if (!project) error(404, 'Review project not found.');
	return project;
}

/**
 * A guest's share link, checked: not revoked or expired, and the password when it has one. After
 * the first check the guest holds a canvas token naming the link, which stands in for the password.
 */
async function requireLink(token: string, proof: { password?: string; canvas?: string }) {
	const { locals } = getRequestEvent();
	const link = await locals.db
		.select()
		.from(schema.reviewLinks)
		.where(eq(schema.reviewLinks.tokenHash, await sha256(token)))
		.get();
	if (!link || link.revokedAt) error(404, 'This review link is not valid.');
	if (link.expiresAt && link.expiresAt.getTime() < Date.now())
		error(410, 'This review link has expired.');
	if (proof.canvas !== undefined) {
		const claims = await verifyCanvasToken(proof.canvas);
		if (!claims || claims.l !== link.id || claims.p !== link.projectId) {
			error(401, 'This review session has expired. Reload the page.');
		}
	} else if (link.passwordHash) {
		const password = proof.password;
		if (!password) error(401, 'password');
		// Counted before checking, so guesses sent together can't slip past the limit.
		const key = `review-link:${link.id}:${clientAddress() ?? 'unknown'}`;
		const tries = await hit(locals.db, key, 15 * 60 * 1000);
		if (tries.count > 10) error(429, 'Too many attempts. Wait 15 minutes.');
		if (!(await verifyPassword(password, await passwordPepper(), link.passwordHash))) {
			error(401, 'That password is not right.');
		}
		await clear(locals.db, key);
	}
	const project = await locals.db
		.select()
		.from(schema.reviewProjects)
		.where(eq(schema.reviewProjects.id, link.projectId))
		.get();
	if (!project || project.archivedAt) error(404, 'This review is no longer open.');
	return { link, project };
}

const announce = (projectId: string, by: string | null) =>
	publish(`review:${projectId}`, [topics.reviewThreads(projectId)], by);

/** Tells the site's outbound webhooks, after the response when the platform allows. */
async function emit(input: ReviewEventInput) {
	const event = getRequestEvent();
	const job = emitReviewEvent(event.locals.db, event.url.origin, input);
	const ctx = event.platform?.ctx;
	if (ctx) ctx.waitUntil(job);
	else await job;
}
const teamActor = (user: { id: string; name: string }) => ({
	id: user.id,
	name: user.name,
	guest: false
});
const guestActor = (name: string) => ({ id: null, name, guest: true });

/** The images and PDFs of a `files` review, each a page at /file/<id>, with signed URLs. */
async function filesOf(projectId: string) {
	const rows = await db()
		.select()
		.from(schema.reviewFiles)
		.where(and(eq(schema.reviewFiles.projectId, projectId), isNull(schema.reviewFiles.removedAt)))
		.orderBy(asc(schema.reviewFiles.position), asc(schema.reviewFiles.createdAt));
	return Promise.all(
		rows.map(async (f) => ({
			id: f.id,
			name: f.name,
			type: f.contentType,
			size: f.size,
			path: reviewFilePath(f.id),
			url: await signedFileUrl(f.objectKey)
		}))
	);
}

/** Where the canvas starts: the site's address through the proxy, or the first file. */
async function canvasFor(project: schema.ReviewProject, linkId?: string) {
	const token = await signCanvasToken(project.id, CANVAS_TTL, linkId);
	if (project.kind === 'files') {
		const first = (await filesOf(project.id))[0];
		return { token, host: '', startPath: first?.path ?? '/' };
	}
	const start = new URL(project.baseUrl);
	return { token, host: start.host, startPath: start.pathname + start.search };
}

// ------------------------------------------------------------------ projects (team)

export const listProjects = query(Id, async (siteId) => {
	const { canManage } = await requireReview(siteId);
	const projects = await db()
		.select({
			id: schema.reviewProjects.id,
			name: schema.reviewProjects.name,
			baseUrl: schema.reviewProjects.baseUrl,
			kind: schema.reviewProjects.kind,
			files: sql<number>`(select count(*) from ${schema.reviewFiles} where ${schema.reviewFiles.projectId} = "review_projects"."id" and ${schema.reviewFiles.removedAt} is null)`,
			archivedAt: schema.reviewProjects.archivedAt,
			createdAt: schema.reviewProjects.createdAt,
			round: schema.reviewProjects.round,
			open: sql<number>`(select count(*) from ${schema.reviewThreads} where ${schema.reviewThreads.projectId} = "review_projects"."id" and ${schema.reviewThreads.status} != 'resolved')`,
			total: sql<number>`(select count(*) from ${schema.reviewThreads} where ${schema.reviewThreads.projectId} = "review_projects"."id")`
		})
		.from(schema.reviewProjects)
		.where(eq(schema.reviewProjects.siteId, siteId))
		.orderBy(desc(schema.reviewProjects.createdAt));
	const site = await db().select().from(schema.sites).where(eq(schema.sites.id, siteId)).get();
	return {
		projects: projects.map((p) => ({
			...p,
			archivedAt: p.archivedAt?.toISOString() ?? null,
			createdAt: p.createdAt.toISOString()
		})),
		// Addresses to start from: the webflow.io staging site and any custom domains.
		suggestions: [
			...(site?.shortName ? [`https://${site.shortName}.webflow.io/`] : []),
			...(site?.domainsCache ?? []).map((d) => `https://${d.url}/`)
		],
		canManage
	};
});

export const createProject = command(
	v.object({
		siteId: Id,
		name: v.pipe(v.string(), v.trim(), v.minLength(1, 'Name the review.'), v.maxLength(100)),
		/** A website (the default) or images and PDFs, added after. */
		kind: v.optional(v.picklist(['site', 'files'])),
		baseUrl: v.optional(
			v.pipe(v.string(), v.trim(), v.url('Enter the full address, starting with https://'))
		)
	}),
	async ({ siteId, name, kind = 'site', baseUrl }) => {
		const { user, canManage, site } = await requireReview(siteId);
		if (!canManage) error(403, 'Only site managers and admins can start reviews.');
		if (kind === 'files') {
			const id = newId();
			await db()
				.insert(schema.reviewProjects)
				.values({ id, siteId: site.id, name, kind, baseUrl: '', hosts: [], createdBy: user.id });
			await audit(db(), {
				actorUserId: user.id,
				action: 'review.create',
				siteId,
				target: id,
				data: { name, kind }
			});
			void listProjects(siteId).refresh();
			return { id };
		}
		if (!baseUrl) error(400, 'Enter the address to review.');
		const url = new URL(baseUrl);
		if (isPrivateHost(url.host)) {
			// Local addresses only work when the deployment allows them (development).
			if ((env as { REVIEW_ALLOW_PRIVATE?: string }).REVIEW_ALLOW_PRIVATE !== 'true') {
				error(400, 'That address is not on the public internet, so it cannot be reviewed.');
			}
		} else if (url.protocol !== 'https:') {
			error(400, 'Use an https:// address.');
		}
		const host = url.host.toLowerCase();
		const hosts = [...new Set([host, host.startsWith('www.') ? host.slice(4) : `www.${host}`])];
		const id = newId();
		await db()
			.insert(schema.reviewProjects)
			.values({ id, siteId: site.id, name, baseUrl: url.href, hosts, createdBy: user.id });
		await audit(db(), {
			actorUserId: user.id,
			action: 'review.create',
			siteId,
			target: id,
			data: { name, url: url.href }
		});
		void listProjects(siteId).refresh();
		return { id };
	}
);

export const archiveProject = command(
	v.object({ siteId: Id, projectId: Id, archived: v.boolean() }),
	async ({ siteId, projectId, archived }) => {
		const { canManage, user } = await requireReview(siteId);
		if (!canManage) error(403, 'Only site managers and admins can archive reviews.');
		await projectOf(siteId, projectId);
		await db()
			.update(schema.reviewProjects)
			.set({ archivedAt: archived ? new Date() : null })
			.where(eq(schema.reviewProjects.id, projectId));
		await audit(db(), {
			actorUserId: user.id,
			action: archived ? 'review.archive' : 'review.unarchive',
			siteId,
			target: projectId
		});
		void listProjects(siteId).refresh();
	}
);

/** A `files` review's images and PDFs. */
export const projectFiles = query(
	v.object({ siteId: Id, projectId: Id }),
	async ({ siteId, projectId }) => {
		await requireReview(siteId);
		await projectOf(siteId, projectId);
		return filesOf(projectId);
	}
);

export const removeReviewFile = command(
	v.object({ siteId: Id, projectId: Id, fileId: Id }),
	async ({ siteId, projectId, fileId }) => {
		const { canManage, user } = await requireReview(siteId);
		if (!canManage) error(403, 'Only site managers and admins can remove files.');
		await projectOf(siteId, projectId);
		const file = await db()
			.select()
			.from(schema.reviewFiles)
			.where(and(eq(schema.reviewFiles.id, fileId), eq(schema.reviewFiles.projectId, projectId)))
			.get();
		if (!file || file.removedAt) error(404, 'File not found.');
		await db()
			.update(schema.reviewFiles)
			.set({ removedAt: new Date() })
			.where(eq(schema.reviewFiles.id, fileId));
		await audit(db(), {
			actorUserId: user.id,
			action: 'review.file.remove',
			siteId,
			target: projectId,
			data: { name: file.name }
		});
		await publish(`review:${projectId}`, [topics.reviewFiles(projectId)], user.id);
		void projectFiles({ siteId, projectId }).refresh();
		void listProjects(siteId).refresh();
	}
);

/** Everything the canvas needs to open a project, including a fresh proxy token. */
export const openProject = query(
	v.object({ siteId: Id, projectId: Id }),
	async ({ siteId, projectId }) => {
		const { user, canManage } = await requireReview(siteId);
		const project = await projectOf(siteId, projectId);
		return {
			project: {
				id: project.id,
				name: project.name,
				baseUrl: project.baseUrl,
				kind: project.kind,
				archived: !!project.archivedAt
			},
			canvas: await canvasFor(project),
			me: { id: user.id, name: user.name, team: true as const },
			canManage,
			canComment: !project.archivedAt,
			round: project.round,
			rounds: await db()
				.select({
					number: schema.reviewRounds.number,
					name: schema.reviewRounds.name,
					closedAt: schema.reviewRounds.closedAt
				})
				.from(schema.reviewRounds)
				.where(eq(schema.reviewRounds.projectId, project.id))
				.orderBy(asc(schema.reviewRounds.number))
				.then((rows) => rows.map((r) => ({ ...r, closedAt: r.closedAt.toISOString() }))),
			// The team, for assignees and @mentions; their email addresses only for site managers.
			people: (await reviewPeople(db(), siteId)).map((p) => (canManage ? p : { ...p, email: '' }))
		};
	}
);

// ------------------------------------------------------------------ threads

type ThreadRow = schema.ReviewThread & { authorName: string | null; assigneeName: string | null };
const assignee = alias(schema.users, 'assignee');

async function threadsOf(projectId: string, team: boolean) {
	const threads: ThreadRow[] = await db()
		.select({
			...getTableColumns(schema.reviewThreads),
			authorName: schema.users.name,
			assigneeName: assignee.name
		})
		.from(schema.reviewThreads)
		.leftJoin(schema.users, eq(schema.users.id, schema.reviewThreads.authorUserId))
		.leftJoin(assignee, eq(assignee.id, schema.reviewThreads.assigneeUserId))
		.where(
			and(
				eq(schema.reviewThreads.projectId, projectId),
				...(team ? [] : [eq(schema.reviewThreads.visibility, 'public')])
			)
		)
		.orderBy(asc(schema.reviewThreads.number));
	// Joined through the thread (not an id list): D1 caps bound parameters at 100 per query.
	const comments = threads.length
		? await db()
				.select({
					id: schema.reviewComments.id,
					threadId: schema.reviewComments.threadId,
					body: schema.reviewComments.body,
					internal: schema.reviewComments.internal,
					attachments: schema.reviewComments.attachments,
					mentions: schema.reviewComments.mentions,
					guestName: schema.reviewComments.guestName,
					authorName: schema.users.name,
					createdAt: schema.reviewComments.createdAt
				})
				.from(schema.reviewComments)
				.innerJoin(
					schema.reviewThreads,
					eq(schema.reviewThreads.id, schema.reviewComments.threadId)
				)
				.leftJoin(schema.users, eq(schema.users.id, schema.reviewComments.authorUserId))
				.where(
					and(
						eq(schema.reviewThreads.projectId, projectId),
						...(team
							? []
							: [
									eq(schema.reviewThreads.visibility, 'public'),
									eq(schema.reviewComments.internal, false)
								])
					)
				)
				.orderBy(asc(schema.reviewComments.createdAt))
		: [];
	const byThread = Map.groupBy(comments, (c) => c.threadId);
	const fileUrl = (key: string) => signedFileUrl(key);
	return Promise.all(
		threads.map(async (t) => ({
			id: t.id,
			number: t.number,
			pagePath: t.pagePath,
			pageTitle: t.pageTitle,
			anchor: t.anchor,
			status: t.status,
			visibility: t.visibility,
			author: t.authorName ?? t.guestName ?? 'Someone',
			guest: !t.authorUserId,
			createdAt: t.createdAt.toISOString(),
			updatedAt: t.updatedAt.toISOString(),
			round: t.round,
			// Guests see neither who a thread is assigned to nor where a suggestion lands in the CMS.
			assignee:
				team && t.assigneeUserId
					? { id: t.assigneeUserId, name: t.assigneeName ?? 'Someone' }
					: null,
			priority: t.priority,
			dueAt: t.dueAt?.toISOString() ?? null,
			labels: t.labels,
			screenshotUrl: t.screenshotKey ? await fileUrl(t.screenshotKey) : null,
			suggestion: !t.suggestion
				? null
				: team
					? t.suggestion
					: {
							before: t.suggestion.before,
							after: t.suggestion.after,
							outcome: t.suggestion.outcome,
							appliedBy: t.suggestion.appliedBy,
							appliedAt: t.suggestion.appliedAt
						},
			comments: await Promise.all(
				(byThread.get(t.id) ?? []).map(async (c) => ({
					id: c.id,
					body: c.body,
					internal: c.internal,
					author: c.authorName ?? c.guestName ?? 'Someone',
					guest: !c.authorName,
					createdAt: c.createdAt.toISOString(),
					mentions: c.mentions,
					attachments: await Promise.all(
						c.attachments.map(async (a) => ({ ...a, url: await fileUrl(a.key) }))
					)
				}))
			)
		}))
	);
}

/** Uploaded files for a comment: only this review's, and as stored (not as the client says). */
async function attachmentsFor(projectId: string, keys: string[]) {
	const prefix = filePrefix(projectId);
	return Promise.all(
		[...new Set(keys)].map(async (key) => {
			if (!key.startsWith(prefix) || key.includes('..')) error(400, 'Unknown attachment.');
			const object = await env.FILES.head(key);
			if (!object) error(400, 'An attachment is missing. Upload it again.');
			return {
				key,
				name: object.customMetadata?.name ?? key.split('/').pop() ?? 'file',
				type: object.httpMetadata?.contentType ?? 'application/octet-stream',
				size: object.size
			};
		})
	);
}

async function tellMentioned(
	userIds: string[],
	user: { id: string; name: string },
	siteId: string,
	project: { id: string; name: string },
	threadId: string,
	body: string
) {
	if (!userIds.length) return;
	await notify(db(), {
		userIds,
		kind: 'mention',
		siteId,
		title: `${user.name} mentioned you in “${project.name}”`,
		body: body.slice(0, 280),
		href: `/s/${siteId}/review/${project.id}?thread=${threadId}`,
		actorId: user.id,
		origin: getRequestEvent().url.origin
	});
}

/** Mentioned people must be able to use Review on the site. */
async function mentionsFor(siteId: string, ids: string[]) {
	if (!ids.length) return [];
	const allowed = new Set((await reviewPeople(db(), siteId)).map((p) => p.id));
	return [...new Set(ids)].filter((id) => allowed.has(id));
}

export const listThreads = query(
	v.object({ siteId: Id, projectId: Id }),
	async ({ siteId, projectId }) => {
		await requireReview(siteId);
		await projectOf(siteId, projectId);
		return threadsOf(projectId, true);
	}
);

async function insertThread(input: {
	projectId: string;
	pagePath: string;
	pageTitle: string | null;
	anchor: v.InferOutput<typeof Anchor>;
	body: string;
	visibility: 'public' | 'internal';
	authorUserId: string | null;
	guestName?: string;
	guestEmail?: string | null;
	round: number;
	attachments?: schema.ReviewAttachment[];
	mentions?: string[];
	suggestion?: { before: string; after: string };
}) {
	for (let attempt = 0; attempt < 5; attempt++) {
		const row = await db()
			.select({ n: max(schema.reviewThreads.number) })
			.from(schema.reviewThreads)
			.where(eq(schema.reviewThreads.projectId, input.projectId))
			.get();
		const id = newId();
		const commentId = newId();
		try {
			await db().batch([
				db()
					.insert(schema.reviewThreads)
					.values({
						id,
						projectId: input.projectId,
						number: (row?.n ?? 0) + 1,
						pagePath: input.pagePath,
						pageTitle: input.pageTitle,
						anchor: input.anchor,
						visibility: input.visibility,
						authorUserId: input.authorUserId,
						guestName: input.guestName ?? null,
						guestEmail: input.guestEmail ?? null,
						round: input.round,
						suggestion: input.suggestion
							? { before: input.suggestion.before, after: input.suggestion.after }
							: null
					}),
				db()
					.insert(schema.reviewComments)
					.values({
						id: commentId,
						threadId: id,
						body: input.body,
						authorUserId: input.authorUserId,
						guestName: input.guestName ?? null,
						guestEmail: input.guestEmail ?? null,
						attachments: input.attachments ?? [],
						mentions: input.mentions ?? []
					})
			]);
			return { id, number: (row?.n ?? 0) + 1, commentId };
		} catch (e) {
			// Two pins at once took the same number: try the next one.
			if (attempt === 4 || !String(e).includes('UNIQUE')) throw e;
		}
	}
	throw new Error('unreachable');
}

export const createThread = command(
	v.object({
		siteId: Id,
		projectId: Id,
		pagePath: Path,
		pageTitle: v.nullable(v.pipe(v.string(), v.maxLength(300))),
		anchor: Anchor,
		body: Body,
		visibility: v.picklist(['public', 'internal']),
		attachments: Attachments,
		mentions: Mentions,
		suggestion: Suggestion
	}),
	async (input) => {
		const { user } = await requireReview(input.siteId);
		const project = await projectOf(input.siteId, input.projectId);
		if (project.archivedAt) error(400, 'This review is archived.');
		const mentioned = await mentionsFor(input.siteId, input.mentions);
		const result = await insertThread({
			...input,
			authorUserId: user.id,
			round: project.round,
			attachments: await attachmentsFor(project.id, input.attachments),
			mentions: mentioned
		});
		await announce(input.projectId, user.id);
		await tellMentioned(mentioned, user, input.siteId, project, result.id, input.body);
		await emit({
			type: 'review.thread.created',
			projectId: project.id,
			threadId: result.id,
			commentId: result.commentId,
			actor: teamActor(user)
		});
		void listThreads({ siteId: input.siteId, projectId: input.projectId }).refresh();
		return { id: result.id, number: result.number };
	}
);

async function threadIn(projectId: string, threadId: string) {
	const thread = await db()
		.select()
		.from(schema.reviewThreads)
		.where(
			and(eq(schema.reviewThreads.id, threadId), eq(schema.reviewThreads.projectId, projectId))
		)
		.get();
	if (!thread) error(404, 'Thread not found.');
	return thread;
}

export const replyToThread = command(
	v.object({
		siteId: Id,
		projectId: Id,
		threadId: Id,
		body: Body,
		internal: v.optional(v.boolean(), false),
		attachments: Attachments,
		mentions: Mentions
	}),
	async ({ siteId, projectId, threadId, body, internal, attachments, mentions }) => {
		const { user } = await requireReview(siteId);
		const project = await projectOf(siteId, projectId);
		if (project.archivedAt) error(400, 'This review is archived.');
		await threadIn(projectId, threadId);
		const mentioned = await mentionsFor(siteId, mentions);
		const commentId = newId();
		await db()
			.insert(schema.reviewComments)
			.values({
				id: commentId,
				threadId,
				body,
				internal,
				authorUserId: user.id,
				attachments: await attachmentsFor(projectId, attachments),
				mentions: mentioned
			});
		await tellMentioned(mentioned, user, siteId, project, threadId, body);
		await db()
			.update(schema.reviewThreads)
			.set({ updatedAt: new Date() })
			.where(eq(schema.reviewThreads.id, threadId));
		await announce(projectId, user.id);
		await emit({
			type: 'review.comment.created',
			projectId,
			threadId,
			commentId,
			actor: teamActor(user)
		});
		void listThreads({ siteId, projectId }).refresh();
	}
);

export const updateThread = command(
	v.object({
		siteId: Id,
		projectId: Id,
		threadId: Id,
		status: v.optional(v.picklist(['open', 'in_progress', 'resolved'])),
		visibility: v.optional(v.picklist(['public', 'internal'])),
		assigneeUserId: v.optional(v.nullable(Id)),
		priority: v.optional(v.picklist(['none', 'low', 'medium', 'high', 'urgent'])),
		dueAt: v.optional(v.nullable(v.pipe(v.string(), v.isoTimestamp()))),
		labels: v.optional(v.pipe(v.array(Label), v.maxLength(10)))
	}),
	async ({
		siteId,
		projectId,
		threadId,
		status,
		visibility,
		assigneeUserId,
		priority,
		dueAt,
		labels
	}) => {
		const { user, canManage } = await requireReview(siteId);
		const project = await projectOf(siteId, projectId);
		const before = await threadIn(projectId, threadId);
		// Making an internal thread public shows its whole discussion to guests: its author's call,
		// or a site manager's.
		if (
			visibility === 'public' &&
			before.visibility !== 'public' &&
			before.authorUserId !== user.id &&
			!canManage
		) {
			error(403, 'Only whoever started this thread or a site manager can make it public.');
		}
		if (assigneeUserId && !(await mentionsFor(siteId, [assigneeUserId])).length) {
			error(400, 'That person cannot use Review on this site.');
		}
		await db()
			.update(schema.reviewThreads)
			.set({
				...(status
					? {
							status,
							resolvedAt: status === 'resolved' ? new Date() : null,
							resolvedBy: status === 'resolved' ? user.id : null
						}
					: {}),
				...(visibility ? { visibility } : {}),
				...(assigneeUserId !== undefined ? { assigneeUserId } : {}),
				...(priority ? { priority } : {}),
				...(dueAt !== undefined ? { dueAt: dueAt ? new Date(dueAt) : null } : {}),
				...(labels ? { labels: [...new Set(labels)] } : {}),
				updatedAt: new Date()
			})
			.where(eq(schema.reviewThreads.id, threadId));
		await announce(projectId, user.id);
		if (assigneeUserId && assigneeUserId !== before.assigneeUserId) {
			await notify(db(), {
				userIds: [assigneeUserId],
				kind: 'assigned',
				siteId,
				title: `${user.name} assigned you #${before.number} in “${project.name}”`,
				href: `/s/${siteId}/review/${projectId}?thread=${threadId}`,
				actorId: user.id,
				origin: getRequestEvent().url.origin
			});
		}
		if (status && status !== before.status) {
			await emit({
				type: 'review.thread.status_changed',
				projectId,
				threadId,
				actor: teamActor(user),
				change: { field: 'status', from: before.status, to: status }
			});
		}
		if (assigneeUserId !== undefined && assigneeUserId !== before.assigneeUserId) {
			await emit({
				type: 'review.thread.assigned',
				projectId,
				threadId,
				actor: teamActor(user),
				change: { field: 'assignee', from: before.assigneeUserId, to: assigneeUserId }
			});
		}
		void listThreads({ siteId, projectId }).refresh();
	}
);

export const deleteThread = command(
	v.object({ siteId: Id, projectId: Id, threadId: Id }),
	async ({ siteId, projectId, threadId }) => {
		const { user, canManage } = await requireReview(siteId);
		await projectOf(siteId, projectId);
		const thread = await threadIn(projectId, threadId);
		if (!canManage && thread.authorUserId !== user.id)
			error(403, 'Only its author or a site manager can delete a thread.');
		await db().delete(schema.reviewThreads).where(eq(schema.reviewThreads.id, threadId));
		await announce(projectId, user.id);
		void listThreads({ siteId, projectId }).refresh();
	}
);

// ------------------------------------------------------------------ CMS links and suggestions

/** The CMS item a page shows (collection pages), when the person may see it. */
export const cmsPage = query(v.object({ siteId: Id, path: Path }), async ({ siteId, path }) => {
	const { user, policy } = await requireReview(siteId);
	if (!policy.modules.cms) return null;
	const match = await matchCmsPage(db(), policy, user.id, siteId, path);
	return match
		? { ...match, href: `/s/${siteId}/cms/${match.collectionId}/${match.itemId}` }
		: null;
});

/** Where a thread's suggested text change would go in the CMS, if it can be found there. */
export const suggestionTarget = query(
	v.object({ siteId: Id, projectId: Id, threadId: Id }),
	async ({ siteId, projectId, threadId }) => {
		const { user, policy } = await requireReview(siteId);
		await projectOf(siteId, projectId);
		const thread = await threadIn(projectId, threadId);
		if (!thread.suggestion) error(400, 'This comment has no suggested change.');
		if (!policy.modules.cms) return { kind: 'no-cms' as const };
		const { match, location, writeMode } = await findTarget(
			db(),
			policy,
			user.id,
			siteId,
			thread.pagePath,
			thread.suggestion.before,
			thread.suggestion.after
		);
		if (!match) return { kind: 'static' as const };
		const item = { ...match, href: `/s/${siteId}/cms/${match.collectionId}/${match.itemId}` };
		if (!location?.found) {
			return { kind: 'unmatched' as const, item, reason: location?.reason ?? 'not-found' };
		}
		return {
			kind: 'cms' as const,
			item,
			field: location.field,
			base: location.base,
			proposed: location.proposed,
			editable: location.editable,
			writeMode: writeMode ?? 'direct'
		};
	}
);

/** Records what happened when someone applied a suggestion (the CMS change went through saveItem). */
export const recordSuggestion = command(
	v.object({
		siteId: Id,
		projectId: Id,
		threadId: Id,
		outcome: v.picklist(['applied', 'requested', 'draft']),
		requestId: v.optional(Id),
		target: v.object({
			collectionId: Id,
			itemId: Id,
			itemName: v.pipe(v.string(), v.maxLength(300)),
			field: v.pipe(v.string(), v.maxLength(200))
		})
	}),
	async ({ siteId, projectId, threadId, outcome, requestId, target }) => {
		const { user } = await requireReview(siteId);
		await projectOf(siteId, projectId);
		const thread = await threadIn(projectId, threadId);
		if (!thread.suggestion) error(400, 'This comment has no suggested change.');
		const note =
			outcome === 'applied'
				? `Applied to the CMS: ${target.itemName} › ${target.field}.`
				: outcome === 'draft'
					? `Saved as a draft in the CMS: ${target.itemName} › ${target.field}.`
					: `Sent for approval: ${target.itemName} › ${target.field}.`;
		await db().batch([
			db()
				.update(schema.reviewThreads)
				.set({
					suggestion: {
						...thread.suggestion,
						outcome,
						appliedBy: user.name,
						appliedAt: new Date().toISOString(),
						requestId,
						target
					},
					...(outcome === 'applied'
						? { status: 'resolved' as const, resolvedAt: new Date(), resolvedBy: user.id }
						: { status: 'in_progress' as const }),
					updatedAt: new Date()
				})
				.where(eq(schema.reviewThreads.id, threadId)),
			db()
				.insert(schema.reviewComments)
				.values({ id: newId(), threadId, body: note, authorUserId: user.id })
		]);
		await announce(projectId, user.id);
		void listThreads({ siteId, projectId }).refresh();
	}
);

/** Closes the current round: resolved threads stay with it, open ones carry into the next. */
export const closeRound = command(
	v.object({
		siteId: Id,
		projectId: Id,
		name: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(80)))
	}),
	async ({ siteId, projectId, name }) => {
		const { user, canManage } = await requireReview(siteId);
		if (!canManage) error(403, 'Only site managers and admins close rounds.');
		const project = await projectOf(siteId, projectId);
		if (project.archivedAt) error(400, 'This review is archived.');
		const t = schema.reviewThreads;
		const carried = await db()
			.select({ n: sql<number>`count(*)` })
			.from(t)
			.where(and(eq(t.projectId, projectId), eq(t.round, project.round), ne(t.status, 'resolved')))
			.get();
		await db().batch([
			db()
				.insert(schema.reviewRounds)
				.values({
					id: newId(),
					projectId,
					number: project.round,
					name: name || null,
					closedBy: user.id,
					closedAt: new Date()
				}),
			db()
				.update(schema.reviewProjects)
				.set({ round: project.round + 1, updatedAt: new Date() })
				.where(eq(schema.reviewProjects.id, projectId)),
			db()
				.update(t)
				.set({ round: project.round + 1 })
				.where(
					and(eq(t.projectId, projectId), eq(t.round, project.round), ne(t.status, 'resolved'))
				)
		]);
		await audit(db(), {
			actorUserId: user.id,
			action: 'review.round.close',
			siteId,
			target: projectId,
			data: { round: project.round, name }
		});
		await announce(projectId, user.id);
		await emit({
			type: 'review.round.closed',
			projectId,
			actor: teamActor(user),
			round: { closed: project.round, next: project.round + 1, carriedOver: carried?.n ?? 0 }
		});
		void openProject({ siteId, projectId }).refresh();
		void listThreads({ siteId, projectId }).refresh();
		return { round: project.round + 1 };
	}
);

// ------------------------------------------------------------------ share links (team)

export const listLinks = query(
	v.object({ siteId: Id, projectId: Id }),
	async ({ siteId, projectId }) => {
		const { canManage } = await requireReview(siteId);
		if (!canManage) error(403, 'Only site managers and admins manage share links.');
		await projectOf(siteId, projectId);
		const links = await db()
			.select()
			.from(schema.reviewLinks)
			.where(and(eq(schema.reviewLinks.projectId, projectId), isNull(schema.reviewLinks.revokedAt)))
			.orderBy(desc(schema.reviewLinks.createdAt));
		return links.map((l) => ({
			id: l.id,
			label: l.label,
			hasPassword: !!l.passwordHash,
			expiresAt: l.expiresAt?.toISOString() ?? null,
			canComment: l.canComment,
			paused: l.paused,
			createdAt: l.createdAt.toISOString()
		}));
	}
);

export const createLink = command(
	v.object({
		siteId: Id,
		projectId: Id,
		label: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100)),
		password: v.optional(v.pipe(v.string(), v.maxLength(200))),
		expiresAt: v.optional(v.nullable(v.pipe(v.string(), v.isoTimestamp()))),
		canComment: v.boolean()
	}),
	async ({ siteId, projectId, label, password, expiresAt, canComment }) => {
		const { canManage, user } = await requireReview(siteId);
		if (!canManage) error(403, 'Only site managers and admins create share links.');
		const project = await projectOf(siteId, projectId);
		const token = randomToken(24);
		const id = newId();
		await db()
			.insert(schema.reviewLinks)
			.values({
				id,
				projectId,
				tokenHash: await sha256(token),
				label,
				passwordHash: password ? await hashPassword(password, await passwordPepper()) : null,
				expiresAt: expiresAt ? new Date(expiresAt) : null,
				canComment,
				createdBy: user.id
			});
		await audit(db(), {
			actorUserId: user.id,
			action: 'review.link.create',
			siteId,
			target: id,
			data: { label }
		});
		void listLinks({ siteId, projectId }).refresh();
		// The token is shown once; only its hash is kept.
		return {
			url: `${getRequestEvent().url.origin}/r/${token}`,
			/** The same review on the live site, where the embed script is installed. */
			embedUrl: project.kind === 'site' ? embedUrl(project.baseUrl, token) : null
		};
	}
);

export const updateLink = command(
	v.object({
		siteId: Id,
		projectId: Id,
		linkId: Id,
		paused: v.optional(v.boolean()),
		revoke: v.optional(v.boolean())
	}),
	async ({ siteId, projectId, linkId, paused, revoke }) => {
		const { canManage, user } = await requireReview(siteId);
		if (!canManage) error(403, 'Only site managers and admins manage share links.');
		await projectOf(siteId, projectId);
		await db()
			.update(schema.reviewLinks)
			.set({
				...(paused !== undefined ? { paused } : {}),
				...(revoke ? { revokedAt: new Date() } : {})
			})
			.where(and(eq(schema.reviewLinks.id, linkId), eq(schema.reviewLinks.projectId, projectId)));
		if (revoke)
			await audit(db(), {
				actorUserId: user.id,
				action: 'review.link.revoke',
				siteId,
				target: linkId
			});
		void listLinks({ siteId, projectId }).refresh();
	}
);

// ------------------------------------------------------------------ guests (share link)

const LinkToken = v.pipe(v.string(), v.minLength(10), v.maxLength(200));
/** Guest calls carry the share link's token and the canvas token `openLink` returned. */
const GuestAuth = { token: LinkToken, canvas: v.pipe(v.string(), v.maxLength(1000)) };
const Guest = {
	name: v.pipe(v.string(), v.trim(), v.minLength(1, 'Enter your name.'), v.maxLength(80)),
	email: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(200))))
};

/** Opens a share link (checking its password, sent in the body, never the URL). */
export const openLink = command(
	v.object({ token: LinkToken, password: v.optional(v.pipe(v.string(), v.maxLength(200))) }),
	async ({ token, password }) => {
		allowAnonymous();
		const { link, project } = await requireLink(token, { password });
		return {
			project: { id: project.id, name: project.name, kind: project.kind },
			canvas: await canvasFor(project, link.id),
			canComment: link.canComment && !link.paused,
			paused: link.paused,
			round: project.round
		};
	}
);

export const guestThreads = query(v.object(GuestAuth), async ({ token, canvas }) => {
	allowAnonymous();
	const { project } = await requireLink(token, { canvas });
	return threadsOf(project.id, false);
});

export const guestFiles = query(v.object(GuestAuth), async ({ token, canvas }) => {
	allowAnonymous();
	const { project } = await requireLink(token, { canvas });
	return filesOf(project.id);
});

async function requireGuestWrite(token: string, canvas: string) {
	const { link, project } = await requireLink(token, { canvas });
	if (!link.canComment || link.paused) error(403, 'Commenting is turned off for this link.');
	// Per guest, and per link: a link shared widely can't be used to flood the review.
	const [mine, all] = await Promise.all([
		hit(db(), `review-guest:${link.id}:${clientAddress() ?? 'unknown'}`, 15 * 60 * 1000),
		hit(db(), `review-guest:${link.id}`, 60 * 60 * 1000)
	]);
	if (mine.count > 120 || all.count > 2000) error(429, 'Slow down a little.');
	return { link, project };
}

export const guestCreateThread = command(
	v.object({
		...GuestAuth,
		...Guest,
		pagePath: Path,
		pageTitle: v.nullable(v.pipe(v.string(), v.maxLength(300))),
		anchor: Anchor,
		body: Body,
		attachments: Attachments,
		suggestion: Suggestion
	}),
	async (input) => {
		allowAnonymous();
		const { project } = await requireGuestWrite(input.token, input.canvas);
		const result = await insertThread({
			projectId: project.id,
			pagePath: input.pagePath,
			pageTitle: input.pageTitle,
			anchor: input.anchor,
			body: input.body,
			visibility: 'public',
			authorUserId: null,
			guestName: input.name,
			guestEmail: input.email || null,
			round: project.round,
			attachments: await attachmentsFor(project.id, input.attachments),
			suggestion: input.suggestion
		});
		await announce(project.id, null);
		await emit({
			type: 'review.thread.created',
			projectId: project.id,
			threadId: result.id,
			commentId: result.commentId,
			actor: guestActor(input.name)
		});
		void guestThreads({ token: input.token, canvas: input.canvas }).refresh();
		return { id: result.id, number: result.number };
	}
);

export const guestReply = command(
	v.object({ ...GuestAuth, ...Guest, threadId: Id, body: Body, attachments: Attachments }),
	async ({ token, canvas, name, email, threadId, body, attachments }) => {
		allowAnonymous();
		const { project } = await requireGuestWrite(token, canvas);
		const thread = await threadIn(project.id, threadId);
		if (thread.visibility !== 'public') error(404, 'Thread not found.');
		const commentId = newId();
		await db()
			.insert(schema.reviewComments)
			.values({
				id: commentId,
				threadId,
				body,
				guestName: name,
				guestEmail: email || null,
				attachments: await attachmentsFor(project.id, attachments)
			});
		await db()
			.update(schema.reviewThreads)
			.set({ updatedAt: new Date() })
			.where(eq(schema.reviewThreads.id, threadId));
		await announce(project.id, null);
		await emit({
			type: 'review.comment.created',
			projectId: project.id,
			threadId,
			commentId,
			actor: guestActor(name)
		});
		void guestThreads({ token, canvas }).refresh();
	}
);

export const guestSetStatus = command(
	v.object({ ...GuestAuth, threadId: Id, status: v.picklist(['open', 'resolved']) }),
	async ({ token, canvas, threadId, status }) => {
		allowAnonymous();
		const { link, project } = await requireGuestWrite(token, canvas);
		const thread = await threadIn(project.id, threadId);
		if (thread.visibility !== 'public') error(404, 'Thread not found.');
		await db()
			.update(schema.reviewThreads)
			.set({ status, resolvedAt: status === 'resolved' ? new Date() : null, updatedAt: new Date() })
			.where(eq(schema.reviewThreads.id, threadId));
		await announce(project.id, null);
		if (status !== thread.status) {
			await emit({
				type: 'review.thread.status_changed',
				projectId: project.id,
				threadId,
				actor: guestActor(`A guest (${link.label} link)`),
				change: { field: 'status', from: thread.status, to: status }
			});
		}
		void guestThreads({ token, canvas }).refresh();
	}
);
