// Keeps a deployment's own settings in wrangler.jsonc when its code is updated to a new release.
//
// The Deploy to Cloudflare button copies Hitchflow into a new repository and writes that
// deployment's resources into wrangler.jsonc: the database id, bucket names, perhaps a different
// Worker name. A release may change wrangler.jsonc too (a new binding, a newer compatibility
// date). `keepDeployment` takes the release's file and puts this deployment's values back in,
// editing only those values so comments and layout stay as they are.

/** @typedef {Record<string, any>} Config */
/** @typedef {typeof import('jsonc-parser')} Jsonc */

/** Top-level settings that belong to the deployment, not the release. */
const TOP_LEVEL = ['name', 'account_id', 'route', 'routes', 'workers_dev', 'preview_urls'];

/**
 * Per binding list, the settings that name this deployment's resources.
 * @type {Record<string, string[]>}
 */
const BINDINGS = {
	d1_databases: ['database_name', 'database_id', 'preview_database_id'],
	r2_buckets: ['bucket_name', 'preview_bucket_name', 'jurisdiction'],
	kv_namespaces: ['id', 'preview_id'],
	workflows: ['name'],
	hyperdrive: ['id'],
	vectorize: ['index_name']
};

/**
 * The release's wrangler.jsonc (`release`) with this deployment's values from `mine`. Returns the
 * new text and what was kept, for the update's summary.
 *
 * @param {string} mine
 * @param {string} release
 * @param {Jsonc} jsonc
 * @returns {{ text: string; kept: string[] }}
 */
export function keepDeployment(mine, release, jsonc) {
	const ours = parseStrict(mine, jsonc, 'this deployment’s wrangler.jsonc');
	const theirs = parseStrict(release, jsonc, 'the release’s wrangler.jsonc');
	const formattingOptions = detectFormatting(release);
	/** @type {string[]} */
	const kept = [];
	let text = release;
	/** @type {(path: (string | number)[], value: unknown, label: string) => void} */
	const set = (path, value, label) => {
		const current = jsonc.parse(text);
		if (JSON.stringify(get(current, path)) === JSON.stringify(value)) return;
		text = jsonc.applyEdits(text, jsonc.modify(text, path, value, { formattingOptions }));
		kept.push(label);
	};

	for (const key of TOP_LEVEL) {
		if (key in ours) set([key], ours[key], key);
	}
	// Variables: the deployment's values win, and its own extra variables stay.
	if (ours.vars && typeof ours.vars === 'object') {
		for (const [key, value] of Object.entries(ours.vars)) set(['vars', key], value, `vars.${key}`);
	}
	for (const [list, keys] of Object.entries(BINDINGS)) {
		const mineList = Array.isArray(ours[list]) ? ours[list] : [];
		const theirList = Array.isArray(theirs[list]) ? theirs[list] : [];
		for (const binding of mineList) {
			const index = theirList.findIndex((b) => b?.binding === binding?.binding);
			if (index < 0) continue; // The release no longer uses it.
			for (const key of keys) {
				if (key in binding)
					set([list, index, key], binding[key], `${list}.${binding.binding}.${key}`);
			}
		}
	}
	return { text, kept };
}

/**
 * Bindings in the release this deployment doesn't have yet: resources it may need to create.
 * @param {string} mine
 * @param {string} release
 * @param {Jsonc} jsonc
 * @returns {string[]}
 */
export function newBindings(mine, release, jsonc) {
	const ours = parseStrict(mine, jsonc, 'this deployment’s wrangler.jsonc');
	const theirs = parseStrict(release, jsonc, 'the release’s wrangler.jsonc');
	const added = [];
	for (const list of Object.keys(BINDINGS)) {
		const have = new Set((Array.isArray(ours[list]) ? ours[list] : []).map((b) => b?.binding));
		for (const b of Array.isArray(theirs[list]) ? theirs[list] : []) {
			if (!have.has(b?.binding)) added.push(`${list}.${b?.binding}`);
		}
	}
	return added;
}

/**
 * @param {string} text
 * @param {Jsonc} jsonc
 * @param {string} what
 * @returns {Config}
 */
function parseStrict(text, jsonc, what) {
	/** @type {import('jsonc-parser').ParseError[]} */
	const errors = [];
	const value = jsonc.parse(text, errors, { allowTrailingComma: true });
	if (errors.length || !value || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error(`Could not read ${what}: it isn't valid JSON with comments.`);
	}
	return value;
}

/**
 * @param {unknown} value
 * @param {(string | number)[]} path
 * @returns {unknown}
 */
function get(value, path) {
	return path.reduce((/** @type {any} */ v, key) => (v == null ? undefined : v[key]), value);
}

/**
 * @param {string} text
 * @returns {import('jsonc-parser').FormattingOptions}
 */
function detectFormatting(text) {
	const indent = /^([ \t]+)"/m.exec(text)?.[1] ?? '\t';
	return indent.startsWith('\t')
		? { insertSpaces: false, tabSize: 1, eol: '\n' }
		: { insertSpaces: true, tabSize: indent.length, eol: '\n' };
}
