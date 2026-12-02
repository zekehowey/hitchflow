// Custom code added through the optional Webflow app, shared by server and browser: Webflow's
// rules for registering scripts, and how one change applies to a list of applied scripts.

/** A script registered to the site by the app. A version never changes once registered. */
export interface RegisteredScript {
	/** Webflow derives it from the display name. */
	id: string;
	displayName: string;
	version: string;
	/** Where Webflow serves it (inline scripts too, from Webflow's CDN). */
	hostedLocation: string | null;
	integrityHash: string | null;
	canCopy: boolean;
	createdOn: string | null;
}

export type ScriptLocation = 'header' | 'footer';

/** A registered script applied to the site or a page. */
export interface AppliedScript {
	id: string;
	version: string;
	location: ScriptLocation;
	attributes: Record<string, string>;
}

/** What the add-or-change dialog is for. */
export interface ApplyTarget {
	/** Null for every page of the site. */
	pageId: string | null;
	/** Let the person choose the page. */
	choosePage: boolean;
	/** The entry being changed, as the person saw it; null to add a script. */
	editing: AppliedScript | null;
	/** A script to start with. */
	scriptId: string | null;
}

/** Webflow refuses longer inline scripts. */
export const INLINE_LIMIT = 2000;
export const MAX_ATTRIBUTES = 10;
export const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
/** "Between 1 and 50 alphanumeric characters" (spaces allowed, as in Webflow's examples). */
export const DISPLAY_NAME = /^[A-Za-z0-9][A-Za-z0-9 ]{0,49}$/;
/** Attribute names browsers accept; Webflow sets src, integrity and type itself. */
export const ATTRIBUTE_NAME = /^[A-Za-z_:][-A-Za-z0-9_:.]{0,63}$/;
export const RESERVED_ATTRIBUTES = ['src', 'integrity', 'type', 'crossorigin'];

export const LOCATION_LABEL: Record<ScriptLocation, string> = {
	header: 'Head',
	footer: 'End of body'
};

/** The display name Webflow turns into an id ("CMS Slider" → "cms_slider"), for matching. */
export const idOf = (displayName: string) =>
	displayName
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '');

function parts(v: string): number[] {
	return v
		.split(/[-+]/)[0]
		.split('.')
		.map((n) => Number(n) || 0);
}

/** Orders versions oldest first (prerelease tags are ignored). */
export function compareVersions(a: string, b: string): number {
	const x = parts(a);
	const y = parts(b);
	for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return (x[i] ?? 0) - (y[i] ?? 0);
	return a.localeCompare(b);
}

/** The version to suggest for a script's next registration: a patch after the newest. */
export function nextVersion(versions: string[]): string {
	if (!versions.length) return '1.0.0';
	const newest = [...versions].sort(compareVersions).at(-1)!;
	const [major, minor, patch] = parts(newest);
	return `${major}.${minor}.${patch + 1}`;
}

/**
 * Inline code as Webflow wants it: JavaScript without its <script> tags. A single pair around
 * the code is removed; null when other tags remain.
 */
export function inlineSource(raw: string): string | null {
	let code = raw.trim();
	const wrapped = code.match(/^<script\b[^>]*>([\s\S]*)<\/script>$/i);
	if (wrapped) code = wrapped[1].trim();
	if (/<\/?script\b/i.test(code)) return null;
	return code;
}

/** Whether two applied entries are the same (null: not applied). */
export function sameEntry(a: AppliedScript | null, b: AppliedScript | null): boolean {
	if (!a || !b) return a === b;
	if (a.id !== b.id || a.version !== b.version || a.location !== b.location) return false;
	const ka = Object.keys(a.attributes).sort();
	const kb = Object.keys(b.attributes).sort();
	return (
		ka.length === kb.length &&
		ka.every((k, i) => k === kb[i] && a.attributes[k] === b.attributes[k])
	);
}

export type ScriptChange =
	| { kind: 'set'; entry: AppliedScript; expected: AppliedScript | null }
	| { kind: 'remove'; id: string; expected: AppliedScript | null };

export type ChangeResult =
	| { kind: 'ok'; scripts: AppliedScript[]; unchanged: boolean }
	| { kind: 'conflict'; current: AppliedScript | null }
	| { kind: 'gone' };

/**
 * Applies one person's change to the list as it is now. The script must still be as they saw it
 * (`expected`): otherwise someone changed it meanwhile, and they choose again.
 */
export function applyChange(list: AppliedScript[], change: ScriptChange): ChangeResult {
	const id = change.kind === 'set' ? change.entry.id : change.id;
	const current = list.find((s) => s.id === id) ?? null;
	if (change.kind === 'remove') {
		if (!current) return { kind: 'gone' };
		if (!sameEntry(current, change.expected)) return { kind: 'conflict', current };
		return { kind: 'ok', scripts: list.filter((s) => s.id !== id), unchanged: false };
	}
	if (sameEntry(current, change.entry)) return { kind: 'ok', scripts: list, unchanged: true };
	if (!sameEntry(current, change.expected)) return { kind: 'conflict', current };
	return {
		kind: 'ok',
		scripts: current ? list.map((s) => (s.id === id ? change.entry : s)) : [...list, change.entry],
		unchanged: false
	};
}
