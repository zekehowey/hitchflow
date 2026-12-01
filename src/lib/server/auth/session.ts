import type { Cookies } from '@sveltejs/kit';
import { and, eq, gt } from 'drizzle-orm';
import { randomToken, sha256 } from '../crypto';
import type { Db } from '../db';
import { schema } from '../db';

const IDLE_MS = 30 * 24 * 60 * 60 * 1000;
const ABSOLUTE_MS = 90 * 24 * 60 * 60 * 1000;
const TOUCH_INTERVAL_MS = 60 * 60 * 1000;

export type SessionUser = Pick<schema.User, 'id' | 'email' | 'name' | 'role'>;

/** `__Host-` cookies require HTTPS; local dev over http uses a plain name. */
export function sessionCookieName(url: URL): string {
	return url.protocol === 'https:' ? '__Host-hitchflow_session' : 'hitchflow_session';
}

export async function createSession(
	db: Db,
	cookies: Cookies,
	url: URL,
	userId: string,
	meta: { ip?: string | null; userAgent?: string | null }
) {
	const token = randomToken(32);
	const now = Date.now();
	await db.insert(schema.sessions).values({
		id: await sha256(token),
		userId,
		lastSeenAt: new Date(now),
		expiresAt: new Date(now + IDLE_MS),
		ip: meta.ip ?? null,
		userAgent: meta.userAgent?.slice(0, 300) ?? null
	});
	cookies.set(sessionCookieName(url), token, {
		path: '/',
		httpOnly: true,
		secure: url.protocol === 'https:',
		sameSite: 'lax',
		maxAge: IDLE_MS / 1000
	});
}

export async function validateSession(
	db: Db,
	cookies: Cookies,
	url: URL
): Promise<SessionUser | null> {
	const token = cookies.get(sessionCookieName(url));
	if (!token) return null;
	const id = await sha256(token);
	const now = Date.now();
	const row = await db
		.select({
			createdAt: schema.sessions.createdAt,
			lastSeenAt: schema.sessions.lastSeenAt,
			user: {
				id: schema.users.id,
				email: schema.users.email,
				name: schema.users.name,
				role: schema.users.role,
				disabledAt: schema.users.disabledAt
			}
		})
		.from(schema.sessions)
		.innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
		.where(and(eq(schema.sessions.id, id), gt(schema.sessions.expiresAt, new Date(now))))
		.get();

	if (!row || row.user.disabledAt || row.createdAt.getTime() + ABSOLUTE_MS < now) {
		cookies.delete(sessionCookieName(url), { path: '/' });
		return null;
	}
	if (now - row.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
		await db
			.update(schema.sessions)
			.set({ lastSeenAt: new Date(now), expiresAt: new Date(now + IDLE_MS) })
			.where(eq(schema.sessions.id, id));
	}
	const { disabledAt: _disabled, ...user } = row.user;
	return user;
}

export async function destroySession(db: Db, cookies: Cookies, url: URL) {
	const token = cookies.get(sessionCookieName(url));
	if (token) await db.delete(schema.sessions).where(eq(schema.sessions.id, await sha256(token)));
	cookies.delete(sessionCookieName(url), { path: '/' });
}
