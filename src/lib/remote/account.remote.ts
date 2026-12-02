import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, eq, ne } from 'drizzle-orm';
import * as v from 'valibot';
import { schema } from '#lib/server/db/index.js';
import { requireUser } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { hashPassword, passwordProblem, verifyPassword } from '#lib/server/auth/password.js';
import { passwordPepper } from '#lib/server/secrets.js';
import { sha256 } from '#lib/server/crypto.js';
import { sessionCookieName } from '#lib/server/auth/session.js';
import { publish } from '#lib/server/realtime.js';
import { clear, hit, PASSWORD_CHECK } from '#lib/server/throttle.js';
import { topics } from '#lib/realtime/protocol.js';

export const getAccount = query(async () => {
	const user = requireUser();
	return { id: user.id, name: user.name, email: user.email, role: user.role };
});

export const updateName = command(
	v.pipe(v.string(), v.trim(), v.minLength(1, 'Enter your name.'), v.maxLength(100)),
	async (name) => {
		const user = requireUser();
		const { db } = getRequestEvent().locals;
		await db
			.update(schema.users)
			.set({ name, updatedAt: new Date() })
			.where(eq(schema.users.id, user.id));
		await publish('deployment', [topics.users], user.id);
		void getAccount().refresh();
	}
);

export const changePassword = command(
	v.object({ current: v.string(), next: v.string() }),
	async ({ current, next }) => {
		const user = requireUser();
		const event = getRequestEvent();
		const { db } = event.locals;
		const problem = passwordProblem(next);
		if (problem) error(400, problem);
		const pepper = await passwordPepper();
		const row = await db
			.select({ hash: schema.passwordCredentials.hash })
			.from(schema.passwordCredentials)
			.where(eq(schema.passwordCredentials.userId, user.id))
			.get();
		// People who joined with a passkey have no password yet and may set one.
		if (row) {
			// A signed-in session mustn't become a way to guess the password without limit.
			const key = PASSWORD_CHECK.key(user.id);
			const tries = await hit(db, key, PASSWORD_CHECK.windowMs);
			if (tries.count > PASSWORD_CHECK.max) {
				error(429, 'Too many attempts. Wait 15 minutes and try again.');
			}
			if (!(await verifyPassword(current, pepper, row.hash))) {
				error(400, 'Your current password is incorrect.');
			}
			await clear(db, key);
		}
		const hash = await hashPassword(next, pepper);
		const token = event.cookies.get(sessionCookieName(event.url));
		const keep = token ? await sha256(token) : '';
		await db.batch([
			db
				.insert(schema.passwordCredentials)
				.values({ userId: user.id, hash })
				.onConflictDoUpdate({
					target: schema.passwordCredentials.userId,
					set: { hash, updatedAt: new Date() }
				}),
			// Sign out every other session.
			db
				.delete(schema.sessions)
				.where(and(eq(schema.sessions.userId, user.id), ne(schema.sessions.id, keep)))
		]);
		await audit(db, { actorUserId: user.id, action: 'user.password', target: user.id });
	}
);
