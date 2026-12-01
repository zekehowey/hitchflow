import { eq } from 'drizzle-orm';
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

export async function hit(db: Db, key: string, windowMs: number, now = Date.now()) {
	const next = nextWindow(await read(db, key), now, windowMs);
	await db
		.insert(schema.rateLimits)
		.values({ key, count: next.count, resetAt: new Date(next.resetAt) })
		.onConflictDoUpdate({
			target: schema.rateLimits.key,
			set: { count: next.count, resetAt: new Date(next.resetAt) }
		});
	return next;
}

export async function limited(db: Db, key: string, max: number, now = Date.now()) {
	return isLimited(await read(db, key), now, max);
}

export async function clear(db: Db, key: string) {
	await db.delete(schema.rateLimits).where(eq(schema.rateLimits.key, key));
}

/** Sign-in limits: per account, and per address (to slow password spraying). */
export const SIGN_IN = {
	windowMs: 15 * 60 * 1000,
	maxPerEmail: 10,
	maxPerIp: 50,
	emailKey: (email: string) => `signin:email:${email.toLowerCase()}`,
	ipKey: (ip: string) => `signin:ip:${ip}`
};
