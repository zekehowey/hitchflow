import { drizzle } from 'drizzle-orm/d1';
import { env } from 'cloudflare:workers';
import * as schema from './schema';

export { schema };

export function getDb(d1: D1Database = env.DB) {
	return drizzle(d1, { schema });
}

export type Db = ReturnType<typeof getDb>;

/** True once `wrangler d1 migrations apply` has created the schema. */
export async function isMigrated(d1: D1Database = env.DB): Promise<boolean> {
	try {
		const row = await d1
			.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'`)
			.first();
		return row != null;
	} catch {
		return false;
	}
}

type BatchItem = Parameters<Db['batch']>[0][number];

/** Runs statements atomically (D1 batches are transactions). No-op for an empty list. */
export async function runBatch(db: Db, statements: BatchItem[]) {
	if (statements.length === 0) return;
	await db.batch(statements as [BatchItem, ...BatchItem[]]);
}
