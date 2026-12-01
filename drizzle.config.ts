import { defineConfig } from 'drizzle-kit';

// Generates SQL migrations into ./migrations, which `wrangler d1 migrations apply` runs.
export default defineConfig({
	dialect: 'sqlite',
	schema: './src/lib/server/db/schema.ts',
	out: './migrations',
	migrations: { prefix: 'index' }
});
