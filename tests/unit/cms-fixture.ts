// Shared setup for CMS tests: the mock Webflow API with its fixture CMS, a Webflow client, and
// a real SQLite database (node:sqlite behind Drizzle's proxy driver) with D1's migrations.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { drizzle } from 'drizzle-orm/sqlite-proxy';
import { SQLiteRaw } from 'drizzle-orm/sqlite-core/query-builders/raw';
import * as schema from '../../src/lib/server/db/schema';
import { finishCollection, syncCollections, syncItemsPage } from '../../src/lib/server/cms/sync';
import { createWebflowClient } from '../../src/lib/server/webflow/client';
import { buildMockCms } from '../mock-webflow/cms';
import { createMockWebflow } from '../mock-webflow/mock';

export const WF_SITE = '6407f0b1a6d5cba5bd2a1e83';
export const SITE = 'site_local_1';

const MIGRATIONS = path.resolve(import.meta.dirname, '../../migrations');
export const migrationFiles = () =>
	fs
		.readdirSync(MIGRATIONS)
		.filter((f) => f.endsWith('.sql'))
		.sort();

export function migrate(sqlite: DatabaseSync, files: string[]) {
	for (const file of files) {
		for (const statement of fs
			.readFileSync(path.join(MIGRATIONS, file), 'utf8')
			.split('--> statement-breakpoint')) {
			if (statement.trim()) sqlite.exec(statement);
		}
	}
}

/** A database with every migration applied, or only those before `stopBefore`. */
export function database(stopBefore?: string) {
	const sqlite = new DatabaseSync(':memory:');
	sqlite.exec('PRAGMA foreign_keys = ON');
	migrate(
		sqlite,
		migrationFiles().filter((f) => !stopBefore || f < stopBefore)
	);
	const run = (sql: string, params: unknown[], method: string) => {
		const statement = sqlite.prepare(sql);
		statement.setReturnArrays(true);
		const args = params as (string | number | null)[];
		if (method === 'run') {
			statement.run(...args);
			return { rows: [] };
		}
		if (method === 'get')
			return { rows: (statement.get(...args) ?? undefined) as unknown as unknown[] };
		return { rows: statement.all(...args) as unknown[] };
	};
	const db = drizzle(
		async (sql, params, method) => run(sql, params, method),
		// Batches run in one transaction, as D1 does.
		async (queries) => {
			sqlite.exec('BEGIN');
			try {
				const results = queries.map((q) => run(q.sql, q.params, q.method));
				sqlite.exec('COMMIT');
				return results;
			} catch (e) {
				sqlite.exec('ROLLBACK');
				throw e;
			}
		},
		{ schema }
	);
	// D1 can't batch raw SQL that has parameters (`db.run(sql`…${x}`)`): it fails at run time, while
	// this proxy would accept it. Refuse it here too, so tests catch it.
	const batch = db.batch.bind(db);
	const guarded: typeof db.batch = (queries) => {
		for (const q of queries) {
			if (q instanceof SQLiteRaw && q.getQuery().params.length > 0) {
				throw new TypeError('D1 batches cannot take raw SQL with parameters: use a query builder.');
			}
		}
		return batch(queries);
	};
	db.batch = guarded;
	return { sqlite, db: db as unknown as Parameters<typeof syncCollections>[0] };
}

function setup() {
	const cms = buildMockCms([WF_SITE]);
	const mock = createMockWebflow({
		cms,
		sites: [{ id: WF_SITE, displayName: 'Acme' }],
		tokens: {
			t: {
				scopes: [
					'sites:read',
					'cms:read',
					'cms:write',
					'assets:read',
					'assets:write',
					'forms:read',
					'forms:write',
					'pages:read',
					'pages:write',
					'components:read',
					'components:write'
				],
				siteIds: [WF_SITE],
				rateLimit: 10_000
			}
		}
	});
	const client = createWebflowClient({
		token: 't',
		baseUrl: 'https://mock.webflow.test/v2',
		fetch: mock.fetch as typeof fetch,
		gate: { acquire: () => ({ ok: true as const, retryInMs: 0 }), report: () => {} }
	});
	const { sqlite, db } = database();
	return { cms, mock, client, sqlite, db };
}

export async function connected() {
	const ctx = setup();
	await ctx.db.insert(schema.sites).values({
		id: SITE,
		webflowSiteId: WF_SITE,
		name: 'Acme',
		tokenCiphertext: 'x',
		tokenFingerprint: 'h',
		scopes: []
	});
	return ctx;
}

export async function fullSync({ db, client }: Awaited<ReturnType<typeof connected>>) {
	const startedAt = new Date();
	const ids = await syncCollections(db, client, SITE, WF_SITE);
	for (const id of ids) {
		let offset: number | null = 0;
		while (offset !== null)
			offset = (await syncItemsPage(db, client, SITE, id, offset, startedAt)).next;
		await finishCollection(db, id, startedAt);
	}
	return ids;
}
