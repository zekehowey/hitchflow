// Whether a newer Hitchflow release is out, from the upstream repository's GitHub releases.
// Owners and admins see it under Settings → About. Set the UPDATE_CHECK variable to "off" and the
// app never asks GitHub.
import { APP_VERSION, compareVersions, parseVersion, UPSTREAM_REPOSITORY } from '#lib/version.js';

export interface LatestRelease {
	version: string;
	name: string;
	url: string;
	publishedAt: string | null;
}

export type UpdateStatus =
	| { state: 'off' }
	/** GitHub couldn't be reached, or there are no releases yet. */
	| { state: 'unknown' }
	| { state: 'current'; latest: LatestRelease }
	| { state: 'available'; latest: LatestRelease };

const HOURS = 60 * 60 * 1000;
let cached: { until: number; release: LatestRelease | null } | null = null;

/** The newest published release, cached for 6 hours (30 minutes after a failed check). */
export async function latestRelease(
	repository = UPSTREAM_REPOSITORY,
	now = Date.now()
): Promise<LatestRelease | null> {
	if (cached && cached.until > now) return cached.release;
	let release: LatestRelease | null = null;
	try {
		const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, {
			headers: {
				accept: 'application/vnd.github+json',
				'user-agent': 'Hitchflow update check',
				'x-github-api-version': '2022-11-28'
			},
			signal: AbortSignal.timeout(5000),
			// Shared by every request in this Cloudflare location, so GitHub is asked rarely.
			cf: { cacheTtl: 6 * 60 * 60, cacheEverything: true }
		});
		if (response.ok) release = toRelease(await response.json());
		else await response.body?.cancel();
	} catch {
		// Offline, slow or refused: try again later.
	}
	cached = { until: now + (release ? 6 * HOURS : HOURS / 2), release };
	return release;
}

export function toRelease(body: unknown): LatestRelease | null {
	if (!body || typeof body !== 'object') return null;
	const r = body as Record<string, unknown>;
	const tag = typeof r.tag_name === 'string' ? r.tag_name : '';
	if (r.draft || r.prerelease || !parseVersion(tag)) return null;
	const url =
		typeof r.html_url === 'string' && r.html_url.startsWith('https://github.com/')
			? r.html_url
			: null;
	if (!url) return null;
	return {
		version: tag.replace(/^v/, ''),
		name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : tag,
		url,
		publishedAt: typeof r.published_at === 'string' ? r.published_at : null
	};
}

/** `setting` is the UPDATE_CHECK variable: "off" never asks GitHub. */
export async function updateStatus(
	setting: string | undefined,
	current = APP_VERSION
): Promise<UpdateStatus> {
	if (setting?.trim().toLowerCase() === 'off') return { state: 'off' };
	const latest = await latestRelease();
	if (!latest) return { state: 'unknown' };
	return compareVersions(latest.version, current) > 0
		? { state: 'available', latest }
		: { state: 'current', latest };
}

/** For tests: forget the cached release. */
export const forgetRelease = () => {
	cached = null;
};
