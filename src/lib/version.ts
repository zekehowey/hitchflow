// Which Hitchflow release this is, and comparing release versions.

export const APP_VERSION = __HITCHFLOW_VERSION__;
/** The GitHub repository releases come from ("owner/name"). */
export const UPSTREAM_REPOSITORY = __HITCHFLOW_UPSTREAM__;

/** A release version (`1.2.3` or `v1.2.3`, optionally `-beta.1`) as numbers, or null. */
export function parseVersion(text: string) {
	const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(text.trim());
	return m ? { parts: [+m[1], +m[2], +m[3]] as const, pre: m[4] ?? null } : null;
}

/** Negative when a is older than b, positive when newer, 0 when the same (or not versions). */
export function compareVersions(a: string, b: string): number {
	const x = parseVersion(a);
	const y = parseVersion(b);
	if (!x || !y) return 0;
	for (let i = 0; i < 3; i++) if (x.parts[i] !== y.parts[i]) return x.parts[i] - y.parts[i];
	// 1.0.0-beta.1 comes before 1.0.0.
	if (x.pre === y.pre) return 0;
	if (x.pre === null) return 1;
	if (y.pre === null) return -1;
	return x.pre.localeCompare(y.pre, 'en', { numeric: true });
}
