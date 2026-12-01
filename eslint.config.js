import prettier from 'eslint-config-prettier';
import path from 'node:path';
import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';
import { defineConfig, includeIgnoreFile } from 'eslint/config';
import globals from 'globals';
import ts from 'typescript-eslint';

const gitignorePath = path.resolve(import.meta.dirname, '.gitignore');

export default defineConfig(
	includeIgnoreFile(gitignorePath),
	{
		// Vendored from shadcn-svelte and generated files: linted upstream / not hand-written.
		ignores: [
			'src/lib/components/ui/**',
			'src/lib/theme/upstream/**',
			'src/lib/icons/sets/**',
			'src/lib/icons/names.ts',
			'src/lib/theme/assets.ts',
			'worker-configuration.d.ts',
			// Throwaway experiments, kept for reference (see spikes/README.md).
			'spikes/**'
		]
	},
	js.configs.recommended,
	ts.configs.recommendedTypeChecked,
	svelte.configs.recommended,
	prettier,
	svelte.configs.prettier,
	{
		languageOptions: {
			parserOptions: { projectService: true },
			globals: { ...globals.browser, ...globals.node }
		},
		rules: {
			// typescript-eslint strongly recommend that you do not use the no-undef lint rule on TypeScript projects.
			// see: https://typescript-eslint.io/troubleshooting/faqs/eslint/#i-get-errors-from-the-no-undef-rule-about-global-variables-not-being-defined-even-though-there-are-no-typescript-errors
			'no-undef': 'off'
		}
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
		languageOptions: {
			parserOptions: {
				projectService: true,
				extraFileExtensions: ['.svelte'],
				parser: ts.parser
			}
		}
	},
	{
		// Node build scripts are plain JS outside the TypeScript project.
		files: ['scripts/**/*.mjs', 'drizzle.config.ts'],
		extends: [ts.configs.disableTypeChecked]
	},
	{
		rules: {
			'@typescript-eslint/no-unused-vars': [
				'error',
				{ argsIgnorePattern: '^_', varsIgnorePattern: '^_', destructuredArrayIgnorePattern: '^_' }
			],
			// Handlers often implement async interfaces without awaiting anything.
			'@typescript-eslint/require-await': 'off',
			// The app is always served from the domain root (no `paths.base`), so plain hrefs are fine.
			'svelte/no-navigation-without-resolve': 'off'
		}
	},
	{
		files: ['tests/**/*.ts'],
		rules: {
			'@typescript-eslint/unbound-method': 'off',
			'@typescript-eslint/no-unsafe-return': 'off',
			'@typescript-eslint/no-unsafe-argument': 'off',
			'@typescript-eslint/no-unnecessary-type-assertion': 'off'
		}
	}
);
