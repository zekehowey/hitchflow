#!/usr/bin/env node
// Vendors shadcn-svelte's base UI components, the eight style sheets and the theme data
// from the upstream repository at a pinned commit.
//
// Why vendor instead of `shadcn-svelte add`? The CLI bakes one style (mira, nova, ...) into
// every component's class strings. Hitchflow is white-label: the style is picked at runtime
// from the branding admin. Upstream keeps components in a style-neutral form (`cn-*` classes)
// with each style as a CSS file scoped under `.style-<name>`, so switching style is a class
// swap on <html>. This script copies that form.
//
// Usage:
//   node scripts/sync-shadcn.mjs [path-to-upstream-checkout]
// Without a path it shallow-clones the pinned commit into .cache/shadcn-svelte.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const UPSTREAM_REPO = 'https://github.com/huntabyte/shadcn-svelte';
const UPSTREAM_SHA = '7da90a37d6d55912dac175b6eac988e6830f0136';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT_UI = path.join(ROOT, 'src/lib/components/ui');
const OUT_HOOKS = path.join(ROOT, 'src/lib/hooks');
const OUT_THEME = path.join(ROOT, 'src/lib/theme/upstream');
const OUT_STYLES = path.join(ROOT, 'src/lib/theme/styles');
const OUT_ICON_MAP = path.join(ROOT, 'src/lib/icons/icon-map.json');

// Components the app uses. Registry-internal dependencies are added automatically.
const COMPONENTS = [
	'accordion',
	'alert',
	'alert-dialog',
	'aspect-ratio',
	'avatar',
	'badge',
	'breadcrumb',
	'button',
	'button-group',
	'calendar',
	'card',
	'checkbox',
	'collapsible',
	'command',
	'context-menu',
	'dialog',
	'drawer',
	'dropdown-menu',
	'empty',
	'field',
	'hover-card',
	'input',
	'input-group',
	'input-otp',
	'item',
	'kbd',
	'label',
	'menubar',
	'native-select',
	'pagination',
	'popover',
	'progress',
	'radio-group',
	'range-calendar',
	'resizable',
	'scroll-area',
	'select',
	'separator',
	'sheet',
	'sidebar',
	'skeleton',
	'slider',
	'sonner',
	'spinner',
	'switch',
	'table',
	'tabs',
	'textarea',
	'toggle',
	'toggle-group',
	'tooltip'
];

const STYLES = ['nova', 'vega', 'maia', 'lyra', 'mira', 'luma', 'sera', 'rhea'];

function resolveUpstream() {
	const arg = process.argv[2];
	if (arg) return path.resolve(arg);
	const dir = path.join(ROOT, '.cache/shadcn-svelte');
	if (!fs.existsSync(path.join(dir, '.git'))) {
		fs.mkdirSync(dir, { recursive: true });
		execFileSync('git', ['init', '-q', dir]);
		execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', UPSTREAM_REPO]);
	}
	execFileSync('git', ['-C', dir, 'fetch', '-q', '--depth', '1', 'origin', UPSTREAM_SHA], {
		stdio: 'inherit'
	});
	execFileSync('git', ['-C', dir, 'checkout', '-q', UPSTREAM_SHA]);
	return dir;
}

const upstream = resolveUpstream();
const head = execFileSync('git', ['-C', upstream, 'rev-parse', 'HEAD']).toString().trim();
if (head !== UPSTREAM_SHA) {
	console.warn(`warning: upstream checkout is at ${head}, pinned commit is ${UPSTREAM_SHA}`);
}

const REG = path.join(upstream, 'docs/src/lib/registry');

/** Rewrites upstream `$lib/...` imports to this project's `#lib/...` layout. */
function rewriteImports(source) {
	return source
		.replaceAll('$lib/registry/ui/', '#lib/components/ui/')
		.replaceAll('$lib/registry/hooks/', '#lib/hooks/')
		.replaceAll('$lib/components/icon-placeholder/', '#lib/components/icon-placeholder/')
		.replaceAll('$lib/utils.js', '#lib/utils.js');
}

function copyDir(src, dest, transform) {
	fs.mkdirSync(dest, { recursive: true });
	for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
		const from = path.join(src, entry.name);
		const to = path.join(dest, entry.name);
		if (entry.isDirectory()) copyDir(from, to, transform);
		else fs.writeFileSync(to, transform(fs.readFileSync(from, 'utf8'), from));
	}
}

// 1. Components, following registry-internal imports.
const queue = [...COMPONENTS];
const done = new Set();
const unknownImports = new Set();
while (queue.length) {
	const name = queue.shift();
	if (done.has(name)) continue;
	done.add(name);
	const src = path.join(REG, 'ui', name);
	if (!fs.existsSync(src)) throw new Error(`upstream component not found: ${name}`);
	fs.rmSync(path.join(OUT_UI, name), { recursive: true, force: true });
	copyDir(src, path.join(OUT_UI, name), (text) => {
		for (const m of text.matchAll(/\$lib\/registry\/ui\/([a-z0-9-]+)\//g)) queue.push(m[1]);
		for (const m of text.matchAll(/from "(\$lib\/[^"]+)"/g)) {
			const p = m[1];
			if (
				!p.startsWith('$lib/registry/ui/') &&
				!p.startsWith('$lib/registry/hooks/') &&
				!p.startsWith('$lib/components/icon-placeholder/') &&
				p !== '$lib/utils.js'
			)
				unknownImports.add(p);
		}
		return rewriteImports(text);
	});
}
if (unknownImports.size) {
	throw new Error(`unmapped upstream imports: ${[...unknownImports].join(', ')}`);
}

// 2. Hooks used by components.
fs.mkdirSync(OUT_HOOKS, { recursive: true });
for (const hook of ['is-mobile.svelte.ts']) {
	fs.copyFileSync(path.join(REG, 'hooks', hook), path.join(OUT_HOOKS, hook));
}

// 3. Style sheets, verbatim (their @apply order is semantic).
fs.mkdirSync(OUT_STYLES, { recursive: true });
for (const style of STYLES) {
	fs.copyFileSync(
		path.join(REG, 'styles', `style-${style}.css`),
		path.join(OUT_STYLES, `style-${style}.css`)
	);
}

// 4. Theme data and the preset codec.
fs.mkdirSync(OUT_THEME, { recursive: true });
const banner = `// Vendored from ${UPSTREAM_REPO} at ${UPSTREAM_SHA}. Do not edit; run scripts/sync-shadcn.mjs.\n`;
fs.writeFileSync(
	path.join(OUT_THEME, 'themes.ts'),
	banner +
		fs
			.readFileSync(path.join(REG, 'themes.ts'), 'utf8')
			.replace(/import \{ type RegistryItem \} from "shadcn-svelte\/schema";\n/, '')
			.replace(/\s+satisfies RegistryItem\[\]/g, '')
);
fs.writeFileSync(
	path.join(OUT_THEME, 'font-definitions.ts'),
	banner + fs.readFileSync(path.join(upstream, 'docs/src/lib/font-definitions.ts'), 'utf8')
);
const preset = fs
	.readFileSync(path.join(upstream, 'packages/cli/src/preset/preset.ts'), 'utf8')
	.replace(
		'import { iconLibraries } from "../icons/libraries.js";',
		'const iconLibraries = { lucide: {}, tabler: {}, hugeicons: {}, phosphor: {}, remixicon: {} } as const;'
	)
	.replace(
		'import { keys } from "../utils/utils.js";',
		'const keys = <T extends object>(obj: T) => Object.keys(obj) as (keyof T)[];'
	);
fs.writeFileSync(path.join(OUT_THEME, 'preset.ts'), banner + preset);

// 5. Icon equivalents across the five libraries, mined from every upstream <IconPlaceholder>.
const LIBS = ['lucide', 'tabler', 'hugeicons', 'phosphor', 'remixicon'];
const iconMap = {};
function walk(dir, out = []) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, entry.name);
		if (entry.isDirectory()) walk(p, out);
		else if (entry.name.endsWith('.svelte')) out.push(p);
	}
	return out;
}
for (const file of walk(path.join(upstream, 'docs/src'))) {
	const text = fs.readFileSync(file, 'utf8');
	for (const m of text.matchAll(/<IconPlaceholder\b([^>]*?)\/?>/gs)) {
		const attrs = {};
		for (const lib of LIBS) {
			const a = m[1].match(new RegExp(`\\b${lib}="([^"]+)"`));
			if (a) attrs[lib] = a[1];
		}
		if (LIBS.every((lib) => attrs[lib]) && !iconMap[attrs.lucide]) {
			const { lucide, ...rest } = attrs;
			iconMap[lucide] = rest;
		}
	}
}
const sortedMap = Object.fromEntries(
	Object.entries(iconMap).sort(([a], [b]) => a.localeCompare(b))
);
fs.mkdirSync(path.dirname(OUT_ICON_MAP), { recursive: true });
fs.writeFileSync(OUT_ICON_MAP, JSON.stringify(sortedMap, null, '\t') + '\n');

fs.writeFileSync(
	path.join(ROOT, 'src/lib/components/ui/UPSTREAM.md'),
	`# Vendored components

These components come from [shadcn-svelte](${UPSTREAM_REPO}) (MIT licence, see LICENSE-shadcn-svelte.md)
at commit \`${UPSTREAM_SHA}\`, in their style-neutral form. Styles live in
\`src/lib/theme/styles\` and are selected at runtime.

Do not edit these files by hand. Change the component list or the pinned commit in
\`scripts/sync-shadcn.mjs\` and re-run it.

Components: ${[...done].sort().join(', ')}
`
);
fs.copyFileSync(
	path.join(upstream, 'LICENSE.md'),
	path.join(ROOT, 'src/lib/components/ui/LICENSE-shadcn-svelte.md')
);

console.log(
	`synced ${done.size} components, ${STYLES.length} styles, ${Object.keys(sortedMap).length} icon mappings from ${head.slice(0, 7)}`
);
