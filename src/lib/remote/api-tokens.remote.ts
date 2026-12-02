// Personal API tokens, for coding agents and other tools that connect to the MCP endpoint.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, desc, eq, isNull } from 'drizzle-orm';
import * as v from 'valibot';
import { schema } from '#lib/server/db/index.js';
import { requireUser } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { newId, sha256 } from '#lib/server/crypto.js';
import { sitesForUser } from '#lib/server/sites.js';
import { newApiToken } from '#lib/server/api-tokens.js';

const db = () => getRequestEvent().locals.db;
const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
/** Active tokens one person may hold. */
const MAX_TOKENS = 20;

export const myApiTokens = query(async () => {
	const user = requireUser();
	const t = schema.apiTokens;
	const [tokens, sites] = await Promise.all([
		db()
			.select({
				id: t.id,
				name: t.name,
				prefix: t.prefix,
				access: t.access,
				siteIds: t.siteIds,
				expiresAt: t.expiresAt,
				lastUsedAt: t.lastUsedAt,
				createdAt: t.createdAt
			})
			.from(t)
			.where(and(eq(t.userId, user.id), isNull(t.revokedAt)))
			.orderBy(desc(t.createdAt)),
		sitesForUser(db(), user)
	]);
	return {
		tokens: tokens.map((token) => ({
			...token,
			expiresAt: token.expiresAt?.toISOString() ?? null,
			lastUsedAt: token.lastUsedAt?.toISOString() ?? null,
			createdAt: token.createdAt.toISOString()
		})),
		sites: sites.map((s) => ({ id: s.id, name: s.name, review: s.can.modules.review }))
	};
});

/** Creates a token; the token itself is returned once and never shown again. */
export const createApiToken = command(
	v.object({
		name: v.pipe(v.string(), v.trim(), v.minLength(1, 'Give it a name.'), v.maxLength(80)),
		access: v.picklist(['read', 'write']),
		/** Only these sites; null for every site the person can open. */
		siteIds: v.nullable(
			v.pipe(v.array(Id), v.minLength(1, 'Pick at least one site.'), v.maxLength(100))
		),
		expiresInDays: v.nullable(v.picklist([7, 30, 90, 365]))
	}),
	async ({ name, access, siteIds, expiresInDays }) => {
		const user = requireUser();
		const t = schema.apiTokens;
		const active = await db()
			.select({ id: t.id })
			.from(t)
			.where(and(eq(t.userId, user.id), isNull(t.revokedAt)));
		if (active.length >= MAX_TOKENS) {
			error(400, `You can have ${MAX_TOKENS} tokens at once. Revoke one you no longer use.`);
		}
		if (siteIds) {
			const mine = new Set((await sitesForUser(db(), user)).map((s) => s.id));
			if (siteIds.some((id) => !mine.has(id))) error(400, 'You can only pick your own sites.');
		}
		const { token, prefix } = newApiToken();
		const id = newId();
		await db()
			.insert(t)
			.values({
				id,
				userId: user.id,
				name,
				tokenHash: await sha256(token),
				prefix,
				access,
				siteIds: siteIds ? [...new Set(siteIds)] : null,
				expiresAt: expiresInDays ? new Date(Date.now() + expiresInDays * 86_400_000) : null
			});
		await audit(db(), {
			actorUserId: user.id,
			action: 'api_token.create',
			target: id,
			data: { name, access, sites: siteIds?.length ?? 'all', expiresInDays }
		});
		void myApiTokens().refresh();
		return { id, token };
	}
);

/** Revokes one of your tokens; tools using it stop working at once. */
export const revokeApiToken = command(Id, async (id) => {
	const user = requireUser();
	const t = schema.apiTokens;
	const token = await db()
		.select({ id: t.id, name: t.name })
		.from(t)
		.where(and(eq(t.id, id), eq(t.userId, user.id), isNull(t.revokedAt)))
		.get();
	if (!token) error(404, 'Token not found.');
	await db().update(t).set({ revokedAt: new Date() }).where(eq(t.id, id));
	await audit(db(), {
		actorUserId: user.id,
		action: 'api_token.revoke',
		target: id,
		data: { name: token.name }
	});
	void myApiTokens().refresh();
});
