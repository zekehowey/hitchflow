import { eq } from 'drizzle-orm';
import { coerceBranding, DEFAULT_BRANDING, type Branding } from '#lib/branding.js';
import type { Db } from './db';
import { schema } from './db';

// Branding is read on every page render, so each isolate keeps it briefly. Saving clears this
// isolate's copy immediately; other isolates pick up the change within CACHE_MS.
const CACHE_MS = 15_000;
let cached: { value: Branding; at: number } | null = null;

export async function getBranding(db: Db): Promise<Branding> {
	if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
	try {
		const row = await db
			.select()
			.from(schema.settings)
			.where(eq(schema.settings.key, 'branding'))
			.get();
		const value = coerceBranding(row?.value);
		cached = { value, at: Date.now() };
		return value;
	} catch {
		// Not migrated yet: render with defaults so the setup screen still looks right.
		return DEFAULT_BRANDING;
	}
}

export async function saveBranding(db: Db, branding: Omit<Branding, 'updatedAt'>, userId: string) {
	const value: Branding = { ...branding, updatedAt: new Date().toISOString() };
	await db
		.insert(schema.settings)
		.values({ key: 'branding', value, updatedBy: userId })
		.onConflictDoUpdate({
			target: schema.settings.key,
			set: { value, updatedBy: userId, updatedAt: new Date() }
		});
	cached = { value, at: Date.now() };
	return value;
}
