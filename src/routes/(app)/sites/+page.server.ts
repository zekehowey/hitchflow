import { fail } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { schema } from '#lib/server/db/index.js';
import { connectSites, inspectToken, requireAdmin, SCOPE_GROUPS } from '#lib/server/sites.js';
import { WebflowApiError } from '#lib/server/webflow/client.js';
import { newId } from '#lib/server/crypto.js';
import { formText } from '#lib/server/forms.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	requireAdmin(locals.user);
	const sites = await locals.db
		.select({
			id: schema.sites.id,
			name: schema.sites.name,
			webflowSiteId: schema.sites.webflowSiteId,
			region: schema.sites.region,
			scopes: schema.sites.scopes,
			rateLimit: schema.sites.rateLimit,
			createdAt: schema.sites.createdAt
		})
		.from(schema.sites)
		.orderBy(schema.sites.name);
	return { connected: sites, scopeGroups: SCOPE_GROUPS };
};

function readToken(form: FormData) {
	const token = formText(form, 'token').trim();
	const region = form.get('region') === 'eu' ? 'eu' : 'us';
	return { token, region } as const;
}

function explain(e: unknown) {
	if (e instanceof WebflowApiError) {
		if (e.isAuthError)
			return 'Webflow rejected that token. Check you copied all of it, and that it has not been revoked.';
		if (e.isForbidden)
			return 'The token is missing the sites:read scope. Generate a new one with at least sites:read.';
		return `Webflow said: ${e.message}`;
	}
	return 'Could not reach Webflow. Try again in a moment.';
}

export const actions: Actions = {
	inspect: async ({ request, locals }) => {
		requireAdmin(locals.user);
		const { token, region } = readToken(await request.formData());
		if (token.length < 20) return fail(400, { error: 'Paste the full API token.' });
		try {
			return { inspection: await inspectToken(token, region), region };
		} catch (e) {
			return fail(400, { error: explain(e) });
		}
	},
	connect: async ({ request, locals }) => {
		requireAdmin(locals.user);
		const form = await request.formData();
		const { token, region } = readToken(form);
		const siteIds = form.getAll('siteId').filter((v): v is string => typeof v === 'string');
		if (siteIds.length === 0) return fail(400, { error: 'Choose at least one site.' });
		try {
			// Re-inspect rather than trusting the browser's copy of the result.
			const inspection = await inspectToken(token, region);
			const count = await connectSites(locals.db, locals.user, {
				token,
				region,
				inspection,
				siteIds
			});
			return { connected: count };
		} catch (e) {
			return fail(400, { error: explain(e) });
		}
	},
	disconnect: async ({ request, locals }) => {
		requireAdmin(locals.user);
		const id = formText(await request.formData(), 'id');
		const site = await locals.db.select().from(schema.sites).where(eq(schema.sites.id, id)).get();
		if (!site) return fail(404, { error: 'Site not found.' });
		await locals.db.batch([
			locals.db.delete(schema.sites).where(eq(schema.sites.id, id)),
			locals.db.insert(schema.auditLog).values({
				id: newId(),
				actorUserId: locals.user.id,
				action: 'site.disconnect',
				target: site.webflowSiteId,
				data: { name: site.name }
			})
		]);
		return { disconnected: site.name };
	}
};
