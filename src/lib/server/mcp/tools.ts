// The review tools offered over MCP. Each one calls the same remote functions the app uses, as the
// token's person, so every permission check applies unchanged.
import { getRequestEvent } from '$app/server';
import { isHttpError } from '@sveltejs/kit';
import * as v from 'valibot';
import { getMySites } from '#lib/remote/app.remote.js';
import {
	listProjects,
	listThreads,
	replyToThread,
	updateThread
} from '#lib/remote/review.remote.js';
import { pageLabel } from '#lib/review/types.js';
import { ToolError, type McpServer, type ToolDefinition } from './protocol.js';

const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/, 'Not a valid id.'));
const ThreadRef = v.pipe(
	v.union([v.string(), v.number()]),
	v.transform((t) => String(t).trim().replace(/^#/, ''))
);
const Status = v.picklist(['open', 'in_progress', 'resolved']);
const Body = v.pipe(
	v.string(),
	v.trim(),
	v.minLength(1, 'Write something first.'),
	v.maxLength(10_000)
);

const schemas = {
	list_sites: v.object({}),
	list_reviews: v.object({ site_id: Id, include_archived: v.optional(v.boolean(), false) }),
	list_threads: v.object({
		site_id: Id,
		review_id: Id,
		status: v.optional(
			v.picklist(['unresolved', 'open', 'in_progress', 'resolved', 'all']),
			'unresolved'
		),
		page: v.optional(v.pipe(v.string(), v.maxLength(500))),
		assigned_to_me: v.optional(v.boolean(), false),
		limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(200)), 50),
		offset: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)), 0)
	}),
	get_thread: v.object({ site_id: Id, review_id: Id, thread: ThreadRef }),
	reply_to_thread: v.object({
		site_id: Id,
		review_id: Id,
		thread: ThreadRef,
		body: Body,
		internal: v.optional(v.boolean(), false)
	}),
	set_thread_status: v.object({
		site_id: Id,
		review_id: Id,
		thread: ThreadRef,
		status: Status,
		comment: v.optional(Body)
	})
};
type ToolName = keyof typeof schemas;

const siteId = { type: 'string', description: 'The site id, from list_sites.' };
const reviewId = { type: 'string', description: 'The review id, from list_reviews.' };
const thread = {
	type: 'string',
	description: 'The thread number as people see it (12 or #12), or its id.'
};

const DEFINITIONS: (ToolDefinition & { name: ToolName; write?: boolean })[] = [
	{
		name: 'list_sites',
		title: 'List sites',
		description:
			'The sites you can open, with whether you can use reviews on each. Start here to find a site id.',
		inputSchema: { type: 'object', properties: {}, additionalProperties: false },
		annotations: { readOnlyHint: true, openWorldHint: false }
	},
	{
		name: 'list_reviews',
		title: 'List reviews',
		description:
			'Reviews on a site: each is a website (pages of a live or staging site) or a set of files (images and PDFs), with counts of open and total comment threads.',
		inputSchema: {
			type: 'object',
			properties: {
				site_id: siteId,
				include_archived: {
					type: 'boolean',
					description: 'Include archived reviews.',
					default: false
				}
			},
			required: ['site_id'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: true, openWorldHint: false }
	},
	{
		name: 'list_threads',
		title: 'List comment threads',
		description:
			'Comment threads in a review, newest feedback first within each page: the page, the element the pin is on (CSS selector and its text), the first comment, status, priority, labels and assignee. Use get_thread for every comment, screenshots and attachments.',
		inputSchema: {
			type: 'object',
			properties: {
				site_id: siteId,
				review_id: reviewId,
				status: {
					type: 'string',
					enum: ['unresolved', 'open', 'in_progress', 'resolved', 'all'],
					default: 'unresolved',
					description: 'unresolved means open or in progress.'
				},
				page: {
					type: 'string',
					description:
						'Only threads on pages whose path or title contains this text, like /pricing.'
				},
				assigned_to_me: { type: 'boolean', default: false },
				limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
				offset: { type: 'integer', minimum: 0, default: 0 }
			},
			required: ['site_id', 'review_id'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: true, openWorldHint: false }
	},
	{
		name: 'get_thread',
		title: 'Get a comment thread',
		description:
			'One thread in full: every comment with its author, attachments and screenshot links, the page address, the element the pin is on (CSS selector, text, position within it), the viewport and browser it was left in, and any suggested text change.',
		inputSchema: {
			type: 'object',
			properties: { site_id: siteId, review_id: reviewId, thread },
			required: ['site_id', 'review_id', 'thread'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: true, openWorldHint: false }
	},
	{
		name: 'reply_to_thread',
		title: 'Reply to a thread',
		description:
			'Adds a comment to a thread as you. Reviewers see it, and so do guests on share links unless it is internal. Say what you changed, or ask what you need to know.',
		inputSchema: {
			type: 'object',
			properties: {
				site_id: siteId,
				review_id: reviewId,
				thread,
				body: { type: 'string', maxLength: 10000, description: 'The comment, as plain text.' },
				internal: {
					type: 'boolean',
					default: false,
					description: 'Only the team sees it, not guests on share links.'
				}
			},
			required: ['site_id', 'review_id', 'thread', 'body'],
			additionalProperties: false
		},
		annotations: {
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: false,
			openWorldHint: false
		},
		write: true
	},
	{
		name: 'set_thread_status',
		title: 'Set a thread’s status',
		description:
			'Marks a thread open, in progress or resolved, optionally with a comment first (for example, what was fixed). Mark a thread in progress while you work on it, and resolved once the change is done.',
		inputSchema: {
			type: 'object',
			properties: {
				site_id: siteId,
				review_id: reviewId,
				thread,
				status: { type: 'string', enum: ['open', 'in_progress', 'resolved'] },
				comment: { type: 'string', maxLength: 10000, description: 'A comment to add first.' }
			},
			required: ['site_id', 'review_id', 'thread', 'status'],
			additionalProperties: false
		},
		annotations: {
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false
		},
		write: true
	}
];

type Thread = Awaited<ReturnType<typeof listThreads>>[number];
type Project = Awaited<ReturnType<typeof listProjects>>['projects'][number];

async function reviewOf(site: string, review: string) {
	const { projects } = await listProjects(site);
	const project = projects.find((p) => p.id === review);
	if (!project) throw new ToolError('Review not found on this site. Use list_reviews to find it.');
	return project;
}

function findThread(threads: Thread[], ref: string) {
	const found = /^\d+$/.test(ref)
		? threads.find((t) => t.number === Number(ref))
		: threads.find((t) => t.id === ref);
	if (!found) throw new ToolError(`Thread ${ref} not found in this review.`);
	return found;
}

function pageUrl(project: Project, t: Thread) {
	if (project.kind === 'files' || !project.baseUrl || t.pagePath.startsWith('/file/')) return null;
	try {
		return new URL(t.pagePath, project.baseUrl).href;
	} catch {
		return null;
	}
}

const appUrl = (site: string, review: string, threadId: string) =>
	`${getRequestEvent().url.origin}/s/${site}/review/${review}?thread=${threadId}`;

const excerpt = (text: string, max = 300) =>
	text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** For files reviews, pins sit on a page of the file (`page:N`), not on an element. */
const filePage = (t: Thread) => {
	const match = /^page:(\d+)$/.exec(t.anchor?.selector ?? '');
	return t.pagePath.startsWith('/file/') && match ? Number(match[1]) : null;
};

function summary(site: string, project: Project, t: Thread) {
	const [first] = t.comments;
	const inFile = t.pagePath.startsWith('/file/');
	return {
		id: t.id,
		number: t.number,
		status: t.status,
		priority: t.priority,
		labels: t.labels,
		internal: t.visibility === 'internal',
		page: pageLabel(t),
		pagePath: t.pagePath,
		pageUrl: pageUrl(project, t),
		element: inFile ? null : (t.anchor?.selector ?? null),
		elementText: inFile ? null : (t.anchor?.text ?? null),
		...(inFile ? { filePage: filePage(t) } : {}),
		author: t.author,
		assignee: t.assignee?.name ?? null,
		dueAt: t.dueAt,
		round: t.round,
		comments: t.comments.length,
		firstComment: first ? excerpt(first.body) : null,
		suggestion: t.suggestion ? { before: t.suggestion.before, after: t.suggestion.after } : null,
		createdAt: t.createdAt,
		updatedAt: t.updatedAt,
		url: appUrl(site, project.id, t.id)
	};
}

async function run(
	name: ToolName,
	input: Record<string, unknown>
): Promise<Record<string, unknown>> {
	switch (name) {
		case 'list_sites': {
			const sites = await getMySites();
			const only = getRequestEvent().locals.apiToken?.siteIds;
			return {
				sites: sites
					.filter((s) => !only || only.includes(s.id))
					.map((s) => ({ id: s.id, name: s.name, reviews: s.can.modules.review }))
			};
		}
		case 'list_reviews': {
			const args = v.parse(schemas.list_reviews, input);
			const { projects } = await listProjects(args.site_id);
			return {
				reviews: projects
					.filter((p) => args.include_archived || !p.archivedAt)
					.map((p) => ({
						id: p.id,
						name: p.name,
						kind: p.kind,
						address: p.kind === 'files' ? null : p.baseUrl,
						files: p.kind === 'files' ? p.files : undefined,
						round: p.round,
						openThreads: p.open,
						totalThreads: p.total,
						archived: !!p.archivedAt,
						createdAt: p.createdAt
					}))
			};
		}
		case 'list_threads': {
			const args = v.parse(schemas.list_threads, input);
			const project = await reviewOf(args.site_id, args.review_id);
			const me = getRequestEvent().locals.user?.id;
			const page = args.page?.toLowerCase();
			const matching = (
				await listThreads({ siteId: args.site_id, projectId: args.review_id })
			).filter(
				(t) =>
					(args.status === 'all' ||
						(args.status === 'unresolved' ? t.status !== 'resolved' : t.status === args.status)) &&
					(!page ||
						t.pagePath.toLowerCase().includes(page) ||
						!!t.pageTitle?.toLowerCase().includes(page)) &&
					(!args.assigned_to_me || t.assignee?.id === me)
			);
			const threads = matching.slice(args.offset, args.offset + args.limit);
			return {
				review: {
					id: project.id,
					name: project.name,
					kind: project.kind,
					address: project.baseUrl
				},
				total: matching.length,
				threads: threads.map((t) => summary(args.site_id, project, t)),
				...(args.offset + threads.length < matching.length
					? { nextOffset: args.offset + threads.length }
					: {})
			};
		}
		case 'get_thread': {
			const args = v.parse(schemas.get_thread, input);
			const project = await reviewOf(args.site_id, args.review_id);
			const t = findThread(
				await listThreads({ siteId: args.site_id, projectId: args.review_id }),
				args.thread
			);
			return {
				...summary(args.site_id, project, t),
				review: { id: project.id, name: project.name, kind: project.kind },
				pin: !t.anchor
					? null
					: t.pagePath.startsWith('/file/')
						? {
								filePage: filePage(t),
								/** Where on that page, as fractions of its width and height. */
								position: { x: t.anchor.offsetX, y: t.anchor.offsetY }
							}
						: {
								selector: t.anchor.selector,
								text: t.anchor.text,
								positionInElement: { x: t.anchor.offsetX, y: t.anchor.offsetY },
								positionOnPage: { x: t.anchor.pageX, y: t.anchor.pageY },
								viewport: { width: t.anchor.viewportWidth, height: t.anchor.viewportHeight },
								breakpoint: t.anchor.breakpoint,
								devicePixelRatio: t.anchor.devicePixelRatio,
								userAgent: t.anchor.userAgent
							},
				screenshotUrl: t.screenshotUrl,
				suggestion: t.suggestion ?? null,
				comments: t.comments.map((c) => ({
					id: c.id,
					author: c.author,
					guest: c.guest,
					internal: c.internal,
					body: c.body,
					createdAt: c.createdAt,
					attachments: c.attachments.map((a) => ({ name: a.name, type: a.type, url: a.url }))
				}))
			};
		}
		case 'reply_to_thread': {
			const args = v.parse(schemas.reply_to_thread, input);
			const project = await reviewOf(args.site_id, args.review_id);
			if (project.archivedAt) throw new ToolError('This review is archived.');
			const t = findThread(
				await listThreads({ siteId: args.site_id, projectId: args.review_id }),
				args.thread
			);
			await replyToThread({
				siteId: args.site_id,
				projectId: args.review_id,
				threadId: t.id,
				body: args.body,
				internal: args.internal
			});
			return { ok: true, thread: t.number, url: appUrl(args.site_id, project.id, t.id) };
		}
		case 'set_thread_status': {
			const args = v.parse(schemas.set_thread_status, input);
			const project = await reviewOf(args.site_id, args.review_id);
			if (project.archivedAt) throw new ToolError('This review is archived.');
			const t = findThread(
				await listThreads({ siteId: args.site_id, projectId: args.review_id }),
				args.thread
			);
			const ids = { siteId: args.site_id, projectId: args.review_id, threadId: t.id };
			if (args.comment) await replyToThread({ ...ids, body: args.comment });
			if (args.status !== t.status) await updateThread({ ...ids, status: args.status });
			return {
				ok: true,
				thread: t.number,
				status: args.status,
				previousStatus: t.status,
				url: appUrl(args.site_id, project.id, t.id)
			};
		}
	}
}

function describeError(error: unknown): string {
	if (error instanceof ToolError) return error.message;
	if (isHttpError(error)) return error.body.message;
	if (v.isValiError(error)) {
		return error.issues
			.map((i) => {
				const path = i.path?.map((p) => String(p.key)).join('.');
				if (path && i.received === 'undefined') return `${path} is required.`;
				return path ? `${path}: ${i.message}` : i.message;
			})
			.join('\n');
	}
	console.error(JSON.stringify({ event: 'mcp_tool_failed', error: String(error) }));
	return 'Something went wrong. Try again, or check the app.';
}

/** The MCP server for this request's person and token. */
export function reviewServer(): McpServer {
	const { locals } = getRequestEvent();
	const canWrite = locals.apiToken?.access === 'write';
	const tools = DEFINITIONS.filter((t) => canWrite || !t.write).map(
		({ write: _write, ...definition }) => definition
	);
	return {
		info: { name: 'hitchflow', title: `${locals.branding.productName} reviews`, version: '1.0.0' },
		instructions: [
			`${locals.branding.productName} holds review feedback: comments pinned to pages of websites and to images and PDFs.`,
			'Find feedback with list_sites, then list_reviews, then list_threads (unresolved by default).',
			'get_thread gives the page address, the CSS selector and text of the element the comment is pinned to, the viewport it was left in, a screenshot and any suggested text change.',
			canWrite
				? 'When you start on a thread, set_thread_status in_progress; when the change is done, set_thread_status resolved with a comment saying what changed. Ask questions with reply_to_thread.'
				: 'This token can only read; replies and status changes need a token with reply access.'
		].join(' '),
		tools,
		call: (name, args) => run(name as ToolName, args),
		describeError,
		unavailable: (name) =>
			DEFINITIONS.some((t) => t.name === name && t.write)
				? `${name} needs a token with “Read and reply” access. This one can only read.`
				: null
	};
}
