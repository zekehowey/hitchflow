import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import adapter from '@sveltejs/adapter-cloudflare';
import { sveltekit } from '@sveltejs/kit/vite';
import { APP_CONFIG, PERSIST_DIR, writeDevConfigs } from './scripts/dev.mjs';

export default defineConfig(({ command, mode }) => {
	const dev = command === 'serve' && mode !== 'test';
	if (dev) writeDevConfigs();

	return {
		plugins: [
			tailwindcss(),
			sveltekit({
				compilerOptions: {
					// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
					runes: ({ filename }) =>
						filename.split(/[/\\]/).includes('node_modules') ? undefined : true
				},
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
