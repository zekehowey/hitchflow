// Messages between the browser and the RealtimeHub Durable Object.
//
// A hub serves one scope: `deployment` (everyone signed in) or `site:<id>` (people with
// access to that site). The server never sends data over the socket, only which topics
// changed; the browser re-fetches those with remote functions, so every read still goes
// through the same permission checks.

export type Scope = 'deployment' | `site:${string}` | `review:${string}`;

export interface PresenceEntry {
	userId: string;
	name: string;
	color: string;
	/** Path the person is looking at, e.g. `/s/abc/people`. */
	location: string | null;
	/** What they are working on within the page, e.g. `item:123` or `field:title`. */
	focus: string | null;
}

export type ServerMessage =
	| { type: 'hello'; you: { userId: string; connectionId: string }; presence: PresenceEntry[] }
	| { type: 'presence'; presence: PresenceEntry[] }
	| { type: 'changed'; topics: string[]; by: string | null }
	/** The person's access changed: the client should refetch and reconnect. */
	| { type: 'access-changed' };

export type ClientMessage = { type: 'presence'; location: string | null; focus: string | null };

export const PING = 'ping';
export const PONG = 'pong';

/** Topic names. Site topics are published to that site's hub, the rest to `deployment`. */
export const topics = {
	sites: 'sites',
	branding: 'branding',
	users: 'users',
	invites: 'invites',
	audit: 'audit',
	siteMembers: (siteId: string) => `site:${siteId}:members`,
	roles: (siteId: string) => `site:${siteId}:roles`,
	approvals: (siteId: string) => `site:${siteId}:approvals`,
	publishing: (siteId: string) => `site:${siteId}:publishing`,
	/** Static pages' titles, slugs, SEO and schema markup. */
	pages: (siteId: string) => `site:${siteId}:pages`,
	/** The asset library (uploads, renames, deletions, folders). */
	assets: (siteId: string) => `site:${siteId}:assets`,
	/** Forms and their submissions. */
	forms: (siteId: string) => `site:${siteId}:forms`,
	/** The shop: products, stock levels and orders (Webflow Ecommerce). */
	shop: (siteId: string) => `site:${siteId}:shop`,
	/** One person's notifications (published on the deployment hub). */
	notifications: (userId: string) => `user:${userId}:notifications`,
	/** A review project's threads (published to its `review:<id>` hub). */
	reviewThreads: (projectId: string) => `review:${projectId}:threads`,
	/** A `files` review's images and PDFs. */
	reviewFiles: (projectId: string) => `review:${projectId}:files`,
	groups: 'groups',
	/** The site's outbound webhooks and their deliveries. */
	hooks: (siteId: string) => `site:${siteId}:hooks`,
	/** Enterprise SEO settings: redirects, robots.txt, llms.txt, well-known files, sitemap. */
	seo: (siteId: string) => `site:${siteId}:seo`,
	/** Who has access to the site in Webflow changed. */
	team: (siteId: string) => `site:${siteId}:team`,
	/** Page branches made, updated, merged, published or deleted; `…:<branchId>` for one of them. */
	branches: (siteId: string) => `site:${siteId}:branches`,
	branch: (siteId: string, branchId: string) => `site:${siteId}:branches:${branchId}`,
	/** Scripts added to the site and its pages through the Webflow app. */
	customCode: (siteId: string) => `site:${siteId}:custom-code`,
	/** Site settings: fonts, Google tags and Webflow webhooks. */
	settings: (siteId: string) => `site:${siteId}:settings`,
	/** The site's collections, their item counts and the sync status. */
	cms: (siteId: string) => `site:${siteId}:cms`,
	/** A collection's items; item changes publish `…:item:<id>` beneath it. */
	collection: (siteId: string, collectionId: string) => `site:${siteId}:collection:${collectionId}`,
	item: (siteId: string, collectionId: string, itemId: string) =>
		`site:${siteId}:collection:${collectionId}:item:${itemId}`
};

const COLORS = [
	'#e11d48',
	'#d97706',
	'#16a34a',
	'#0891b2',
	'#2563eb',
	'#7c3aed',
	'#c026d3',
	'#ea580c'
];

/** A stable color per person, for avatars and cursors. */
export function colorFor(userId: string): string {
	let h = 0;
	for (const ch of userId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
	return COLORS[h % COLORS.length];
}
