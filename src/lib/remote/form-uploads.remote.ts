// Settings and housekeeping for form file uploads (see worker/form-uploads-route.ts).
import { command, query, getRequestEvent } from '$app/server';
import { env } from 'cloudflare:workers';
import { error } from '@sveltejs/kit';
import { and, desc, eq, inArray } from 'drizzle-orm';
import * as v from 'valibot';
import { requireSite } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { newId } from '#lib/server/crypto.js';
import { schema } from '#lib/server/db/index.js';
import { publish } from '#lib/server/realtime.js';
import { fetchPublic, textPrefix } from '#lib/server/public-fetch.js';
import {
	ALL_KINDS,
	DEFAULT_KINDS,
	KINDS,
	MAX_MB,
	allowedOrigins,
	fileUrl,
	r2Key
} from '#lib/server/forms/uploads.js';
import { topics } from '#lib/realtime/protocol.js';

const SiteId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const db = () => getRequestEvent().locals.db;
const envVar = (name: string) => (env as unknown as Record<string, string | undefined>)[name];

async function requireUploads(siteId: string) {
	const access = await requireSite(siteId);
	if (!access.policy.modules.forms) error(403, 'Your role does not include Forms.');
	return { ...access, canEdit: access.policy.people };
}

async function settingsOf(siteId: string) {
	return db()
		.select()
		.from(schema.formUploadSettings)
		.where(eq(schema.formUploadSettings.siteId, siteId))
		.get();
}

export const uploadSettings = query(SiteId, async (siteId) => {
	const { site, canEdit } = await requireUploads(siteId);
	const settings = await settingsOf(siteId);
	const forms = await db()
		.select({ name: schema.wfForms.name })
		.from(schema.wfForms)
		.where(eq(schema.wfForms.siteId, siteId));
	const origins = [
		...(site.shortName ? [`https://${site.shortName}.webflow.io`] : []),
		...(site.domainsCache ?? []).map((d) => `https://${d.url.replace(/^https?:\/\//, '')}`)
	];
	return {
		canEdit,
		kinds: ALL_KINDS.map((k) => ({ id: k, label: KINDS[k].label })),
		maxAllowedMb: MAX_MB,
		turnstile: !!envVar('TURNSTILE_SITE_KEY') && !!envVar('TURNSTILE_SECRET_KEY'),
		forms: [...new Set(forms.map((f) => f.name))].sort(),
		origins,
		settings: {
			enabled: settings?.enabled ?? false,
			maxMb: settings?.maxMb ?? 10,
			kinds: settings?.kinds ?? DEFAULT_KINDS,
			retentionDays: settings?.retentionDays ?? null,
			perForm: settings?.perForm ?? {},
			extraOrigins: settings?.extraOrigins ?? []
		},
		// A path: queries can't read the request URL, so the page adds its own origin.
		scriptPath: settings ? `/api/form-uploads/${settings.publicKey}/script` : null
	};
});

const Kinds = v.pipe(
	v.array(v.picklist(ALL_KINDS)),
	v.minLength(1, 'Allow at least one kind of file.')
);
const Origin = v.pipe(
	v.string(),
	v.trim(),
	v.regex(
		/^https?:\/\/[a-z0-9.-]+(:\d+)?$/i,
		'Origins look like https://www.example.com (no path).'
	)
);

export const saveUploadSettings = command(
	v.object({
		siteId: SiteId,
		enabled: v.boolean(),
		maxMb: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_MB)),
		kinds: Kinds,
		retentionDays: v.nullable(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(3650))),
		perForm: v.record(
			v.pipe(v.string(), v.maxLength(100)),
			v.object({
				maxMb: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_MB))),
				kinds: v.optional(v.array(v.picklist(ALL_KINDS)))
			})
		),
		extraOrigins: v.pipe(v.array(Origin), v.maxLength(20))
	}),
	async ({ siteId, ...values }) => {
		const { canEdit, user } = await requireUploads(siteId);
		if (!canEdit) error(403, 'Only site managers and admins change upload settings.');
		const existing = await settingsOf(siteId);
		const row = {
			...values,
			extraOrigins: values.extraOrigins.map((o) => o.replace(/\/$/, '')),
			updatedAt: new Date()
		};
		if (existing) {
			await db()
				.update(schema.formUploadSettings)
				.set(row)
				.where(eq(schema.formUploadSettings.siteId, siteId));
		} else {
			await db()
				.insert(schema.formUploadSettings)
				.values({ siteId, publicKey: newId(), ...row });
		}
		await audit(db(), {
			actorUserId: user.id,
			action: 'form.uploads.settings',
			siteId,
			data: { enabled: values.enabled, maxMb: values.maxMb, kinds: values.kinds }
		});
		void uploadSettings(siteId).refresh();
	}
);

/** Looks for the script on the site's published pages (or one page given). */
export const checkInstall = command(
	v.object({ siteId: SiteId, url: v.optional(v.pipe(v.string(), v.trim(), v.url())) }),
	async ({ siteId, url }) => {
		const { site } = await requireUploads(siteId);
		const settings = await settingsOf(siteId);
		if (!settings) error(400, 'Save the settings first: that creates the script.');
		const allowLocal = envVar('REVIEW_ALLOW_PRIVATE') === 'true';
		const allowed = allowedOrigins(site, settings, allowLocal);
		const targets = url
			? [url]
			: [
					...(site.shortName ? [`https://${site.shortName}.webflow.io/`] : []),
					...(site.domainsCache ?? []).map((d) => `https://${d.url.replace(/^https?:\/\//, '')}/`)
				];
		const needle = `/api/form-uploads/${settings.publicKey}/script`;
		const results = [];
		for (const target of targets.slice(0, 6)) {
			const origin = new URL(target).origin;
			if (!allowed(origin)) {
				results.push({ url: target, state: 'not-allowed' as const });
				continue;
			}
			try {
				const fetched = await fetchPublic(target, {
					allowLocal,
					timeoutMs: 8000,
					headers: { accept: 'text/html' }
				});
				if (!fetched.ok) {
					results.push({ url: target, state: 'unreachable' as const });
					continue;
				}
				const html = await textPrefix(fetched.response, 2_000_000);
				results.push({
					url: target,
					state: html.includes(needle) ? ('found' as const) : ('missing' as const)
				});
			} catch {
				results.push({ url: target, state: 'unreachable' as const });
			}
		}
		return { results };
	}
);

async function withLinks(siteId: string, rows: schema.FormUpload[]) {
	const settings = await settingsOf(siteId);
	return Promise.all(
		rows.map(async (r) => ({
			id: r.id,
			name: r.name,
			type: r.type,
			size: r.size,
			status: r.status,
			formName: r.formName,
			createdAt: r.createdAt.toISOString(),
			url:
				settings && r.status !== 'deleted'
					? // Relative: these links are opened from the app itself.
						await fileUrl('', settings.publicKey, r.id, r.name)
					: null
		}))
	);
}

export const recentUploads = query(SiteId, async (siteId) => {
	await requireUploads(siteId);
	const rows = await db()
		.select()
		.from(schema.formUploads)
		.where(eq(schema.formUploads.siteId, siteId))
		.orderBy(desc(schema.formUploads.createdAt))
		.limit(50);
	return withLinks(siteId, rows);
});

/** The files linked from one submission, for the inbox. */
export const uploadsFor = query(
	v.object({
		siteId: SiteId,
		ids: v.pipe(v.array(v.pipe(v.string(), v.regex(/^[\w-]{8,64}$/))), v.maxLength(50))
	}),
	async ({ siteId, ids }) => {
		const { canEdit } = await requireUploads(siteId);
		if (!ids.length) return { files: [], canDelete: canEdit };
		const rows = await db()
			.select()
			.from(schema.formUploads)
			.where(and(eq(schema.formUploads.siteId, siteId), inArray(schema.formUploads.id, ids)));
		return { files: await withLinks(siteId, rows), canDelete: canEdit };
	}
);

export const deleteUpload = command(
	v.object({ siteId: SiteId, id: v.pipe(v.string(), v.regex(/^[\w-]{8,64}$/)) }),
	async ({ siteId, id }) => {
		const { canEdit, user } = await requireUploads(siteId);
		if (!canEdit) error(403, 'Only site managers and admins can delete uploaded files.');
		const row = await db()
			.select()
			.from(schema.formUploads)
			.where(and(eq(schema.formUploads.siteId, siteId), eq(schema.formUploads.id, id)))
			.get();
		if (!row) error(404, 'File not found.');
		await env.FILES.delete(r2Key(siteId, id));
		await db()
			.update(schema.formUploads)
			.set({ status: 'deleted', deletedAt: new Date() })
			.where(eq(schema.formUploads.id, id));
		await audit(db(), {
			actorUserId: user.id,
			action: 'form.uploads.delete',
			siteId,
			target: id,
			data: { name: row.name }
		});
		await publish(`site:${siteId}`, [topics.forms(siteId)], user.id);
	}
);
