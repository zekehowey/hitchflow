import { eq, sql } from 'drizzle-orm';
import type { Db } from './db/index.js';
import { schema } from './db/index.js';

export interface Window {
	count: number;
	resetAt: number;
}

/** Pure fixed-window step: the counter after one more hit at `now`. */
export function nextWindow(current: Window | null, now: number, windowMs: number): Window {
	if (!current || current.resetAt <= now) return { count: 1, resetAt: now + windowMs };
	return { count: current.count + 1, resetAt: current.resetAt };
}

export function isLimited(current: Window | null, now: number, max: number): boolean {
	return !!current && current.resetAt > now && current.count >= max;
}

async function read(db: Db, key: string): Promise<Window | null> {
	const row = await db.select().from(schema.rateLimits).where(eq(schema.rateLimits.key, key)).get();
	return row ? { count: row.count, resetAt: row.resetAt.getTime() } : null;
}

/**
 * Counts one more hit on a key and returns the window after it, in one statement, so requests
 * racing each other can't both read the same count.
 */
export async function hit(db: Db, key: string, windowMs: number, now = Date.now()) {
	const t = schema.rateLimits;
	const resetAt = now + windowMs;
	const expired = sql`${t.resetAt} <= ${now}`;
	const row = await db
		.insert(t)
		.values({ key, count: 1, resetAt: new Date(resetAt) })
		.onConflictDoUpdate({
			target: t.key,
			set: {
				count: sql`case when ${expired} then 1 else ${t.count} + 1 end`,
				resetAt: sql`case when ${expired} then ${resetAt} else ${t.resetAt} end`
			}
		})
		.returning({ count: t.count, resetAt: t.resetAt })
		.get();
	return { count: row.count, resetAt: row.resetAt.getTime() };
}

/** Takes back one hit (a sign-in that turned out fine shouldn't count against the address). */
export async function release(db: Db, key: string) {
	const t = schema.rateLimits;
	await db
		.update(t)
		.set({ count: sql`max(${t.count} - 1, 0)` })
		.where(eq(t.key, key));
}

export async function limited(db: Db, key: string, max: number, now = Date.now()) {
	return isLimited(await read(db, key), now, max);
}

export async function clear(db: Db, key: string) {
	await db.delete(schema.rateLimits).where(eq(schema.rateLimits.key, key));
}

/**
 * Sign-in limits. Per account and address: someone guessing from one place is stopped after a
 * few tries without locking the account for everyone else. Per account: guessing spread over
 * many addresses is slowed down too, at a level a person mistyping never reaches. Per address:
 * slows down trying many accounts (password spraying).
 */
export const SIGN_IN = {
	windowMs: 15 * 60 * 1000,
	maxPerEmailAndIp: 10,
	maxPerEmail: 100,
	maxPerIp: 50,
	/** Passkey sign-ins started (each stores a challenge). */
	maxPasskeyStarts: 100,
	emailKey: (email: string) => `signin:email:${email.toLowerCase()}`,
	emailIpKey: (email: string, ip: string) => `signin:email-ip:${email.toLowerCase()}:${ip}`,
	ipKey: (ip: string) => `signin:ip:${ip}`,
	passkeyStartKey: (ip: string) => `signin:passkey-start:${ip}`
};

/** Checking the current password before changing it: per person. */
export const PASSWORD_CHECK = {
	windowMs: 15 * 60 * 1000,
	max: 10,
	key: (userId: string) => `password-check:${userId}`
};
