import { error } from '@sveltejs/kit';
import { dev } from '$app/env';
import { env } from 'cloudflare:workers';
import { asc, eq } from 'drizzle-orm';
import { decryptString, encryptString, newId, sha256 } from './crypto';
import type { Db } from './db';
import { schema } from './db';
import type { SessionUser } from './auth/session';
import { webflowTokenKey } from './secrets';
import { createWebflowClient, type Gate } from './webflow/client';
import type { WebflowRegion, WebflowSite } from './webflow/types';
import type { SiteSummary } from '#lib/types.js';

/** Scopes a token needs for each part of the app; shown when connecting a site. */
export const SCOPE_GROUPS = [
	{ scope: 'sites:read', unlocks: 'Site details, domains, publishing status', required: true },
	{ scope: 'sites:write', unlocks: 'Publishing the site, webhooks for live sync' },
	{ scope: 'cms:read', unlocks: 'Reading CMS collections and items' },
	{ scope: 'cms:write', unlocks: 'Editing, creating and publishing CMS items' },
	{ scope: 'pages:read', unlocks: 'Page list, SEO and Open Graph settings' },
	{ scope: 'pages:write', unlocks: 'Editing page SEO, Open Graph and slugs' },
	{ scope: 'assets:read', unlocks: 'Browsing the asset library' },
	{ scope: 'assets:write', unlocks: 'Uploading images and files' },
	{ scope: 'forms:read', unlocks: 'Form submissions inbox' },
	{ scope: 'forms:write', unlocks: 'Deleting submissions, editing hidden fields' },
	{ scope: 'comments:read', unlocks: 'Webflow comment threads in the review inbox' },
	{ scope: 'comments:write', unlocks: 'Replying to and resolving Webflow comments' },
	{ scope: 'components:read', unlocks: 'Components inside rich text' }
] as const;

export type { SiteSummary };

export function isAdmin(user: SessionUser | null): boolean {
	return user?.role === 'owner' || user?.role === 'admin';
}

export function requireAdmin(user: SessionUser | null): asserts user is SessionUser {
	if (!isAdmin(user)) error(403, 'Only owners and admins can do this.');
}

/** Sites the user can open: every site for admins, assigned sites for everyone else. */
export async function sitesForUser(db: Db, user: SessionUser): Promise<SiteSummary[]> {
	const columns = {
		id: schema.sites.id,
		webflowSiteId: schema.sites.webflowSiteId,
		name: schema.sites.name,
		shortName: schema.sites.shortName,
		previewUrl: schema.sites.previewUrl,
		region: schema.sites.region
	};
	if (isAdmin(user)) {
		const rows = await db.select(columns).from(schema.sites).orderBy(asc(schema.sites.name));
		return rows.map((r) => ({ ...r, role: 'admin' as const }));
	}
	return db
		.select({ ...columns, role: schema.siteMembers.role })
		.from(schema.siteMembers)
		.innerJoin(schema.sites, eq(schema.sites.id, schema.siteMembers.siteId))
		.where(eq(schema.siteMembers.userId, user.id))
		.orderBy(asc(schema.sites.name));
}

/** Local development can point the client at the mock API (tests/mock-webflow/server.ts). */
function baseUrlOverride(): string | undefined {
	return dev
		? (env as unknown as { WEBFLOW_API_BASE?: string }).WEBFLOW_API_BASE || undefined
		: undefined;
}

export function gateFor(fingerprint: string): Gate {
	const stub = env.WEBFLOW_GATE.get(env.WEBFLOW_GATE.idFromName(fingerprint)) as unknown as Gate;
	return {
		acquire: (priority, cost) => stub.acquire(priority, cost),
		report: (input) => stub.report(input)
	};
}

export async function clientForToken(token: string, region: WebflowRegion) {
	return createWebflowClient({
		token,
		region,
		baseUrl: baseUrlOverride(),
		gate: gateFor(await sha256(token))
	});
}

export async function clientForSite(
	site: Pick<schema.Site, 'tokenCiphertext' | 'tokenFingerprint' | 'region'>
) {
	const token = await decryptString(await webflowTokenKey(), site.tokenCiphertext);
	return createWebflowClient({
		token,
		region: site.region,
		baseUrl: baseUrlOverride(),
		gate: gateFor(site.tokenFingerprint)
	});
}

export interface TokenInspection {
	scopes: string[];
	rateLimit: number | null;
	sites: Pick<WebflowSite, 'id' | 'displayName' | 'shortName' | 'previewUrl' | 'workspaceId'>[];
}

export async function inspectToken(token: string, region: WebflowRegion): Promise<TokenInspection> {
	const client = await clientForToken(token, region);
	const info = await client.introspect();
	const sites = await client.listSites();
	return {
		scopes: info.authorization.scope.split(/[,\s]+/).filter(Boolean),
		rateLimit: info.authorization.rateLimit ?? null,
		sites: sites.map(({ id, displayName, shortName, previewUrl, workspaceId }) => ({
			id,
			displayName,
			shortName,
			previewUrl,
			workspaceId
		}))
	};
}

export async function connectSites(
	db: Db,
	user: SessionUser,
	input: { token: string; region: WebflowRegion; inspection: TokenInspection; siteIds: string[] }
) {
	const key = await webflowTokenKey();
	const fingerprint = await sha256(input.token);
	const chosen = input.inspection.sites.filter((s) => input.siteIds.includes(s.id));
	const rows = await Promise.all(
		chosen.map(async (s) => ({
			id: newId(),
			webflowSiteId: s.id,
			workspaceId: s.workspaceId ?? null,
			name: s.displayName,
			shortName: s.shortName ?? null,
			previewUrl: s.previewUrl ?? null,
			region: input.region,
			tokenCiphertext: await encryptString(key, input.token),
			tokenFingerprint: fingerprint,
			scopes: input.inspection.scopes,
			rateLimit: input.inspection.rateLimit,
			createdBy: user.id
		}))
	);
	for (const row of rows) {
		await db
			.insert(schema.sites)
			.values(row)
			.onConflictDoUpdate({
				target: schema.sites.webflowSiteId,
				set: {
					name: row.name,
					shortName: row.shortName,
					previewUrl: row.previewUrl,
					region: row.region,
					tokenCiphertext: row.tokenCiphertext,
					tokenFingerprint: row.tokenFingerprint,
					scopes: row.scopes,
					rateLimit: row.rateLimit,
					updatedAt: new Date()
				}
			});
		await db.insert(schema.auditLog).values({
			id: newId(),
			actorUserId: user.id,
			action: 'site.connect',
			target: row.webflowSiteId,
			data: { name: row.name, scopes: row.scopes }
		});
	}
	return rows.length;
}
