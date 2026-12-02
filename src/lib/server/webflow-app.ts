// The optional Webflow app: its credentials (one per region), the authorizations people grant it
// in Webflow, and which connected sites each one reaches. Only an app's token can manage a site's
// custom code, so sites without one simply don't offer it.
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { decryptString, encryptString, newId, sha256 } from './crypto';
import { schema, type Db } from './db/index';
import { webflowAppSecretKey, webflowTokenKey } from './secrets';
import { clientForGrant, clientForToken } from './webflow/access';
import { revokeToken } from './webflow/oauth';
import type { WebflowRegion } from './webflow/types';

export interface AppCredentials {
	region: WebflowRegion;
	clientId: string;
	clientSecret: string;
}

export async function appCredentials(
	db: Db,
	region: WebflowRegion
): Promise<AppCredentials | null> {
	const row = await db
		.select()
		.from(schema.webflowApps)
		.where(eq(schema.webflowApps.region, region))
		.get();
	if (!row) return null;
	return {
		region,
		clientId: row.clientId,
		clientSecret: await decryptString(await webflowAppSecretKey(), row.secretCiphertext)
	};
}

/** Saves the app's client id and secret; without a new secret, the stored one is kept. */
export async function saveAppCredentials(
	db: Db,
	userId: string,
	input: { region: WebflowRegion; clientId: string; clientSecret: string | null }
): Promise<{ changedApp: boolean }> {
	const before = await db
		.select()
		.from(schema.webflowApps)
		.where(eq(schema.webflowApps.region, input.region))
		.get();
	const secretCiphertext = input.clientSecret
		? await encryptString(await webflowAppSecretKey(), input.clientSecret)
		: before?.secretCiphertext;
	if (!secretCiphertext) throw new Error('Paste the client secret too.');
	await db
		.insert(schema.webflowApps)
		.values({ region: input.region, clientId: input.clientId, secretCiphertext, updatedBy: userId })
		.onConflictDoUpdate({
			target: schema.webflowApps.region,
			set: { clientId: input.clientId, secretCiphertext, updatedBy: userId, updatedAt: new Date() }
		});
	return { changedApp: !!before && before.clientId !== input.clientId };
}

/** Revokes a grant's token in Webflow (when the app's credentials allow), then forgets it. */
async function dropGrants(db: Db, grants: schema.WebflowAppGrant[]) {
	let revoked = 0;
	for (const grant of grants) {
		const app = await appCredentials(db, grant.region).catch(() => null);
		if (app && app.clientId === grant.clientId) {
			try {
				const token = await decryptString(await webflowTokenKey(), grant.tokenCiphertext);
				await revokeToken({ ...app, token });
				revoked++;
			} catch {
				// Already revoked in Webflow, or Webflow is unreachable: forget it here anyway.
			}
		}
		await db
			.update(schema.sites)
			.set({ appGrantId: null })
			.where(eq(schema.sites.appGrantId, grant.id));
		await db.delete(schema.webflowAppGrants).where(eq(schema.webflowAppGrants.id, grant.id));
	}
	return revoked;
}

/** Removes the app of a region: its authorizations are revoked and forgotten. */
export async function removeApp(db: Db, region: WebflowRegion) {
	const grants = await db
		.select()
		.from(schema.webflowAppGrants)
		.where(eq(schema.webflowAppGrants.region, region));
	await dropGrants(db, grants);
	await db.delete(schema.webflowApps).where(eq(schema.webflowApps.region, region));
	return { grants: grants.length };
}

export async function disconnectGrant(db: Db, grantId: string) {
	const grant = await db
		.select()
		.from(schema.webflowAppGrants)
		.where(eq(schema.webflowAppGrants.id, grantId))
		.get();
	if (!grant) return null;
	await dropGrants(db, [grant]);
	return grant;
}

/** Points connected sites without an authorization at the newest one that reaches them. */
export async function linkAppGrants(db: Db) {
	const unlinked = await db
		.select({
			id: schema.sites.id,
			webflowSiteId: schema.sites.webflowSiteId,
			region: schema.sites.region
		})
		.from(schema.sites)
		.where(isNull(schema.sites.appGrantId));
	if (!unlinked.length) return;
	const grants = await db
		.select({
			id: schema.webflowAppGrants.id,
			region: schema.webflowAppGrants.region,
			webflowSiteIds: schema.webflowAppGrants.webflowSiteIds
		})
		.from(schema.webflowAppGrants)
		.orderBy(desc(schema.webflowAppGrants.createdAt));
	for (const site of unlinked) {
		const grant = grants.find(
			(g) => g.region === site.region && g.webflowSiteIds.includes(site.webflowSiteId)
		);
		if (grant) {
			await db
				.update(schema.sites)
				.set({ appGrantId: grant.id })
				.where(eq(schema.sites.id, site.id));
		}
	}
}

/**
 * Keeps a token Webflow sent after someone approved the app: reads what it reaches and who
 * approved it, points those sites at it, and drops authorizations no site uses any more.
 */
export async function storeGrant(
	db: Db,
	userId: string,
	input: { region: WebflowRegion; clientId: string; token: string }
) {
	const client = await clientForToken(input.token, input.region);
	const info = await client.introspect();
	const scopes = info.authorization.scope.split(/[,\s]+/).filter(Boolean);
	// Approving a whole workspace lists no sites here: ask for the sites the token reaches.
	const listed = await client.listSites().catch(() => []);
	const webflowSiteIds = [
		...new Set([...(info.authorization.authorizedTo.siteIds ?? []), ...listed.map((s) => s.id)])
	].map(String);
	const who = await client
		.request<{ id: string; email?: string; firstName?: string; lastName?: string }>(
			'GET',
			'/token/authorized_by'
		)
		.catch(() => null);
	const authorizedBy = who
		? {
				id: who.id,
				email: who.email ?? null,
				name: [who.firstName, who.lastName].filter(Boolean).join(' ') || null
			}
		: null;
	const fingerprint = await sha256(input.token);
	const existing = await db
		.select({ id: schema.webflowAppGrants.id })
		.from(schema.webflowAppGrants)
		.where(eq(schema.webflowAppGrants.tokenFingerprint, fingerprint))
		.get();
	const id = existing?.id ?? newId();
	const values = {
		region: input.region,
		clientId: input.clientId,
		tokenCiphertext: await encryptString(await webflowTokenKey(), input.token),
		tokenFingerprint: fingerprint,
		scopes,
		webflowSiteIds,
		appName: info.application?.displayName ?? null,
		authorizedBy
	};
	if (existing) {
		await db
			.update(schema.webflowAppGrants)
			.set({ ...values, updatedAt: new Date() })
			.where(eq(schema.webflowAppGrants.id, id));
	} else {
		await db.insert(schema.webflowAppGrants).values({ id, ...values, createdBy: userId });
	}
	const reached = webflowSiteIds.length
		? await db
				.select({ id: schema.sites.id, name: schema.sites.name })
				.from(schema.sites)
				.where(
					and(
						inArray(schema.sites.webflowSiteId, webflowSiteIds),
						eq(schema.sites.region, input.region)
					)
				)
		: [];
	if (reached.length) {
		await db
			.update(schema.sites)
			.set({ appGrantId: id })
			.where(
				inArray(
					schema.sites.id,
					reached.map((s) => s.id)
				)
			);
	}
	// Older authorizations no connected site points at any more are revoked and forgotten.
	const used = await db
		.selectDistinct({ id: schema.sites.appGrantId })
		.from(schema.sites)
		.where(eq(schema.sites.region, input.region));
	const keep = new Set(used.map((u) => u.id).filter(Boolean));
	keep.add(id);
	const stale = (
		await db
			.select()
			.from(schema.webflowAppGrants)
			.where(eq(schema.webflowAppGrants.region, input.region))
	).filter((g) => !keep.has(g.id));
	await dropGrants(db, stale);
	return {
		id,
		appName: values.appName,
		authorizedBy,
		missingScopes: ['custom_code:read', 'custom_code:write'].filter((s) => !scopes.includes(s)),
		sites: reached,
		elsewhere: webflowSiteIds.length - reached.length
	};
}

/** The app's client for a site, or null when no authorization reaches it. */
export async function appClientForSite(db: Db, site: Pick<schema.Site, 'appGrantId'>) {
	if (!site.appGrantId) return null;
	const grant = await db
		.select()
		.from(schema.webflowAppGrants)
		.where(eq(schema.webflowAppGrants.id, site.appGrantId))
		.get();
	if (!grant) return null;
	return { grant, client: await clientForGrant(grant) };
}
