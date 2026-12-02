// Release versions for the update script (the app has the same in src/lib/version.ts).

/** @param {string} text */
export function parseVersion(text) {
	const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(text.trim());
	return m ? { parts: [+m[1], +m[2], +m[3]], pre: m[4] ?? null } : null;
}

/**
 * Negative when a is older than b, positive when newer, 0 when the same (or not versions).
 * @param {string} a
 * @param {string} b
 */
export function compareVersions(a, b) {
	const x = parseVersion(a);
	const y = parseVersion(b);
	if (!x || !y) return 0;
	for (let i = 0; i < 3; i++) if (x.parts[i] !== y.parts[i]) return x.parts[i] - y.parts[i];
	if (x.pre === y.pre) return 0;
	if (x.pre === null) return 1;
	if (y.pre === null) return -1;
	return x.pre.localeCompare(y.pre, 'en', { numeric: true });
}

/**
 * The newest release among tag names (vX.Y.Z), leaving out pre-releases.
 * @param {string[]} tags
 * @returns {string | undefined}
 */
export function latestTag(tags) {
	return tags.filter((t) => /^v\d+\.\d+\.\d+$/.test(t)).sort((a, b) => compareVersions(b, a))[0];
}
