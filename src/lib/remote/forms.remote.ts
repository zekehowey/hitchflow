// Forms and their submissions, from the D1 copy (see server/forms/mirror.ts): list, search,
// export, edit hidden fields, delete.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import * as v from 'valibot';
import { requireSite } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { schema } from '#lib/server/db/index.js';
import { publish } from '#lib/server/realtime.js';
import { FORMS_STALE_MS, refreshForms } from '#lib/server/forms/mirror.js';
import { clientForSite } from '#lib/server/webflow/access.js';
import { WebflowApiError } from '#lib/server/webflow/client.js';
import { topics } from '#lib/realtime/protocol.js';

const SiteId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
const WfId = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,64}$/));
const PAGE = 50;

const db = () => getRequestEvent().locals.db;

async function requireForms(siteId: string) {
	const access = await requireSite(siteId);
	if (!access.policy.modules.forms) error(403, 'Your role does not include Forms.');
	return {
		...access,
		client: await clientForSite(access.site),
		// Deleting submissions loses them for good: site managers and admins only.
		canDelete: access.policy.people
	};
}

function explain(e: unknown): never {
	if (e instanceof WebflowApiError) {
		if (e.isAuthError) error(400, "Webflow rejected this site's token. Reconnect the site.");
		if (e.isForbidden) {
			error(
				403,
				"This site's Webflow token can't change form submissions. Reconnect it with forms:write."
			);
		}
		if (e.status === 404) error(404, 'That submission is gone from Webflow.');
		if (e.status === 429) error(429, 'Webflow is busy for this site. Try again in a moment.');
		error(e.status >= 500 ? 502 : 400, `Webflow said: ${e.message}`);
	}
	throw e;
}

const refreshing = new Map<string, Promise<unknown>>();

/** Refreshes the copy when stale; false when the token can't read forms. */
async function ensureFresh(access: Awaited<ReturnType<typeof requireForms>>, force = false) {
	const { site, client } = access;
	if (!force && site.formsSyncedAt && Date.now() - site.formsSyncedAt.getTime() <= FORMS_STALE_MS) {
		return true;
	}
	let run = refreshing.get(site.id);
	if (!run) {
		run = refreshForms(db(), client, site).finally(() => refreshing.delete(site.id));
		refreshing.set(site.id, run);
	}
	try {
		await run;
		return true;
	} catch (e) {
		if (e instanceof WebflowApiError && e.isForbidden) return false;
		if (!site.formsSyncedAt || force) explain(e);
		return true;
	}
}

export const listForms = query(SiteId, async (siteId) => {
	const access = await requireForms(siteId);
	if (!(await ensureFresh(access))) return { available: false as const, forms: [] };
	const f = schema.wfForms;
	const s = schema.wfFormSubmissions;
	const rows = await db()
		.select({
			id: f.id,
			name: f.name,
			pageName: f.pageName,
			count: sql<number>`(select count(*) from ${s} where ${s.siteId} = "wf_forms"."site_id" and ${s.formId} = "wf_forms"."id")`,
			last: sql<
				number | null
			>`(select max(${s.submittedAt}) from ${s} where ${s.siteId} = "wf_forms"."site_id" and ${s.formId} = "wf_forms"."id")`
		})
		.from(f)
		.where(eq(f.siteId, siteId))
		.orderBy(asc(f.name));
	return {
		available: true as const,
		forms: rows.map((r) => ({
			...r,
			last: r.last ? new Date(r.last).toISOString() : null
		}))
	};
});

async function formOf(siteId: string, formId: string) {
	const form = await db()
		.select()
		.from(schema.wfForms)
		.where(and(eq(schema.wfForms.siteId, siteId), eq(schema.wfForms.id, formId)))
		.get();
	if (!form) error(404, 'Form not found.');
	return form;
}

/** Columns in the form's order: what visitors fill in, then hidden fields. */
function columns(form: schema.WfForm, rows: { data: Record<string, unknown> }[]) {
	const declared = Object.values(form.fields);
	const names = [
		...declared.filter((f) => f.userVisible).map((f) => f.displayName),
		...declared.filter((f) => !f.userVisible).map((f) => f.displayName)
	];
	// Keys submitted but not (or no longer) on the form still show, at the end.
	for (const row of rows)
		for (const key of Object.keys(row.data)) if (!names.includes(key)) names.push(key);
	const hidden = new Set(declared.filter((f) => !f.userVisible).map((f) => f.displayName));
	return [...new Set(names)].map((name) => ({ name, hidden: hidden.has(name) }));
}

const searchWhere = (q: string | undefined) =>
	q?.trim()
		? [
				sql`lower(${schema.wfFormSubmissions.data}) like ${`%${q
					.trim()
					.toLowerCase()
					.replace(/[\\%_]/g, (c) => `\\${c}`)}%`} escape '\\'`
			]
		: [];

export const listSubmissions = query(
	v.object({
		siteId: SiteId,
		formId: WfId,
		q: v.optional(v.pipe(v.string(), v.maxLength(200))),
		offset: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)), 0)
	}),
	async ({ siteId, formId, q, offset }) => {
		const access = await requireForms(siteId);
		await ensureFresh(access);
		const form = await formOf(siteId, formId);
		const s = schema.wfFormSubmissions;
		const where = and(eq(s.siteId, siteId), eq(s.formId, formId), ...searchWhere(q));
		const [rows, count] = await Promise.all([
			db()
				.select()
				.from(s)
				.where(where)
				.orderBy(desc(s.submittedAt), asc(s.id))
				.limit(PAGE)
				.offset(offset),
			db()
				.select({ n: sql<number>`count(*)` })
				.from(s)
				.where(where)
				.get()
		]);
		return {
			form: { id: form.id, name: form.name, pageName: form.pageName },
			columns: columns(form, rows),
			rows: rows.map((r) => ({ id: r.id, submittedAt: r.submittedAt.toISOString(), data: r.data })),
			total: count?.n ?? 0,
			pageSize: PAGE,
			canDelete: access.canDelete,
			syncedAt: access.site.formsSyncedAt?.toISOString() ?? null
		};
	}
);

/** Every matching submission, for a CSV export (up to 10,000). */
export const exportSubmissions = query(
	v.object({ siteId: SiteId, formId: WfId, q: v.optional(v.pipe(v.string(), v.maxLength(200))) }),
	async ({ siteId, formId, q }) => {
		await requireForms(siteId);
		const form = await formOf(siteId, formId);
		const s = schema.wfFormSubmissions;
		const rows = await db()
			.select()
			.from(s)
			.where(and(eq(s.siteId, siteId), eq(s.formId, formId), ...searchWhere(q)))
			.orderBy(desc(s.submittedAt))
			.limit(10_000);
		return {
			name: form.name,
			columns: columns(form, rows),
			rows: rows.map((r) => ({ id: r.id, submittedAt: r.submittedAt.toISOString(), data: r.data }))
		};
	}
);

export const refreshSubmissions = command(SiteId, async (siteId) => {
	const access = await requireForms(siteId);
	await ensureFresh(access, true);
	await publish(`site:${siteId}`, [topics.forms(siteId)], access.user.id);
});

/** Hidden fields are the only part of a submission Webflow lets apps change. */
export const updateHiddenFields = command(
	v.object({
		siteId: SiteId,
		submissionId: WfId,
		data: v.record(v.pipe(v.string(), v.maxLength(200)), v.pipe(v.string(), v.maxLength(5000)))
	}),
	async ({ siteId, submissionId, data }) => {
		const { site, client, user } = await requireForms(siteId);
		const s = schema.wfFormSubmissions;
		const row = await db()
			.select()
			.from(s)
			.where(and(eq(s.siteId, siteId), eq(s.id, submissionId)))
			.get();
		if (!row) error(404, 'Submission not found.');
		const form = await formOf(siteId, row.formId);
		const hidden = new Set(
			Object.values(form.fields)
				.filter((f) => !f.userVisible)
				.map((f) => f.displayName)
		);
		const refused = Object.keys(data).filter((k) => !hidden.has(k));
		if (refused.length)
			error(400, `Only hidden fields can be changed (not ${refused.join(', ')}).`);
		try {
			await client.request(
				'PATCH',
				`/sites/${encodeURIComponent(site.webflowSiteId)}/form_submissions/${encodeURIComponent(submissionId)}`,
				{ body: { formSubmissionData: data } }
			);
		} catch (e) {
			explain(e);
		}
		await db()
			.update(s)
			.set({ data: { ...row.data, ...data } })
			.where(and(eq(s.siteId, siteId), eq(s.id, submissionId)));
		await audit(db(), {
			actorUserId: user.id,
			action: 'form.submission.update',
			siteId,
			target: submissionId,
			data: { form: form.name, fields: Object.keys(data) }
		});
		await publish(`site:${siteId}`, [topics.forms(siteId)], user.id);
	}
);

export const deleteSubmissions = command(
	v.object({ siteId: SiteId, ids: v.pipe(v.array(WfId), v.minLength(1), v.maxLength(100)) }),
	async ({ siteId, ids }) => {
		const { site, client, user, canDelete } = await requireForms(siteId);
		if (!canDelete) error(403, 'Only site managers and admins can delete submissions.');
		const deleted: string[] = [];
		let failed = 0;
		for (const id of ids) {
			try {
				await client.request(
					'DELETE',
					`/sites/${encodeURIComponent(site.webflowSiteId)}/form_submissions/${encodeURIComponent(id)}`
				);
				deleted.push(id);
			} catch (e) {
				if (e instanceof WebflowApiError && e.status === 404) deleted.push(id);
				else failed++;
			}
		}
		if (deleted.length) {
			// In parts: D1 binds at most 100 parameters per statement.
			for (let i = 0; i < deleted.length; i += 90) {
				await db()
					.delete(schema.wfFormSubmissions)
					.where(
						and(
							eq(schema.wfFormSubmissions.siteId, siteId),
							inArray(schema.wfFormSubmissions.id, deleted.slice(i, i + 90))
						)
					);
			}
			await audit(db(), {
				actorUserId: user.id,
				action: 'form.submission.delete',
				siteId,
				data: { count: deleted.length }
			});
			await publish(`site:${siteId}`, [topics.forms(siteId)], user.id);
		}
		return { deleted: deleted.length, failed };
	}
);
