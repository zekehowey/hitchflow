// Webflow's own comment threads (left in the Designer), read and answered from here. Replies are
// posted with the site's token, so they are signed with the person's name in the text.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import * as v from 'valibot';
import { requireSite } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { WebflowApiError } from '#lib/server/webflow/client.js';

const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const ThreadId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}$/));

interface WebflowComment {
	id: string;
	commentId?: string;
	pageId?: string;
	url?: string;
	breakpoint?: string;
	content?: string;
	isResolved?: boolean;
	author?: { name?: string; email?: string };
	createdOn?: string;
	lastUpdated?: string;
}

async function requireComments(siteId: string) {
	const access = await requireSite(siteId);
	if (!access.policy.modules.review) error(403, 'Your role does not include reviews.');
	return { ...access, client: await clientForSite(access.site) };
}

/** A path for showing where a comment was left. */
function pathOf(url: string | undefined) {
	if (!url) return '/';
	try {
		return new URL(url).pathname || '/';
	} catch {
		return url;
	}
}

/** Webflow mentions arrive as [[userId]]: show them plainly. */
const readable = (content: string | undefined) =>
	(content ?? '').replace(/\[\[([^\]]+)\]\]/g, '@someone');

function explain(e: unknown): never {
	if (e instanceof WebflowApiError) {
		if (e.isAuthError) error(400, "Webflow rejected this site's token. Reconnect the site.");
		if (e.isForbidden) {
			error(
				403,
				"This site's Webflow token can't change comments. Reconnect it with the comments:write scope."
			);
		}
		if (e.status === 404) error(404, 'That comment is gone from Webflow.');
		if (e.status === 429) error(429, 'Webflow is busy for this site. Try again in a moment.');
		error(e.status >= 500 ? 502 : 400, `Webflow said: ${e.message}`);
	}
	throw e;
}

export const listWebflowComments = query(Id, async (siteId) => {
	const { site, client } = await requireComments(siteId);
	const all: WebflowComment[] = [];
	try {
		for (let offset = 0; offset < 500; offset += 100) {
			const page = await client.request<{ comments?: WebflowComment[] }>(
				'GET',
				`/sites/${encodeURIComponent(site.webflowSiteId)}/comments`,
				{ query: { limit: 100, offset } }
			);
			all.push(...(page.comments ?? []));
			if ((page.comments?.length ?? 0) < 100) break;
		}
	} catch (e) {
		if (e instanceof WebflowApiError && (e.isForbidden || e.status === 404)) {
			return { available: false as const, comments: [] };
		}
		explain(e);
	}
	return {
		available: true as const,
		comments: all
			.map((c) => ({
				id: c.id,
				path: pathOf(c.url),
				url: c.url ?? null,
				breakpoint: c.breakpoint ?? null,
				content: readable(c.content),
				resolved: !!c.isResolved,
				author: c.author?.name ?? 'Someone',
				createdOn: c.createdOn ?? null,
				lastUpdated: c.lastUpdated ?? c.createdOn ?? null
			}))
			.sort((a, b) => (b.lastUpdated ?? '').localeCompare(a.lastUpdated ?? ''))
	};
});

export const webflowCommentReplies = query(
	v.object({ siteId: Id, threadId: ThreadId }),
	async ({ siteId, threadId }) => {
		const { site, client } = await requireComments(siteId);
		try {
			const page = await client.request<{ comments?: WebflowComment[] }>(
				'GET',
				`/sites/${encodeURIComponent(site.webflowSiteId)}/comments/${encodeURIComponent(threadId)}/replies`,
				{ query: { limit: 100 } }
			);
			return (page.comments ?? []).map((r) => ({
				id: r.commentId ?? `${r.id}-${r.createdOn}`,
				content: readable(r.content),
				author: r.author?.name ?? 'Someone',
				createdOn: r.createdOn ?? null
			}));
		} catch (e) {
			explain(e);
		}
	}
);

export const replyToWebflowComment = command(
	v.object({
		siteId: Id,
		threadId: ThreadId,
		content: v.pipe(
			v.string(),
			v.trim(),
			v.minLength(1, 'Write something first.'),
			v.maxLength(1800)
		)
	}),
	async ({ siteId, threadId, content }) => {
		const { site, client, user } = await requireComments(siteId);
		const product = getRequestEvent().locals.branding.productName;
		try {
			await client.request(
				'POST',
				`/sites/${encodeURIComponent(site.webflowSiteId)}/comments/${encodeURIComponent(threadId)}/replies`,
				// Posted with the site's token: say who wrote it.
				{ body: { content: `${content}\n\n— ${user.name}, via ${product}`.slice(0, 2040) } }
			);
		} catch (e) {
			explain(e);
		}
		await audit(getRequestEvent().locals.db, {
			actorUserId: user.id,
			action: 'webflow.comment.reply',
			siteId,
			target: threadId
		});
		void webflowCommentReplies({ siteId, threadId }).refresh();
		void listWebflowComments(siteId).refresh();
	}
);

export const resolveWebflowComment = command(
	v.object({ siteId: Id, threadId: ThreadId, resolved: v.boolean() }),
	async ({ siteId, threadId, resolved }) => {
		const { site, client, user } = await requireComments(siteId);
		try {
			await client.request(
				'PATCH',
				`/sites/${encodeURIComponent(site.webflowSiteId)}/comments/${encodeURIComponent(threadId)}`,
				{ body: { resolved } }
			);
		} catch (e) {
			explain(e);
		}
		await audit(getRequestEvent().locals.db, {
			actorUserId: user.id,
			action: resolved ? 'webflow.comment.resolve' : 'webflow.comment.reopen',
			siteId,
			target: threadId
		});
		void listWebflowComments(siteId).refresh();
	}
);
