import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import adapter from '@sveltejs/adapter-cloudflare';
import { sveltekit } from '@sveltejs/kit/vite';
import { APP_CONFIG, PERSIST_DIR, writeDevConfigs } from './scripts/dev.mjs';
import routes from './src/worker/routes.json' with { type: 'json' };
import pkg from './package.json' with { type: 'json' };

export default defineConfig(({ command, mode }) => {
	const dev = command === 'serve' && mode !== 'test';
	if (dev) writeDevConfigs();

	return {
		// Which release this build is, and where releases come from (for the update notice).
		define: {
			__HITCHFLOW_VERSION__: JSON.stringify(pkg.version),
			__HITCHFLOW_UPSTREAM__: JSON.stringify(pkg.hitchflow.upstream)
		},
		plugins: [
			tailwindcss(),
			sveltekit({
				compilerOptions: {
					// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
					runes: ({ filename }) =>
						filename.split(/[/\\]/).includes('node_modules') ? undefined : true,
					// `await` in components, with <svelte:boundary> pending snippets for skeletons.
					experimental: { async: true }
				},
				// Data is loaded with remote functions (`*.remote.ts`), not `load`.
				experimental: { remoteFunctions: true },
				adapter: adapter(
					dev
						? {
								// In dev, Durable Objects and Workflows are served by the separate
								// `hitchflow-runtime` Worker that `pnpm dev` starts (scripts/dev.mjs).
								platformProxy: { configPath: APP_CONFIG, persist: { path: `${PERSIST_DIR}/v3` } }
							}
						: {}
				)
			})
		],
		server: {
			// Paths served by src/worker run in the sibling runtime Worker during dev
			// (WebSockets included); in production the Worker entry routes them.
			proxy: Object.fromEntries(
				routes.prefixes.map((prefix) => [prefix, { target: 'http://localhost:8790', ws: true }])
			)
		},
		test: {
			expect: { requireAssertions: true },
			projects: [
				{
					extends: './vite.config.ts',
					test: {
						name: 'server',
						environment: 'node',
						include: ['src/**/*.{test,spec}.{js,ts}', 'tests/unit/**/*.{test,spec}.{js,ts}'],
						exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
					}
				}
			]
		}
	};
});
