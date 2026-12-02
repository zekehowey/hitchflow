// A site's custom code, through the optional Webflow app: the scripts registered to the site, and
// which of them run on the whole site or on single pages. Only an app's token may do this, so the
// page explains how to connect the app until an authorization reaches the site.
import { command, query, getRequestEvent } from '$app/server';
import { env } from 'cloudflare:workers';
import { error } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import * as v from 'valibot';
import { requireSite } from '#lib/server/guard.js';
import { isAdmin } from '#lib/server/sites.js';
import { audit } from '#lib/server/audit.js';
import { schema } from '#lib/server/db/index.js';
import { publish } from '#lib/server/realtime.js';
import { appClientForSite } from '#lib/server/webflow-app.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { WebflowApiError, type WebflowClient } from '#lib/server/webflow/client.js';
import { webflowSaid } from '#lib/server/cms/guard.js';
import {
	appliedScripts,
	integrityOf,
	putScripts,
	registerHosted,
	registerInline,
	registeredScripts,
	scriptBlocks,
	type ScriptBlock
} from '#lib/server/custom-code.js';
import {
	applyChange,
	ATTRIBUTE_NAME,
	DISPLAY_NAME,
	idOf,
	INLINE_LIMIT,
	inlineSource,
	MAX_ATTRIBUTES,
	nextVersion,
	RESERVED_ATTRIBUTES,
	SEMVER,
	type AppliedScript,
	type RegisteredScript
} from '#lib/custom-code.js';
import { uploadLoader } from '#lib/forms/upload-script.js';
import { topics } from '#lib/realtime/protocol.js';

const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const db = () => getRequestEvent().locals.db;
const allowLocal = () =>
	(env as unknown as { REVIEW_ALLOW_PRIVATE?: string }).REVIEW_ALLOW_PRIVATE === 'true';

const NOT_CONNECTED =
	'The Webflow app isn’t connected to this site. An owner or admin can connect it on the Sites page.';

/** The person's custom code right, and the app's client for the site. */
async function requireCustomCode(siteId: string, need: 'view' | 'edit') {
	const access = await requireSite(siteId);
	if (access.policy.customCode === 'none') {
		error(403, "Your role on this site doesn't include its custom code.");
	}
	if (need === 'edit' && access.policy.customCode !== 'edit') {
		error(403, "Your role on this site can't change its custom code.");
	}
	const app = await appClientForSite(db(), access.site);
	if (!app) error(409, NOT_CONNECTED);
	return { ...access, ...app, wf: access.site.webflowSiteId };
}

/** A Webflow failure as an error for the screen. */
function explain(e: unknown): never {
	if (e instanceof WebflowApiError) {
		if (e.isAuthError) {
			error(
				400,
				'The Webflow app’s access to this site was revoked or has expired. An owner or admin can connect it again on the Sites page.'
			);
		}
		if (e.status === 403 && /scope/i.test(`${e.code} ${e.message}`)) {
			error(
				403,
				'The Webflow app wasn’t given custom code access. Tick custom_code:read and custom_code:write in the app’s settings in Webflow, then connect it again.'
			);
		}
		if (e.status === 404) error(404, 'Webflow can’t find that page or site through the app.');
		if (e.status === 409 || e.code === 'duplicate_value') {
			error(409, 'That script and version are already registered. Use a new version number.');
		}
		if (e.status === 429) error(429, 'Webflow is busy for this site. Try again in a moment.');
		error(e.status >= 500 ? 502 : 400, webflowSaid(e));
	}
	throw e;
}

const changed = (siteId: string, by: string) =>
	publish(`site:${siteId}`, [topics.customCode(siteId)], by);

interface RawPage {
	id: string;
	title?: string;
	slug?: string;
	publishedPath?: string | null;
	isBranch?: boolean;
	archived?: boolean;
}

/** The site's pages (through its own token), to name pages and choose one. */
async function pagesOf(client: WebflowClient, wf: string) {
	const all: RawPage[] = [];
	for (let offset = 0; offset < 2000; offset += 100) {
		const res = await client.request<{ pages?: RawPage[] }>(
			'GET',
			`/sites/${encodeURIComponent(wf)}/pages`,
			{ query: { limit: 100, offset } }
		);
		all.push(...(res.pages ?? []));
		if ((res.pages?.length ?? 0) < 100) break;
	}
	return all
		.filter((p) => !p.isBranch)
		.map((p) => ({
			id: p.id,
			title: p.title || p.slug || 'Untitled page',
			path: p.publishedPath || (p.slug ? `/${p.slug}` : '/'),
			archived: !!p.archived
		}))
		.sort((a, b) => a.path.localeCompare(b.path));
}

const onWebflowCdn = (location: string | null) =>
	!!location && /(^|\.)(website-files\.com|webflow\.com|webflow\.io)$/i.test(hostOf(location));
function hostOf(location: string) {
	try {
		return new URL(location).hostname;
	} catch {
		return '';
	}
}

export const customCodeOverview = query(Id, async (siteId) => {
	const access = await requireSite(siteId);
	const { site, policy } = access;
	if (policy.customCode === 'none') {
		error(403, "Your role on this site doesn't include its custom code.");
	}
	const grant = site.appGrantId
		? await db()
				.select({
					appName: schema.webflowAppGrants.appName,
					authorizedBy: schema.webflowAppGrants.authorizedBy,
					scopes: schema.webflowAppGrants.scopes,
					createdAt: schema.webflowAppGrants.createdAt
				})
				.from(schema.webflowAppGrants)
				.where(eq(schema.webflowAppGrants.id, site.appGrantId))
				.get()
		: null;
	return {
		connected: !!grant,
		appName: grant?.appName ?? null,
		authorizedBy: grant?.authorizedBy ?? null,
		connectedAt: grant?.createdAt.toISOString() ?? null,
		missingScopes: grant
			? ['custom_code:read', 'custom_code:write'].filter((s) => !grant.scopes.includes(s))
			: [],
		access: policy.customCode,
		admin: isAdmin(access.user),
		canPublish: policy.publishSite
	};
});

export interface RegisteredView extends RegisteredScript {
	kind: 'inline' | 'hosted';
	/** The code, for inline scripts registered here. */
	source: string | null;
}

/** The scripts registered to the site, and where they're applied. */
export const customCodeScripts = query(Id, async (siteId) => {
	const { client, wf } = await requireCustomCode(siteId, 'view');
	let registered: RegisteredScript[];
	let blocks: ScriptBlock[];
	try {
		[registered, blocks] = await Promise.all([
			registeredScripts(client, wf),
			scriptBlocks(client, wf)
		]);
	} catch (e) {
		explain(e);
	}
	const sources = await db()
		.select({
			scriptId: schema.customScripts.scriptId,
			version: schema.customScripts.version,
			source: schema.customScripts.source
		})
		.from(schema.customScripts)
		.where(eq(schema.customScripts.siteId, siteId));
	const scripts: RegisteredView[] = registered
		.map((r) => {
			const source =
				sources.find((s) => s.scriptId === r.id && s.version === r.version)?.source ?? null;
			return {
				...r,
				kind: source || onWebflowCdn(r.hostedLocation) ? ('inline' as const) : ('hosted' as const),
				source
			};
		})
		.sort(
			(a, b) =>
				a.displayName.localeCompare(b.displayName) ||
				(b.createdOn ?? '').localeCompare(a.createdOn ?? '')
		);
	return {
		registered: scripts,
		site: blocks.find((b) => b.pageId === null) ?? { pageId: null, scripts: [], lastUpdated: null },
		pages: blocks.filter((b) => b.pageId !== null && b.scripts.length)
	};
});

/** The site's pages, to add scripts to one and to name those that have some. */
export const customCodePages = query(Id, async (siteId) => {
	const { site, policy } = await requireSite(siteId);
	if (policy.customCode === 'none') {
		error(403, "Your role on this site doesn't include its custom code.");
	}
	return pagesOf(await clientForSite(site), site.webflowSiteId).catch(() => []);
});

const Entry = v.object({
	id: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
	version: v.pipe(v.string(), v.regex(SEMVER, 'Versions look like 1.0.0.')),
	location: v.picklist(['header', 'footer']),
	attributes: v.record(
		v.pipe(v.string(), v.regex(ATTRIBUTE_NAME, 'Attribute names are letters, digits, - and _.')),
		v.pipe(v.string(), v.maxLength(500, 'Attribute values are at most 500 characters.'))
	)
});
const Change = v.variant('kind', [
	v.object({ kind: v.literal('set'), entry: Entry, expected: v.nullable(Entry) }),
	v.object({
		kind: v.literal('remove'),
		id: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
		expected: v.nullable(Entry)
	})
]);

/**
 * Adds, changes or removes one script on the site (pageId null) or a page. The script must still
 * be as the person saw it; otherwise they get the current version to choose again.
 */
export const changeScripts = command(
	v.object({ siteId: Id, pageId: v.nullable(Id), change: Change }),
	async ({ siteId, pageId, change }) => {
		const { client, wf, site, user } = await requireCustomCode(siteId, 'edit');
		const entry = change.kind === 'set' ? change.entry : null;
		if (entry) {
			const names = Object.keys(entry.attributes);
			if (names.length > MAX_ATTRIBUTES) error(400, `At most ${MAX_ATTRIBUTES} attributes.`);
			const reserved = names.find((n) => RESERVED_ATTRIBUTES.includes(n.toLowerCase()));
			if (reserved) error(400, `Webflow sets “${reserved}” itself.`);
		}
		let page: { id: string; title: string; path: string } | null = null;
		if (pageId) {
			const pages = await pagesOf(await clientForSite(site), wf).catch(() => null);
			page = pages?.find((p) => p.id === pageId) ?? null;
			if (!page) error(404, 'That page isn’t on this site any more.');
		}
		try {
			if (entry) {
				const registered = await registeredScripts(client, wf);
				if (!registered.some((r) => r.id === entry.id && r.version === entry.version)) {
					error(400, 'That script version isn’t registered on this site any more.');
				}
			}
			const current = await appliedScripts(client, wf, pageId);
			const result = applyChange(current.scripts, change);
			if (result.kind === 'conflict')
				return { status: 'conflict' as const, current: result.current };
			if (result.kind === 'gone') {
				void customCodeScripts(siteId).refresh();
				return { status: 'gone' as const };
			}
			if (result.unchanged) return { status: 'ok' as const };
			await putScripts(client, wf, pageId, result.scripts);
		} catch (e) {
			if (e instanceof WebflowApiError) explain(e);
			throw e;
		}
		const id = change.kind === 'set' ? change.entry.id : change.id;
		await audit(db(), {
			actorUserId: user.id,
			action: change.kind === 'set' ? 'script.apply' : 'script.remove',
			siteId,
			target: id,
			data: {
				page: page ? page.path : null,
				...(entry ? { version: entry.version, location: entry.location } : {})
			}
		});
		await changed(siteId, user.id);
		void customCodeScripts(siteId).refresh();
		return { status: 'ok' as const };
	}
);

/** Puts a new version in the place of older ones of the same script, wherever they're applied. */
async function useEverywhere(client: WebflowClient, wf: string, script: RegisteredScript) {
	let places = 0;
	for (const block of await scriptBlocks(client, wf)) {
		const old = block.scripts.find((s) => s.id === script.id && s.version !== script.version);
		if (!old) continue;
		const scripts: AppliedScript[] = block.scripts.map((s) =>
			s.id === script.id ? { ...s, version: script.version } : s
		);
		await putScripts(client, wf, block.pageId, scripts);
		places++;
	}
	return places;
}

export const registerScript = command(
	v.object({
		siteId: Id,
		kind: v.picklist(['inline', 'hosted']),
		displayName: v.pipe(
			v.string(),
			v.trim(),
			v.regex(DISPLAY_NAME, 'Names are 1 to 50 letters, digits and spaces.')
		),
		version: v.pipe(v.string(), v.trim(), v.regex(SEMVER, 'Versions look like 1.0.0.')),
		source: v.optional(v.pipe(v.string(), v.maxLength(20_000))),
		url: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(2000))),
		canCopy: v.optional(v.boolean(), false),
		/** Use the new version wherever an older one of the script is applied. */
		replaceApplied: v.optional(v.boolean(), false)
	}),
	async ({ siteId, kind, displayName, version, source, url, canCopy, replaceApplied }) => {
		const { client, wf, user } = await requireCustomCode(siteId, 'edit');
		let code: string | null = null;
		let integrity: string | null = null;
		if (kind === 'inline') {
			code = inlineSource(source ?? '');
			if (code === null) error(400, 'Paste only JavaScript, without <script> tags in it.');
			if (!code) error(400, 'Paste the script’s code.');
			if (code.length > INLINE_LIMIT) {
				error(
					400,
					`Webflow takes inline scripts of up to ${INLINE_LIMIT} characters. Host longer ones and add them by address.`
				);
			}
		} else {
			if (!url) error(400, 'Give the script’s address.');
			const checked = await integrityOf(url, allowLocal());
			if ('error' in checked) error(400, checked.error);
			integrity = checked.hash;
		}
		let script: RegisteredScript;
		let places = 0;
		try {
			const existing = await registeredScripts(client, wf);
			if (existing.some((r) => r.id === idOf(displayName) && r.version === version)) {
				error(409, `${displayName} ${version} is already registered. Use a new version number.`);
			}
			script =
				kind === 'inline'
					? await registerInline(client, wf, { displayName, version, sourceCode: code!, canCopy })
					: await registerHosted(client, wf, {
							displayName,
							version,
							hostedLocation: url!,
							integrityHash: integrity!,
							canCopy
						});
			if (code !== null) {
				await db()
					.insert(schema.customScripts)
					.values({
						siteId,
						scriptId: script.id,
						version: script.version,
						source: code,
						createdBy: user.id
					})
					.onConflictDoNothing();
			}
			if (replaceApplied) places = await useEverywhere(client, wf, script);
		} catch (e) {
			if (e instanceof WebflowApiError) explain(e);
			throw e;
		}
		await audit(db(), {
			actorUserId: user.id,
			action: 'script.register',
			siteId,
			target: script.id,
			data: { name: displayName, version, kind, ...(url ? { url } : {}), updatedPlaces: places }
		});
		await changed(siteId, user.id);
		void customCodeScripts(siteId).refresh();
		return { id: script.id, version: script.version, places };
	}
);

/**
 * Whether a hosted script's file is still the one registered: if it changed, browsers refuse to
 * run it (the integrity hash no longer matches).
 */
export const checkHostedScript = command(
	v.object({
		siteId: Id,
		id: v.pipe(v.string(), v.maxLength(100)),
		version: v.pipe(v.string(), v.maxLength(100))
	}),
	async ({ siteId, id, version }) => {
		const { client, wf } = await requireCustomCode(siteId, 'view');
		let registered: RegisteredScript[];
		try {
			registered = await registeredScripts(client, wf);
		} catch (e) {
			explain(e);
		}
		const script = registered.find((r) => r.id === id && r.version === version);
		if (!script?.hostedLocation || !script.integrityHash)
			error(404, 'That script isn’t hosted elsewhere.');
		const now = await integrityOf(script.hostedLocation, allowLocal());
		if ('error' in now) return { status: 'error' as const, message: now.error };
		return { status: now.hash === script.integrityHash ? ('same' as const) : ('changed' as const) };
	}
);

// ------------------------------------------------------------ the form uploads script

const UPLOADS_NAME = 'Form uploads';

async function uploadsKey(siteId: string) {
	return (
		await db()
			.select({ publicKey: schema.formUploadSettings.publicKey })
			.from(schema.formUploadSettings)
			.where(eq(schema.formUploadSettings.siteId, siteId))
			.get()
	)?.publicKey;
}

/** Whether the form uploads script can be (or was) added through the Webflow app. */
export const uploadScriptStatus = query(Id, async (siteId) => {
	const { site, policy } = await requireSite(siteId);
	if (!policy.modules.forms) error(403, 'Your role does not include Forms.');
	const canInstall = policy.customCode === 'edit';
	if (!site.appGrantId || policy.customCode === 'none') {
		return { connected: !!site.appGrantId, canInstall, installed: false };
	}
	const key = await uploadsKey(siteId);
	const app = await appClientForSite(db(), site);
	if (!key || !app) return { connected: !!app, canInstall, installed: false };
	const ours = await db()
		.select({ version: schema.customScripts.version, source: schema.customScripts.source })
		.from(schema.customScripts)
		.where(
			and(
				eq(schema.customScripts.siteId, siteId),
				eq(schema.customScripts.scriptId, idOf(UPLOADS_NAME))
			)
		);
	const applied = await appliedScripts(app.client, site.webflowSiteId, null).catch(() => null);
	const installed = !!applied?.scripts.some(
		(s) =>
			s.id === idOf(UPLOADS_NAME) &&
			ours.some((o) => o.version === s.version && o.source.includes(key))
	);
	return { connected: true, canInstall, installed };
});

/** Registers a small loader for the uploads script and adds it to the end of every page. */
export const installUploadScript = command(Id, async (siteId) => {
	const { client, wf, user, policy } = await requireCustomCode(siteId, 'edit');
	if (!policy.modules.forms) error(403, 'Your role does not include Forms.');
	const key = await uploadsKey(siteId);
	if (!key) error(400, 'Save the upload settings first: that creates the script.');
	const loader = uploadLoader(`${getRequestEvent().url.origin}/api/form-uploads/${key}/script`);
	const id = idOf(UPLOADS_NAME);
	let version: string;
	try {
		const registered = (await registeredScripts(client, wf)).filter((r) => r.id === id);
		const ours = await db()
			.select({ version: schema.customScripts.version, source: schema.customScripts.source })
			.from(schema.customScripts)
			.where(and(eq(schema.customScripts.siteId, siteId), eq(schema.customScripts.scriptId, id)));
		const same = ours.find(
			(o) => o.source === loader && registered.some((r) => r.version === o.version)
		);
		if (same) version = same.version;
		else {
			version = nextVersion(registered.map((r) => r.version));
			const script = await registerInline(client, wf, {
				displayName: UPLOADS_NAME,
				version,
				sourceCode: loader,
				canCopy: false
			});
			await db()
				.insert(schema.customScripts)
				.values({
					siteId,
					scriptId: script.id,
					version: script.version,
					source: loader,
					createdBy: user.id
				})
				.onConflictDoNothing();
		}
		const current = await appliedScripts(client, wf, null);
		const before = current.scripts.find((s) => s.id === id) ?? null;
		const result = applyChange(current.scripts, {
			kind: 'set',
			entry: { id, version, location: 'footer', attributes: {} },
			expected: before
		});
		if (result.kind === 'ok' && !result.unchanged)
			await putScripts(client, wf, null, result.scripts);
	} catch (e) {
		if (e instanceof WebflowApiError) explain(e);
		throw e;
	}
	await audit(db(), {
		actorUserId: user.id,
		action: 'script.apply',
		siteId,
		target: id,
		data: { page: null, version, location: 'footer', uploads: true }
	});
	await changed(siteId, user.id);
	void uploadScriptStatus(siteId).refresh();
	void customCodeScripts(siteId).refresh();
	return { version };
});
