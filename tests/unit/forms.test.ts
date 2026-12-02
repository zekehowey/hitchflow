// The forms copy, against the mock Webflow API and a real SQLite database.
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import * as schema from '../../src/lib/server/db/schema';
import { parseFormDelivery, recordDelivery, refreshForms } from '../../src/lib/server/forms/mirror';
import { SITE, WF_SITE, connected } from './cms-fixture';

describe('forms copy', () => {
	it('copies forms and submissions, catches up, and follows deletions', async () => {
		const { db, client, mock } = await connected();
		const site = (await db.select().from(schema.sites).where(eq(schema.sites.id, SITE)).get())!;
		expect(await refreshForms(db, client, site)).toEqual({ forms: 2 });
		const forms = await db.select().from(schema.wfForms);
		const contact = forms.find((f) => f.name === 'Contact')!;
		expect(
			Object.values(contact.fields)
				.filter((f) => !f.userVisible)
				.map((f) => f.displayName)
		).toEqual(['Status']);
		const count = async (formId: string) =>
			(
				await db
					.select()
					.from(schema.wfFormSubmissions)
					.where(
						and(
							eq(schema.wfFormSubmissions.siteId, SITE),
							eq(schema.wfFormSubmissions.formId, formId)
						)
					)
			).length;
		expect(await count(contact.id)).toBe(25);

		// A visitor submits; the next refresh picks it up.
		const visitor = await mock.fetch('https://mock.webflow.test/site/forms/Contact', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ Name: 'New Person', Email: 'new@example.com' })
		});
		expect(visitor.ok).toBe(true);
		const calls = mock.log.length;
		await refreshForms(db, client, site);
		expect(await count(contact.id)).toBe(26);

		// Nothing changed: the newsletter form is checked with one request.
		const before = mock.log.length;
		await refreshForms(db, client, site);
		expect(mock.log.length - before).toBeLessThanOrEqual(3);
		expect(calls).toBeGreaterThan(0);

		// Deleted in Webflow: gone from the copy after a refresh.
		const listed = (await (
			await mock.fetch(
				`https://mock.webflow.test/v2/sites/${WF_SITE}/forms/${contact.id}/submissions?limit=1`,
				{ headers: { authorization: 'Bearer t' } }
			)
		).json()) as { formSubmissions: { id: string }[] };
		await mock.fetch(
			`https://mock.webflow.test/v2/sites/${WF_SITE}/form_submissions/${listed.formSubmissions[0].id}`,
			{ method: 'DELETE', headers: { authorization: 'Bearer t' } }
		);
		await refreshForms(db, client, site);
		expect(await count(contact.id)).toBe(25);
	});

	it('records form_submission webhook deliveries', async () => {
		const { db } = await connected();
		const body = JSON.stringify({
			triggerType: 'form_submission',
			payload: {
				id: 'sub-1',
				formId: 'form-1',
				name: 'Contact',
				submittedAt: '2026-12-01T10:00:00.000Z',
				data: { Email: 'a@example.com' }
			}
		});
		const delivery = parseFormDelivery(body)!;
		expect(delivery).toEqual({
			id: 'sub-1',
			formId: 'form-1',
			name: 'Contact',
			submittedAt: '2026-12-01T10:00:00.000Z',
			data: { Email: 'a@example.com' }
		});
		await recordDelivery(db, SITE, delivery);
		await recordDelivery(db, SITE, delivery);
		const rows = await db.select().from(schema.wfFormSubmissions);
		expect(rows).toHaveLength(1);
		expect(rows[0].data).toEqual({ Email: 'a@example.com' });
		expect(
			parseFormDelivery(
				JSON.stringify({ triggerType: 'collection_item_changed', payload: { id: 'x' } })
			)
		).toBeNull();
		expect(parseFormDelivery('not json')).toBeNull();
	});
});
