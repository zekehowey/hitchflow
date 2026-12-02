#!/usr/bin/env node
// Updates this deployment's code to a Hitchflow release.
//
// Run by .github/workflows/upgrade.yml in the repository the Deploy to Cloudflare button created,
// and also works by hand from a clean checkout of that repository:
//
//   node scripts/upgrade.mjs                  the latest release
//   node scripts/upgrade.mjs --version v1.2.0 a given release
//
// It merges the release into the current branch as one commit, keeping this deployment's own
// settings in wrangler.jsonc (Worker name, database, buckets…). It never pushes: the workflow
// opens a pull request, and merging it deploys. See docs/upgrading.md.
//
// Options:
//   --upstream owner/repo   where releases come from (default: package.json "hitchflow.upstream");
//                           a git URL or a local path also works
//   --keep-workflows        leave .github/workflows as they are (GitHub's default Actions token
//                           can't change them)
//   --force                 merge even when the release isn't newer than this version
//   --github-output FILE    write updated=, version=, previous= for GitHub Actions
//   --summary FILE          write a Markdown summary (for the pull request)
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { keepDeployment, newBindings } from './lib/wrangler-config.mjs';
import { compareVersions, latestTag } from './lib/versions.mjs';

const args = process.argv.slice(2);
const option = (name) => {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : undefined;
};
const flag = (name) => args.includes(name);

// jsonc-parser comes from node_modules after `pnpm install`; the workflow installs just it into
// a separate folder (HITCHFLOW_TOOLS) to avoid installing the whole app.
const require = createRequire(
	process.env.HITCHFLOW_TOOLS ? join(process.env.HITCHFLOW_TOOLS, 'noop.js') : import.meta.url
);
const jsonc = require('jsonc-parser');

const git = (...a) =>
	execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tryGit = (...a) => {
	try {
		return git(...a);
	} catch {
		return null;
	}
};
const output = (key, value) => {
	const file = option('--github-output');
	if (file) appendFileSync(file, `${key}=${value}\n`);
};
const fail = (message) => {
	console.error(`\n${message}`);
	process.exit(1);
};

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const previous = pkg.version;
const upstream = option('--upstream') ?? pkg.hitchflow?.upstream;
if (!upstream) fail('No upstream repository: pass --upstream owner/repo.');
const url = /^[\w.-]+\/[\w.-]+$/.test(upstream) ? `https://github.com/${upstream}.git` : upstream;

if (git('status', '--porcelain')) {
	fail('There are uncommitted changes. Commit or stash them, then run this again.');
}

// 1. Which release.
let tag = option('--version');
if (tag && !tag.startsWith('v')) tag = `v${tag}`;
if (!tag) {
	const refs = git('ls-remote', '--tags', '--refs', url);
	tag = latestTag(refs.split('\n').map((line) => line.split('refs/tags/')[1] ?? ''));
	if (!tag) {
		console.log(`${upstream} has no releases yet.`);
		output('updated', 'false');
		process.exit(0);
	}
}
const version = tag.replace(/^v/, '');
if (compareVersions(version, previous) <= 0 && !flag('--force')) {
	console.log(
		option('--version')
			? `Already on ${previous}, and ${version} isn't newer. Nothing to do.`
			: `Already on ${previous}, the latest release. Nothing to do.`
	);
	output('updated', 'false');
	process.exit(0);
}
console.log(`Updating Hitchflow ${previous} → ${version} from ${upstream}`);

// 2. Merge it.
git('fetch', '--no-tags', '--quiet', url, `refs/tags/${tag}`);
const target = git('rev-parse', 'FETCH_HEAD^{commit}');
const mine = readFileSync('wrangler.jsonc', 'utf8');
const related = tryGit('merge-base', 'HEAD', target) !== null;
const notes = [];

if (related) {
	// Shared history (every update after the first): a normal merge keeps changes made here.
	if (tryGit('merge', '--no-ff', '--no-commit', target) === null) {
		const conflicts = git('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
		// wrangler.jsonc is rebuilt below; the lockfile follows the release's package.json.
		const ours = conflicts.filter((f) => f !== 'wrangler.jsonc' && f !== 'pnpm-lock.yaml');
		if (ours.length) {
			git('merge', '--abort');
			fail(
				`The release changes files that were also changed in this repository:\n` +
					ours.map((f) => `  - ${f}`).join('\n') +
					`\nMerge it by hand: see "When the update can't merge by itself" in docs/upgrading.md.`
			);
		}
		for (const f of conflicts) git('checkout', '--theirs', '--', f);
		git('add', '--', ...conflicts);
	}
} else {
	// The Deploy button copies the code without its history, so the first update has nothing to
	// merge against: the release's files replace the copy's (its settings are put back below).
	git('merge', '--no-ff', '--no-commit', '--allow-unrelated-histories', '-s', 'ours', target);
	git('read-tree', '-u', '--reset', target);
	notes.push(
		'This is the first update of this copy, so its files were replaced by the release’s. Changes made to the code here (not settings) need to be made again.'
	);
}

if (tryGit('rev-parse', '-q', '--verify', 'MERGE_HEAD') === null) {
	fail('Git could not start the merge. Its message is above.');
}

// 3. This deployment's settings.
const release = readFileSync('wrangler.jsonc', 'utf8');
let kept = [];
try {
	const merged = keepDeployment(mine, release, jsonc);
	writeFileSync('wrangler.jsonc', merged.text);
	kept = merged.kept;
} catch (e) {
	git('merge', '--abort');
	fail(e instanceof Error ? e.message : String(e));
}
git('add', 'wrangler.jsonc');
const added = newBindings(mine, release, jsonc);
if (added.length) {
	notes.push(
		`The release adds Cloudflare bindings this deployment doesn't have yet: ${added.join(', ')}. Its release notes say how to set them up.`
	);
}

// 4. Workflow files. GitHub's built-in Actions token may not change them, so with
// --keep-workflows they stay as they are. Otherwise each one the release has is taken as released,
// including changes an earlier update had to leave out (a merge alone wouldn't bring those back).
// Workflows added in this repository are left alone.
const workflowChanges = () =>
	git('diff', '--cached', '--name-only', 'HEAD', '--', '.github/workflows')
		.split('\n')
		.filter(Boolean);
if (flag('--keep-workflows')) {
	const changed = workflowChanges();
	if (changed.length) {
		git('restore', '--source=HEAD', '--staged', '--worktree', '--', '.github/workflows');
		notes.push(
			`The release changes GitHub workflow files, which GitHub's built-in Actions token isn't allowed to change, so they were left as they are: ${changed.join(', ')}. To have them updated too, see "Before the first update" in docs/upgrading.md.`
		);
	}
} else if (tryGit('ls-tree', '-d', target, '.github/workflows')) {
	git('checkout', target, '--', '.github/workflows');
}

// 5. Commit.
const merged = JSON.parse(readFileSync('package.json', 'utf8')).version;
if (merged !== version) {
	notes.push(`package.json says ${merged}, not ${version}: check the release tag.`);
}
git('commit', '--quiet', '--no-verify', '-m', `Update Hitchflow to ${version}`);
const commit = git('rev-parse', '--short', 'HEAD');

const summary = [
	`Updates Hitchflow from **${previous}** to **${version}**.`,
	'',
	/^[\w.-]+\/[\w.-]+$/.test(upstream)
		? `Release notes: https://github.com/${upstream}/releases/tag/${tag}`
		: `From ${upstream}, ${tag}.`,
	'',
	'Merging deploys it: Cloudflare builds the main branch, updates the database and switches over. Nothing needs exporting or importing.',
	'',
	kept.length
		? `Put this deployment's settings back into \`wrangler.jsonc\` where the release changed them: ${kept.map((k) => `\`${k}\``).join(', ')}.`
		: `This deployment's settings in \`wrangler.jsonc\` came through unchanged.`,
	...(notes.length ? ['', '**Check before merging**', '', ...notes.map((n) => `- ${n}`)] : [])
].join('\n');

const summaryFile = option('--summary');
if (summaryFile) writeFileSync(summaryFile, summary + '\n');
console.log(`\nCommitted ${commit}.\n\n${summary}`);
output('updated', 'true');
output('version', version);
output('previous', previous);
