#!/usr/bin/env node
// Local development runs two processes:
//   1. `hitchflow-runtime`: a wrangler dev Worker that hosts the Durable Object and Workflow
//      classes from src/worker/index.ts.
//   2. `vite dev`: SvelteKit runs in Node with bindings from Wrangler's platform proxy, whose
//      Durable Object and Workflow bindings point at the runtime Worker by `script_name`.
// In production both live in one Worker (see scripts/postbuild.mjs). Both dev configs are
// derived from wrangler.jsonc so there is a single source of truth.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'jsonc-parser';

const root = path.resolve(import.meta.dirname, '..');
const devDir = path.join(root, '.wrangler/dev');
export const APP_CONFIG = path.join(devDir, 'app.json');
export const RUNTIME_CONFIG = path.join(devDir, 'runtime.json');
export const PERSIST_DIR = path.join(root, '.wrangler/state');

export function writeDevConfigs() {
	/** @type {Record<string, any>} */
	const base = parse(fs.readFileSync(path.join(root, 'wrangler.jsonc'), 'utf8'));
	const runtimeName = `${base.name}-runtime`;
	const shared = {
		compatibility_date: base.compatibility_date,
		compatibility_flags: base.compatibility_flags,
		d1_databases: base.d1_databases?.map(
			(/** @type {Record<string, unknown>} */ { migrations_dir: _dir, ...db }) => db
		),
		r2_buckets: base.r2_buckets,
		vars: base.vars
	};

	const app = {
		name: base.name,
		...shared,
		durable_objects: {
			bindings: (base.durable_objects?.bindings ?? []).map((/** @type {object} */ b) => ({
				...b,
				script_name: runtimeName
			}))
		},
		workflows: (base.workflows ?? []).map((/** @type {object} */ w) => ({
			...w,
			script_name: runtimeName
		}))
	};

	const runtime = {
		name: runtimeName,
		main: path.relative(devDir, path.join(root, 'src/worker/index.ts')),
		...shared,
		durable_objects: base.durable_objects,
		migrations: base.migrations,
		workflows: base.workflows
	};

	fs.mkdirSync(devDir, { recursive: true });
	fs.writeFileSync(APP_CONFIG, JSON.stringify(app, null, '\t'));
	fs.writeFileSync(RUNTIME_CONFIG, JSON.stringify(runtime, null, '\t'));

	// Local secrets: create .dev.vars with a random APP_SECRET on first run, and make it
	// visible to both generated configs (Wrangler reads .dev.vars next to the config file).
	const devVars = path.join(root, '.dev.vars');
	if (!fs.existsSync(devVars)) {
		const secret = crypto.randomBytes(24).toString('base64url');
		fs.writeFileSync(
			devVars,
			`# Local development secrets. Not committed.\nAPP_SECRET=${secret}\n`
		);
		console.log(`Created .dev.vars with a random APP_SECRET (use it as the setup key): ${secret}`);
	}
	fs.copyFileSync(devVars, path.join(devDir, '.dev.vars'));
}

export function migrateLocal() {
	const result = spawnSync(
		path.join(root, 'node_modules/.bin/wrangler'),
		['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', PERSIST_DIR],
		{ cwd: root, stdio: 'inherit', env: { ...process.env, CI: 'true' } }
	);
	if (result.status !== 0) throw new Error('Local D1 migration failed');
}

if (import.meta.url === `file://${process.argv[1]}`) {
	writeDevConfigs();
	migrateLocal();
	const bin = (/** @type {string} */ name) => path.join(root, 'node_modules/.bin', name);
	const children = [
		spawn(
			bin('wrangler'),
			[
				'dev',
				'-c',
				RUNTIME_CONFIG,
				'--port',
				'8790',
				'--persist-to',
				PERSIST_DIR,
				'--show-interactive-dev-session=false'
			],
			{ stdio: ['ignore', 'inherit', 'inherit'] }
		),
		spawn(bin('vite'), ['dev', ...process.argv.slice(2)], { stdio: 'inherit' })
	];
	const stop = () => children.forEach((child) => child.kill('SIGTERM'));
	process.on('SIGINT', stop);
	process.on('SIGTERM', stop);
	for (const child of children)
		child.on('exit', (code) => {
			stop();
			process.exitCode = code ?? 0;
		});
}
