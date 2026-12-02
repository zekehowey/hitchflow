// The forms mirror: a D1 copy of a site's forms and their submissions, for searching and
// exporting. Refreshed when the inbox opens and the copy is a couple of minutes old; new
// submissions also arrive by webhook (form_submission).
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { schema } from '../db';
import type { WebflowClient } from '../webflow/client';

type Db = DrizzleD1Database<typeof schema>;

export const FORMS_STALE_MS = 2 * 60_000;
const CAP = 10_000;

interface WebflowForm {
	id: string;
	displayName?: string;
	pageId?: string | null;
	pageName?: string | null;
	fields?: Record<string, { displayName?: string; type?: string; userVisible?: boolean }>;
}

interface WebflowSubmission {
	id: string;
	formId?: string;
	dateSubmitted?: string;
	formResponse?: Record<string, unknown>;
}

function chunk<T>(list: T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
	return out;
}

const formRow = (siteId: string, f: WebflowForm): typeof schema.wfForms.$inferInsert => ({
	siteId,
	id: f.id,
	name: f.displayName || 'Untitled form',
	pageId: f.pageId ?? null,
	pageName: f.pageName ?? null,
	fields: Object.fromEntries(
		Object.entries(f.fields ?? {}).map(([id, field]) => [
			id,
			{
				displayName: field.displayName ?? id,
				type: field.type ?? 'Plain',
				userVisible: field.userVisible !== false
			}
		])
	)
});

export const submissionRow = (
	siteId: string,
	formId: string,
	s: WebflowSubmission
): typeof schema.wfFormSubmissions.$inferInsert => ({
	siteId,
	id: s.id,
	formId,
	submittedAt: s.dateSubmitted ? new Date(s.dateSubmitted) : new Date(),
	data: s.formResponse ?? {}
});

async function insertSubmissions(db: Db, rows: (typeof schema.wfFormSubmissions.$inferInsert)[]) {
	// 5 columns: 20 rows stay under D1's 100 bound parameters.
	for (const part of chunk(rows, 20)) {
		await db
			.insert(schema.wfFormSubmissions)
			.values(part)
			.onConflictDoUpdate({
				target: [schema.wfFormSubmissions.siteId, schema.wfFormSubmissions.id],
				set: { data: sql`excluded.data` }
			});
	}
}

async function syncForm(db: Db, client: WebflowClient, site: schema.Site, formId: string) {
	const path = `/sites/${encodeURIComponent(site.webflowSiteId)}/forms/${encodeURIComponent(formId)}/submissions`;
	const first = await client.request<{
		formSubmissions?: WebflowSubmission[];
		pagination?: { total?: number };
	}>('GET', path, { query: { limit: 100, offset: 0 }, priority: 'background' });
	const page = first.formSubmissions ?? [];
	const total = first.pagination?.total ?? page.length;
	const s = schema.wfFormSubmissions;
	const have = await db
		.select({ n: sql<number>`count(*)` })
		.from(s)
		.where(and(eq(s.siteId, site.id), eq(s.formId, formId)))
		.get();
	let known = 0;
	for (const part of chunk(
		page.map((p) => p.id),
		90
	)) {
		const rows = await db
			.select({ id: s.id })
			.from(s)
			.where(and(eq(s.siteId, site.id), inArray(s.id, part)));
		known += rows.length;
	}
	// Same count and nothing new on the first page: the copy is current.
	if (have?.n === total && known === page.length) return;

	const all = [...page];
	for (let offset = 100; offset < Math.min(total, CAP); offset += 100) {
		const next = await client.request<{ formSubmissions?: WebflowSubmission[] }>('GET', path, {
			query: { limit: 100, offset },
			priority: 'background'
		});
		all.push(...(next.formSubmissions ?? []));
		if ((next.formSubmissions?.length ?? 0) < 100) break;
	}
	await insertSubmissions(
		db,
		all.map((x) => submissionRow(site.id, formId, x))
	);
	// Submissions deleted in Webflow leave the copy too.
	const ids = new Set(all.map((x) => x.id));
	const rows = await db
		.select({ id: s.id })
		.from(s)
		.where(and(eq(s.siteId, site.id), eq(s.formId, formId)));
	const gone = rows.map((r) => r.id).filter((id) => !ids.has(id));
	for (const part of chunk(gone, 90)) {
		await db.delete(s).where(and(eq(s.siteId, site.id), inArray(s.id, part)));
	}
}

/** Brings forms and submissions up to date with Webflow. */
export async function refreshForms(db: Db, client: WebflowClient, site: schema.Site) {
	const list = await client.request<{ forms?: WebflowForm[] }>(
		'GET',
		`/sites/${encodeURIComponent(site.webflowSiteId)}/forms`,
		{ query: { limit: 100 }, priority: 'background' }
	);
	const forms = list.forms ?? [];
	const statements = [
		db.delete(schema.wfForms).where(eq(schema.wfForms.siteId, site.id)),
		...chunk(forms, 15).map((rows) =>
			db.insert(schema.wfForms).values(rows.map((f) => formRow(site.id, f)))
		)
	];
	await db.batch(statements as [(typeof statements)[number], ...typeof statements]);
	for (const form of forms) await syncForm(db, client, site, form.id);
	await db
		.update(schema.sites)
		.set({ formsSyncedAt: new Date() })
		.where(eq(schema.sites.id, site.id));
	return { forms: forms.length };
}

export interface FormDelivery {
	id: string;
	formId: string;
	/** The form's name, when Webflow sends it. */
	name: string | null;
	submittedAt: string | null;
	data: Record<string, unknown>;
}

/** A form_submission webhook body, or null for anything else. */
export function parseFormDelivery(body: string): FormDelivery | null {
	let parsed: { triggerType?: string; payload?: Record<string, unknown> };
	try {
		parsed = JSON.parse(body) as typeof parsed;
	} catch {
		return null;
	}
	const p = parsed.payload ?? {};
	if (parsed.triggerType !== 'form_submission') return null;
	if (typeof p.id !== 'string' || typeof p.formId !== 'string') return null;
	return {
		id: p.id,
		formId: p.formId,
		name: typeof p.name === 'string' ? p.name : null,
		submittedAt: typeof p.submittedAt === 'string' ? p.submittedAt : null,
		data: p.data && typeof p.data === 'object' ? (p.data as Record<string, unknown>) : {}
	};
}

export async function recordDelivery(db: Db, siteId: string, d: FormDelivery) {
	await insertSubmissions(db, [
		submissionRow(siteId, d.formId, {
			id: d.id,
			dateSubmitted: d.submittedAt ?? undefined,
			formResponse: d.data
		})
	]);
}
