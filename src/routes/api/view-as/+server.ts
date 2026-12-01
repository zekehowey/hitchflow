// Starts or ends "view as": an owner or admin previews the app as another person, read-only.
import { error, json } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { isAdminRole } from '#lib/access.js';
import { audit } from '#lib/server/audit.js';
import { schema } from '#lib/server/db/index.js';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ locals, request, url }) => {
	if (request.headers.get('origin') !== url.origin) error(403, 'Cross-origin request refused.');
	const actor = locals.viewAs?.actor ?? locals.user;
	const sessionId = locals.sessionId;
	if (!actor || !sessionId) error(401, 'Sign in first.');
	if (!isAdminRole(actor.role)) error(403, 'Only owners and admins can view as someone else.');

	const body = (await request.json().catch(() => ({}))) as { userId?: string | null };
	const userId = body.userId ?? null;
	if (userId) {
		if (userId === actor.id) error(400, "You can't view as yourself.");
		const target = await locals.db
			.select({ id: schema.users.id, name: schema.users.name, role: schema.users.role })
			.from(schema.users)
			.where(eq(schema.users.id, userId))
			.get();
		if (!target) error(404, 'Person not found.');
		if (target.role === 'owner' && actor.role !== 'owner') {
			error(403, 'Only owners can view as an owner.');
		}
		await audit(locals.db, {
			actorUserId: actor.id,
			action: 'user.view_as',
			target: target.id,
			data: { name: target.name }
		});
	}
	await locals.db
		.update(schema.sessions)
		.set({ viewAsUserId: userId })
		.where(eq(schema.sessions.id, sessionId));
	return json({ viewingAs: userId });
};
