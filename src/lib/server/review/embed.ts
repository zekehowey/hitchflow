// The embed panel (/r/<token>/embed) is framed by the live site under review, and only by it:
// its Content-Security-Policy names the project's hosts. Anything else may not frame it.
import { eq } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { schema } from '../db';
import { sha256 } from '../crypto';
import { EMBED_PARAM } from '../../review/embed-script';

const EMBED_PATH = /^\/r\/([A-Za-z0-9_-]{10,200})\/embed\/?$/;

/** The share link token when the path is an embed panel. */
export const embedToken = (pathname: string) => EMBED_PATH.exec(pathname)?.[1] ?? null;

const HOST = /^[a-z0-9.-]+(:\d{1,5})?$/i;

/** The frame-ancestors directive for an embed panel: the project's hosts, or nobody. */
export async function embedFrameAncestors(
	db: DrizzleD1Database<typeof schema>,
	token: string
): Promise<string> {
	const row = await db
		.select({ hosts: schema.reviewProjects.hosts })
		.from(schema.reviewLinks)
		.innerJoin(schema.reviewProjects, eq(schema.reviewProjects.id, schema.reviewLinks.projectId))
		.where(eq(schema.reviewLinks.tokenHash, await sha256(token)))
		.get();
	// Hosts without a scheme match the app's own scheme (and http → https): exactly the site.
	const hosts = (row?.hosts ?? []).filter((h) => HOST.test(h));
	return hosts.length ? `frame-ancestors ${hosts.join(' ')}` : "frame-ancestors 'none'";
}

/** The address that starts a review on the live site: the page with ?hf_review=<token>. */
export function embedUrl(pageUrl: string, token: string) {
	const url = new URL(pageUrl);
	url.searchParams.set(EMBED_PARAM, token);
	return url.href;
}
