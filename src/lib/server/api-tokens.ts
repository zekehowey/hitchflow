// Personal API tokens. They work only on the MCP endpoint (/api/mcp), as their person, with that
// person's permissions on each site, narrowed by the token's own access and site list.
import { eq } from 'drizzle-orm';
import type { Db } from './db/index.js';
import { schema } from './db/index.js';
import { randomToken, sha256 } from './crypto.js';
import { hit } from './throttle.js';
import type { SessionUser } from './auth/session.js';

export const TOKEN_PREFIX = 'hfp_';
/** Requests per token per minute. */
export const TOKEN_RATE = { max: 120, windowMs: 60_000 };

export interface TokenAccess {
	id: string;
	access: 'read' | 'write';
	/** Only these sites; null for every site the person can open. */
	siteIds: string[] | null;
}

export function newApiToken() {
	const token = `${TOKEN_PREFIX}${randomToken(32)}`;
	return { token, prefix: token.slice(0, TOKEN_PREFIX.length + 6) };
}

/** The bearer token of a request, when it looks like one of ours. */
export function bearerToken(request: Request): string | null {
	const header = request.headers.get('authorization') ?? '';
	const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
	const token = match?.[1];
	return token?.startsWith(TOKEN_PREFIX) && token.length < 200 ? token : null;
}

export type TokenCheck =
	| { ok: true; user: SessionUser; token: TokenAccess }
	| { ok: false; status: 401 | 429; message: string };

/** Checks a token: known, not revoked or expired, its person active, and under the rate limit. */
export async function authenticateToken(
	db: Db,
	raw: string,
	now = Date.now()
): Promise<TokenCheck> {
	const row = await db
		.select({
			id: schema.apiTokens.id,
			access: schema.apiTokens.access,
			siteIds: schema.apiTokens.siteIds,
			expiresAt: schema.apiTokens.expiresAt,
			revokedAt: schema.apiTokens.revokedAt,
			lastUsedAt: schema.apiTokens.lastUsedAt,
			userId: schema.users.id,
			email: schema.users.email,
			name: schema.users.name,
			role: schema.users.role,
			disabledAt: schema.users.disabledAt
		})
		.from(schema.apiTokens)
		.innerJoin(schema.users, eq(schema.users.id, schema.apiTokens.userId))
		.where(eq(schema.apiTokens.tokenHash, await sha256(raw)))
		.get();
	const invalid = { ok: false, status: 401, message: 'This API token is not valid.' } as const;
	if (!row || row.revokedAt || row.disabledAt) return invalid;
	if (row.expiresAt && row.expiresAt.getTime() <= now) {
		return { ok: false, status: 401, message: 'This API token has expired.' };
	}
	const window = await hit(db, `api-token:${row.id}`, TOKEN_RATE.windowMs, now);
	if (window.count > TOKEN_RATE.max) {
		return { ok: false, status: 429, message: 'Too many requests. Wait a minute.' };
	}
	// "Last used" to the nearest few minutes, without a write on every request.
	if (!row.lastUsedAt || now - row.lastUsedAt.getTime() > 5 * 60_000) {
		await db
			.update(schema.apiTokens)
			.set({ lastUsedAt: new Date(now) })
			.where(eq(schema.apiTokens.id, row.id));
	}
	return {
		ok: true,
		user: { id: row.userId, email: row.email, name: row.name, role: row.role },
		token: { id: row.id, access: row.access, siteIds: row.siteIds ?? null }
	};
}
