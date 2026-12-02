// Sign-in hardening: counters that can't be raced, the session cookie per protocol, the first
// owner, and invites that never give more than their sender has when they're accepted.
import { and, eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../../src/lib/server/db/index';

vi.mock('../../src/lib/server/realtime', () => ({
	publish: async () => {},
	accessChanged: async () => {}
}));

const schema = await import('../../src/lib/server/db/schema');
const { clear, hit, limited, release } = await import('../../src/lib/server/throttle');
const { tokenFromCookieHeader } = await import('../../src/lib/server/auth/session');
const { createFirstOwner } = await import('../../src/lib/server/auth/first-owner');
const { completeInvite, createInvite, findInviteByToken, inviterAllows } =
	await import('../../src/lib/server/invites');
const fixture = await import('./cms-fixture');
const { SITE } = fixture;
/** The fixture's database, typed as the app's (D1) one. */
const database = () => ({ db: fixture.database().db as unknown as Db });

describe('sign-in counters', () => {
	it('counts every hit, resets after the window and gives one back on release', async () => {
		const { db } = database();
		const counts = await Promise.all(Array.from({ length: 12 }, () => hit(db, 'k', 1000, 0)));
		expect(counts.map((c) => c.count).sort((a, b) => a - b)).toEqual(
			Array.from({ length: 12 }, (_, i) => i + 1)
		);
		expect(await limited(db, 'k', 12, 500)).toBe(true);
		await release(db, 'k');
		expect(await limited(db, 'k', 12, 500)).toBe(false);
		expect((await hit(db, 'k', 1000, 999)).count).toBe(12);
		// A hit after the window starts a new one.
		expect(await hit(db, 'k', 1000, 1000)).toEqual({ count: 1, resetAt: 2000 });
		await clear(db, 'k');
		expect(await limited(db, 'k', 1, 1500)).toBe(false);
		await release(db, 'missing');
		for (let i = 0; i < 3; i++) await release(db, 'k2');
		await hit(db, 'k2', 1000, 0);
		await release(db, 'k2');
		await release(db, 'k2');
		expect((await hit(db, 'k2', 1000, 1)).count).toBe(1);
	});
});

describe('session cookie', () => {
	const https = new URL('https://app.test/');
	const http = new URL('http://localhost:5173/');

	it('reads only the name the protocol uses', () => {
		expect(tokenFromCookieHeader('__Host-hitchflow_session=abc', https)).toBe('abc');
		expect(tokenFromCookieHeader('hitchflow_session=abc', https)).toBeNull();
		expect(tokenFromCookieHeader('hitchflow_session=abc', http)).toBe('abc');
		expect(tokenFromCookieHeader('__Host-hitchflow_session=abc', http)).toBeNull();
		expect(
			tokenFromCookieHeader('a=1; hitchflow_session=x; __Host-hitchflow_session=y%3D', https)
		).toBe('y=');
	});

	it('ignores empty and badly encoded values', () => {
		expect(tokenFromCookieHeader(null, https)).toBeNull();
		expect(tokenFromCookieHeader('__Host-hitchflow_session=', https)).toBeNull();
		expect(tokenFromCookieHeader('__Host-hitchflow_session=%E0%A4%A', https)).toBeNull();
	});
});

describe('first owner', () => {
	it('is created once; a second setup adds nothing', async () => {
		const { db } = database();
		const first = { id: 'owner-1', email: 'a@example.com', name: 'A', hash: 'h1' };
		const second = { id: 'owner-2', email: 'b@example.com', name: 'B', hash: 'h2' };
		expect(await createFirstOwner(db, first)).toBe(true);
		expect(await createFirstOwner(db, second)).toBe(false);
		const users = await db.select().from(schema.users);
		expect(users.map((u) => [u.id, u.role])).toEqual([['owner-1', 'owner']]);
		const credentials = await db.select().from(schema.passwordCredentials);
		expect(credentials.map((c) => c.userId)).toEqual(['owner-1']);
		const setups = await db
			.select()
			.from(schema.auditLog)
			.where(eq(schema.auditLog.action, 'deployment.setup'));
		expect(setups).toHaveLength(1);
	});
});

describe('invites', () => {
	async function world() {
		const db = (await fixture.connected()).db as unknown as Db;
		const user = (id: string, role: 'owner' | 'admin' | 'member') =>
			db.insert(schema.users).values({ id, email: `${id}@example.com`, name: id, role });
		await user('owner', 'owner');
		await user('manager', 'member');
		await user('editor', 'member');
		await db.insert(schema.siteMembers).values([
			{ siteId: SITE, userId: 'manager', role: 'manager' },
			{ siteId: SITE, userId: 'editor', role: 'editor' }
		]);
		const invite = async (
			invitedBy: string,
			role: 'admin' | 'member',
			siteRole: 'manager' | 'editor' | 'viewer' = 'editor',
			email = `new-${Math.random()}@example.com`
		) => {
			const { token } = await createInvite(db, {
				email,
				role,
				sites: role === 'admin' ? [] : [{ siteId: SITE, role: siteRole }],
				invitedBy
			});
			return (await findInviteByToken(db, token))!;
		};
		const newUser = (id: string, email: string) =>
			db.insert(schema.users).values({ id, email, name: id, role: 'member' });
		return { db, invite, newUser };
	}

	it('give only what their sender may still give', async () => {
		const { db, invite } = await world();
		const fromOwner = await invite('owner', 'admin');
		const fromManager = await invite('manager', 'member', 'manager');
		const fromEditor = await invite('editor', 'member', 'viewer');
		expect(await inviterAllows(db, fromOwner)).toBe(true);
		expect(await inviterAllows(db, fromManager)).toBe(true);
		// Editors don't manage people, so their invite (however it was made) gives nothing.
		expect(await inviterAllows(db, fromEditor)).toBe(false);

		await db.update(schema.users).set({ role: 'member' }).where(eq(schema.users.id, 'owner'));
		expect(await inviterAllows(db, fromOwner)).toBe(false);

		await db
			.update(schema.siteMembers)
			.set({ role: 'editor' })
			.where(and(eq(schema.siteMembers.userId, 'manager'), eq(schema.siteMembers.siteId, SITE)));
		expect(await inviterAllows(db, fromManager)).toBe(false);

		await db
			.update(schema.siteMembers)
			.set({ role: 'manager' })
			.where(eq(schema.siteMembers.userId, 'manager'));
		expect(await inviterAllows(db, fromManager)).toBe(true);
		await db
			.update(schema.users)
			.set({ disabledAt: new Date() })
			.where(eq(schema.users.id, 'manager'));
		expect(await inviterAllows(db, fromManager)).toBe(false);

		await db.delete(schema.users).where(eq(schema.users.id, 'manager'));
		const gone = (await db
			.select()
			.from(schema.invites)
			.where(eq(schema.invites.id, fromManager.id))
			.get())!;
		expect(gone.invitedBy).toBeNull();
		expect(await inviterAllows(db, gone)).toBe(false);
	});

	it('are used once, even when two acceptances race', async () => {
		const { db, invite, newUser } = await world();
		const inv = await invite('manager', 'member', 'editor', 'pat@example.com');
		await newUser('pat', 'pat@example.com');
		const results = await Promise.all([
			completeInvite(db, inv, 'pat'),
			completeInvite(db, inv, 'pat')
		]);
		expect(results.filter(Boolean)).toHaveLength(1);
		const row = (await db
			.select()
			.from(schema.invites)
			.where(eq(schema.invites.id, inv.id))
			.get())!;
		expect(row.acceptedBy).toBe('pat');
		const member = await db
			.select()
			.from(schema.siteMembers)
			.where(eq(schema.siteMembers.userId, 'pat'))
			.get();
		expect(member?.role).toBe('editor');
		expect(await completeInvite(db, inv, 'pat')).toBe(false);
	});

	it('refuse when the sender may no longer give the role, changing nothing', async () => {
		const { db, invite, newUser } = await world();
		const inv = await invite('manager', 'member', 'manager', 'sam@example.com');
		await newUser('sam', 'sam@example.com');
		await db
			.update(schema.siteMembers)
			.set({ role: 'author' })
			.where(eq(schema.siteMembers.userId, 'manager'));
		expect(await completeInvite(db, inv, 'sam')).toBe(false);
		const row = (await db
			.select()
			.from(schema.invites)
			.where(eq(schema.invites.id, inv.id))
			.get())!;
		expect(row.acceptedAt).toBeNull();
		expect(
			await db.select().from(schema.siteMembers).where(eq(schema.siteMembers.userId, 'sam'))
		).toEqual([]);
	});

	it('stay usable when accepting fails part way', async () => {
		const { db, invite } = await world();
		const inv = await invite('owner', 'member', 'editor', 'kim@example.com');
		// The new account clashes with an existing email, so the whole acceptance is undone.
		await expect(
			completeInvite(db, inv, 'kim', [
				db
					.insert(schema.users)
					.values({ id: 'kim', email: 'editor@example.com', name: 'Kim', role: 'member' })
			])
		).rejects.toThrow();
		const row = (await db
			.select()
			.from(schema.invites)
			.where(eq(schema.invites.id, inv.id))
			.get())!;
		expect(row.acceptedAt).toBeNull();
		expect(
			await completeInvite(db, inv, 'kim', [
				db
					.insert(schema.users)
					.values({ id: 'kim', email: 'kim@example.com', name: 'Kim', role: 'member' })
			])
		).toBe(true);
	});

	it('refuse once revoked or expired', async () => {
		const { db, invite, newUser } = await world();
		await newUser('lee', 'lee@example.com');
		const revoked = await invite('owner', 'member', 'editor', 'lee@example.com');
		await db
			.update(schema.invites)
			.set({ revokedAt: new Date() })
			.where(eq(schema.invites.id, revoked.id));
		expect(await completeInvite(db, revoked, 'lee')).toBe(false);
		const expired = await invite('owner', 'member', 'editor', 'lee@example.com');
		await db
			.update(schema.invites)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(schema.invites.id, expired.id));
		expect(await completeInvite(db, expired, 'lee')).toBe(false);
	});
});
