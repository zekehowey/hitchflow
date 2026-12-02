// The review tool: projects (a site's address shown in the canvas), share links for guests, and
// pinned comment threads. The team works signed in; guests use a share link (and its password).
import { command, query, getRequestEvent } from '$app/server';
import { env } from 'cloudflare:workers';
import { error } from '@sveltejs/kit';
import { and, asc, desc, eq, getTableColumns, isNull, max, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { newId, randomToken, sha256 } from '#lib/server/crypto.js';
import { schema } from '#lib/server/db/index.js';
import { allowAnonymous, clientAddress, requireSite } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { publish } from '#lib/server/realtime.js';
import { hashPassword, verifyPassword } from '#lib/server/auth/password.js';
import { passwordPepper } from '#lib/server/secrets.js';
import { hit, limited } from '#lib/server/throttle.js';
import { isPrivateHost, signCanvasToken, verifyCanvasToken } from '#lib/server/review/tokens.js';
import { topics } from '#lib/realtime/protocol.js';

const db = () => getRequestEvent().locals.db;
const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const Body = v.pipe(
	v.string(),
	v.trim(),
	v.minLength(1, 'Write something first.'),
	v.maxLength(10_000)
);
const Path = v.pipe(v.string(), v.maxLength(2000), v.regex(/^\//));
const CANVAS_TTL = 12 * 60 * 60;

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
		const key = `review-link:${link.id}:${clientAddress() ?? 'unknown'}`;
		if (await limited(locals.db, key, 10)) error(429, 'Too many attempts. Wait 15 minutes.');
		const password = proof.password;
		if (!password || !(await verifyPassword(password, await passwordPepper(), link.passwordHash))) {
			if (password) await hit(locals.db, key, 15 * 60 * 1000);
			error(401, password ? 'That password is not right.' : 'password');
		}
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

// ------------------------------------------------------------------ projects (team)

export const listProjects = query(Id, async (siteId) => {
	const { canManage } = await requireReview(siteId);
	const projects = await db()
		.select({
			id: schema.reviewProjects.id,
			name: schema.reviewProjects.name,
			baseUrl: schema.reviewProjects.baseUrl,
			archivedAt: schema.reviewProjects.archivedAt,
			createdAt: schema.reviewProjects.createdAt,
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
		baseUrl: v.pipe(v.string(), v.trim(), v.url('Enter the full address, starting with https://'))
	}),
	async ({ siteId, name, baseUrl }) => {
		const { user, canManage, site } = await requireReview(siteId);
		if (!canManage) error(403, 'Only site managers and admins can start reviews.');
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

/** Everything the canvas needs to open a project, including a fresh proxy token. */
export const openProject = query(
	v.object({ siteId: Id, projectId: Id }),
	async ({ siteId, projectId }) => {
		const { user, canManage } = await requireReview(siteId);
		const project = await projectOf(siteId, projectId);
		const start = new URL(project.baseUrl);
		return {
			project: {
				id: project.id,
				name: project.name,
				baseUrl: project.baseUrl,
				archived: !!project.archivedAt
			},
			canvas: {
				token: await signCanvasToken(project.id, CANVAS_TTL),
				host: start.host,
				startPath: start.pathname + start.search
			},
			me: { name: user.name, team: true as const },
			canManage,
			canComment: !project.archivedAt
		};
	}
);

// ------------------------------------------------------------------ threads

type ThreadRow = schema.ReviewThread & { authorName: string | null };

async function threadsOf(projectId: string, team: boolean) {
	const threads: ThreadRow[] = await db()
		.select({ ...getTableColumns(schema.reviewThreads), authorName: schema.users.name })
		.from(schema.reviewThreads)
		.leftJoin(schema.users, eq(schema.users.id, schema.reviewThreads.authorUserId))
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
	return threads.map((t) => ({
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
		comments: (byThread.get(t.id) ?? []).map((c) => ({
			id: c.id,
			body: c.body,
			internal: c.internal,
			author: c.authorName ?? c.guestName ?? 'Someone',
			guest: !c.authorName,
			createdAt: c.createdAt.toISOString()
		}))
	}));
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
}) {
	for (let attempt = 0; attempt < 5; attempt++) {
		const row = await db()
			.select({ n: max(schema.reviewThreads.number) })
			.from(schema.reviewThreads)
			.where(eq(schema.reviewThreads.projectId, input.projectId))
			.get();
		const id = newId();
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
						guestEmail: input.guestEmail ?? null
					}),
				db()
					.insert(schema.reviewComments)
					.values({
						id: newId(),
						threadId: id,
						body: input.body,
						authorUserId: input.authorUserId,
						guestName: input.guestName ?? null,
						guestEmail: input.guestEmail ?? null
					})
			]);
			return { id, number: (row?.n ?? 0) + 1 };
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
		visibility: v.picklist(['public', 'internal'])
	}),
	async (input) => {
		const { user } = await requireReview(input.siteId);
		const project = await projectOf(input.siteId, input.projectId);
		if (project.archivedAt) error(400, 'This review is archived.');
		const result = await insertThread({ ...input, authorUserId: user.id });
		await announce(input.projectId, user.id);
		void listThreads({ siteId: input.siteId, projectId: input.projectId }).refresh();
		return result;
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
		internal: v.optional(v.boolean(), false)
	}),
	async ({ siteId, projectId, threadId, body, internal }) => {
		const { user } = await requireReview(siteId);
		await projectOf(siteId, projectId);
		await threadIn(projectId, threadId);
		await db()
			.insert(schema.reviewComments)
			.values({ id: newId(), threadId, body, internal, authorUserId: user.id });
		await db()
			.update(schema.reviewThreads)
			.set({ updatedAt: new Date() })
			.where(eq(schema.reviewThreads.id, threadId));
		await announce(projectId, user.id);
		void listThreads({ siteId, projectId }).refresh();
	}
);

export const updateThread = command(
	v.object({
		siteId: Id,
		projectId: Id,
		threadId: Id,
		status: v.optional(v.picklist(['open', 'in_progress', 'resolved'])),
		visibility: v.optional(v.picklist(['public', 'internal']))
	}),
	async ({ siteId, projectId, threadId, status, visibility }) => {
		const { user } = await requireReview(siteId);
		await projectOf(siteId, projectId);
		await threadIn(projectId, threadId);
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
				updatedAt: new Date()
			})
			.where(eq(schema.reviewThreads.id, threadId));
		await announce(projectId, user.id);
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
		await projectOf(siteId, projectId);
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
		return { url: `${getRequestEvent().url.origin}/r/${token}` };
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
		const start = new URL(project.baseUrl);
		return {
			project: { id: project.id, name: project.name },
			canvas: {
				token: await signCanvasToken(project.id, CANVAS_TTL, link.id),
				host: start.host,
				startPath: start.pathname + start.search
			},
			canComment: link.canComment && !link.paused,
			paused: link.paused
		};
	}
);

export const guestThreads = query(v.object(GuestAuth), async ({ token, canvas }) => {
	allowAnonymous();
	const { project } = await requireLink(token, { canvas });
	return threadsOf(project.id, false);
});

async function requireGuestWrite(token: string, canvas: string) {
	const { link, project } = await requireLink(token, { canvas });
	if (!link.canComment || link.paused) error(403, 'Commenting is turned off for this link.');
	const key = `review-guest:${link.id}:${clientAddress() ?? 'unknown'}`;
	if (await limited(db(), key, 120)) error(429, 'Slow down a little.');
	await hit(db(), key, 15 * 60 * 1000);
	return { link, project };
}

export const guestCreateThread = command(
	v.object({
		...GuestAuth,
		...Guest,
		pagePath: Path,
		pageTitle: v.nullable(v.pipe(v.string(), v.maxLength(300))),
		anchor: Anchor,
		body: Body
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
			guestEmail: input.email || null
		});
		await announce(project.id, null);
		void guestThreads({ token: input.token, canvas: input.canvas }).refresh();
		return result;
	}
);

export const guestReply = command(
	v.object({ ...GuestAuth, ...Guest, threadId: Id, body: Body }),
	async ({ token, canvas, name, email, threadId, body }) => {
		allowAnonymous();
		const { project } = await requireGuestWrite(token, canvas);
		const thread = await threadIn(project.id, threadId);
		if (thread.visibility !== 'public') error(404, 'Thread not found.');
		await db()
			.insert(schema.reviewComments)
			.values({ id: newId(), threadId, body, guestName: name, guestEmail: email || null });
		await db()
			.update(schema.reviewThreads)
			.set({ updatedAt: new Date() })
			.where(eq(schema.reviewThreads.id, threadId));
		await announce(project.id, null);
		void guestThreads({ token, canvas }).refresh();
	}
);

export const guestSetStatus = command(
	v.object({ ...GuestAuth, threadId: Id, status: v.picklist(['open', 'resolved']) }),
	async ({ token, canvas, threadId, status }) => {
		allowAnonymous();
		const { project } = await requireGuestWrite(token, canvas);
		const thread = await threadIn(project.id, threadId);
		if (thread.visibility !== 'public') error(404, 'Thread not found.');
		await db()
			.update(schema.reviewThreads)
			.set({ status, resolvedAt: status === 'resolved' ? new Date() : null, updatedAt: new Date() })
			.where(eq(schema.reviewThreads.id, threadId));
		await announce(project.id, null);
		void guestThreads({ token, canvas }).refresh();
	}
);
