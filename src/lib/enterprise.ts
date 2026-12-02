// Webflow Enterprise site configuration, shared by server and browser: which parts a site has,
// and the checks and text formats for redirects, robots.txt and well-known files.

/** Which Enterprise configuration a site has, as last read from Webflow. */
export interface SiteEnterprise {
	/** On an Enterprise plan: 301 redirects, robots.txt and well-known files. */
	enterprise: boolean;
	/** robots.txt as plain text (beta); without it, as rules per crawler. */
	robotsText: boolean;
	/** llms.txt (beta). */
	llms: boolean;
	/** In Webflow's sitemap indexing beta: which pages and items are in sitemap.xml. */
	sitemap: boolean;
	/** The site's hosting plan, e.g. "CMS Hosting". */
	plan: string | null;
	/** The site's activity log in Webflow can be read (site_activity:read). */
	activity?: boolean;
	/** The site's members can be read (site_access:read). */
	members?: boolean;
	/** The workspace's members can be read, to choose whom to give access (workspace_members:read). */
	workspaceMembers?: boolean;
	/** The workspace's audit log can be read (a workspace token with workspace_activity:read). */
	auditLog?: boolean;
	/** Page branches (beta, for workspaces with page branching) can be read (branches:read). */
	branches?: boolean;
	/** Scopes the token lacks that would show more, e.g. "site_activity:read". */
	missingScopes?: string[];
	/** Which probes this was read with, so a copy from before newer ones is read again. */
	v?: number;
}

/** Bumped when detection learns something new, so older copies are read again. */
export const ENTERPRISE_PROBES = 3;

export const NOT_ENTERPRISE: SiteEnterprise = {
	enterprise: false,
	robotsText: false,
	llms: false,
	sitemap: false,
	plan: null,
	activity: false,
	members: false,
	workspaceMembers: false,
	auditLog: false,
	branches: false,
	missingScopes: [],
	v: ENTERPRISE_PROBES
};

// --- Redirects -------------------------------------------------------------------------------

export interface Redirect {
	id: string;
	fromUrl: string;
	toUrl: string;
}

export const MAX_URL = 2048;

/** Why an address can't be a redirect's source, or null. Patterns like /blog/(.*) are allowed. */
export function fromProblem(from: string): string | null {
	if (!from) return 'Enter the old address.';
	if (!from.startsWith('/')) return 'The old address is a path on this site, starting with /.';
	if (from === '/') return "The home page can't be redirected.";
	if (/\s/.test(from)) return "Addresses can't contain spaces.";
	if (from.length > MAX_URL) return 'That address is too long.';
	if (/^\/\//.test(from)) return 'The old address is a path on this site, starting with one /.';
	return null;
}

/** Why an address can't be a redirect's target, or null: a path here or a full web address. */
export function toProblem(to: string): string | null {
	if (!to) return 'Enter the new address.';
	if (/\s/.test(to)) return "Addresses can't contain spaces.";
	if (to.length > MAX_URL) return 'That address is too long.';
	if (to.startsWith('/') && !to.startsWith('//')) return null;
	try {
		const url = new URL(to);
		if (url.protocol === 'https:' || url.protocol === 'http:') return null;
	} catch {
		// not a URL
	}
	return 'The new address is a path starting with / or a full address starting with https://.';
}

/** Trims an address and drops a trailing slash (except on /), as Webflow matches without it. */
export function tidyPath(path: string): string {
	const t = path.trim();
	return t.length > 1 && t.startsWith('/') ? t.replace(/\/+$/, '') || '/' : t;
}

/**
 * Which redirect an address would follow, and where to. Webflow's patterns use regular expression
 * groups in the old address, like /blog/(.*), and %1, %2… for them in the new one.
 */
export function followRedirect(
	path: string,
	redirects: Pick<Redirect, 'id' | 'fromUrl' | 'toUrl'>[]
): { redirect: Pick<Redirect, 'id' | 'fromUrl' | 'toUrl'>; to: string } | null {
	const want = tidyPath(path.replace(/[?#].*$/, ''));
	const exact = redirects.find((r) => tidyPath(r.fromUrl) === want);
	if (exact) return { redirect: exact, to: exact.toUrl };
	for (const r of redirects) {
		if (!/[()*[\]]/.test(r.fromUrl)) continue;
		let re: RegExp;
		try {
			re = new RegExp(`^${tidyPath(r.fromUrl)}$`, 'i');
		} catch {
			continue;
		}
		const m = want.match(re);
		if (m) return { redirect: r, to: r.toUrl.replace(/%(\d)/g, (_, n: string) => m[+n] ?? '') };
	}
	return null;
}

/**
 * Lines of "old new" (or "old,new", or a CSV with a header) as redirects to add, with the
 * problems of lines that can't be. Blank lines and # comments are skipped.
 */
export function parseRedirectList(text: string): {
	redirects: { fromUrl: string; toUrl: string }[];
	problems: { line: number; text: string; problem: string }[];
} {
	const redirects: { fromUrl: string; toUrl: string }[] = [];
	const problems: { line: number; text: string; problem: string }[] = [];
	const seen = new Set<string>();
	text.split(/\r?\n/).forEach((raw, i) => {
		const line = raw.trim();
		if (!line || line.startsWith('#')) return;
		const parts = line
			.split(/\s*[,\t;]\s*|\s+/)
			.map((p) => p.trim().replace(/^"(.*)"$/, '$1'))
			.filter(Boolean);
		// A header row from a spreadsheet.
		if (i === 0 && parts.length >= 2 && !parts[0].startsWith('/')) return;
		if (parts.length !== 2) {
			problems.push({ line: i + 1, text: line, problem: 'Expected an old and a new address.' });
			return;
		}
		const fromUrl = tidyPath(parts[0]);
		const toUrl = parts[1];
		const problem =
			fromProblem(fromUrl) ??
			toProblem(toUrl) ??
			(seen.has(fromUrl) ? 'This old address is listed twice.' : null);
		if (problem) problems.push({ line: i + 1, text: line, problem });
		else {
			seen.add(fromUrl);
			redirects.push({ fromUrl, toUrl });
		}
	});
	return { redirects, problems };
}

/** Redirects as a CSV file, to open in a spreadsheet. */
export function redirectsCsv(redirects: Pick<Redirect, 'fromUrl' | 'toUrl'>[]): string {
	const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
	return ['Old address,New address', ...redirects.map((r) => `${cell(r.fromUrl)},${cell(r.toUrl)}`)]
		.join('\n')
		.concat('\n');
}

// --- robots.txt --------------------------------------------------------------------------------

export interface RobotsRule {
	userAgent: string;
	allows: string[];
	disallows: string[];
}

export interface RobotsRules {
	rules: RobotsRule[];
	sitemap?: string;
}

/**
 * robots.txt text as Webflow's rules, for sites without the text endpoints. Comments and lines
 * other than User-agent, Allow, Disallow and Sitemap can't be kept that way; they're listed.
 */
export function parseRobots(text: string): RobotsRules & { dropped: string[] } {
	const rules: RobotsRule[] = [];
	const dropped: string[] = [];
	let sitemap: string | undefined;
	let group: RobotsRule[] = [];
	let lastWasAgent = false;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line) continue;
		const comment = line.indexOf('#');
		const content = (comment >= 0 ? line.slice(0, comment) : line).trim();
		if (comment >= 0) dropped.push(line);
		if (!content) continue;
		const m = content.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
		const key = m?.[1].toLowerCase();
		const value = m?.[2].trim() ?? '';
		if (key === 'user-agent' && value) {
			if (!lastWasAgent) group = [];
			const rule: RobotsRule = { userAgent: value, allows: [], disallows: [] };
			rules.push(rule);
			group.push(rule);
			lastWasAgent = true;
			continue;
		}
		lastWasAgent = false;
		if (key === 'sitemap' && value) sitemap = value;
		else if ((key === 'allow' || key === 'disallow') && group.length) {
			for (const r of group) (key === 'allow' ? r.allows : r.disallows).push(value);
		} else if (comment < 0) dropped.push(line);
	}
	return { rules, sitemap, dropped };
}

/** Webflow's robots.txt rules as text. */
export function formatRobots({ rules, sitemap }: RobotsRules): string {
	const blocks = rules.map((r) =>
		[
			`User-agent: ${r.userAgent}`,
			...r.allows.map((a) => `Allow: ${a}`),
			...r.disallows.map((d) => `Disallow: ${d}`)
		].join('\n')
	);
	if (sitemap) blocks.push(`Sitemap: ${sitemap}`);
	return blocks.length ? blocks.join('\n\n') + '\n' : '';
}

export const MAX_ROBOTS_BYTES = 512_000;
export const MAX_LLMS_BYTES = 512_000;

// --- Well-known files --------------------------------------------------------------------------

export const MAX_WELL_KNOWN_BYTES = 100 * 1024;
export const MAX_WELL_KNOWN_FILES = 30;
export type WellKnownType = 'application/json' | 'text/plain';

/** Files people often need under /.well-known/, with the type Webflow should serve them as. */
export const WELL_KNOWN_PRESETS: { name: string; type: WellKnownType; what: string }[] = [
	{ name: 'apple-app-site-association', type: 'application/json', what: 'iOS universal links' },
	{ name: 'assetlinks.json', type: 'application/json', what: 'Android app links' },
	{ name: 'security.txt', type: 'text/plain', what: 'Where to report security issues' },
	{
		name: 'microsoft-identity-association.json',
		type: 'application/json',
		what: 'Microsoft app publisher verification'
	},
	{ name: 'apple-developer-merchantid-domain-association', type: 'text/plain', what: 'Apple Pay' }
];

/** Why a name can't be a well-known file's, or null. Webflow allows .txt, .json or no extension. */
export function wellKnownNameProblem(name: string): string | null {
	if (!name) return 'Enter the file name.';
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name)) {
		return 'Use letters, numbers, dots, dashes and underscores, without slashes.';
	}
	if (name.includes('.') && !/\.(txt|json)$/i.test(name)) {
		return 'Webflow allows files ending in .txt or .json, or with no extension.';
	}
	return null;
}

/** Why a file's content can't be served, or null. */
export function wellKnownDataProblem(data: string, type: WellKnownType): string | null {
	if (!data.trim()) return 'The file is empty.';
	if (new TextEncoder().encode(data).length >= MAX_WELL_KNOWN_BYTES) {
		return 'Files must be smaller than 100 KB.';
	}
	if (type === 'application/json') {
		try {
			JSON.parse(data);
		} catch {
			return "This isn't valid JSON.";
		}
	}
	return null;
}
