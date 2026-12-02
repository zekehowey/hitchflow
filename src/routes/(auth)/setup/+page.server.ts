import { fail, redirect } from '@sveltejs/kit';
import * as v from 'valibot';
import { count } from 'drizzle-orm';
import { isMigrated, schema } from '#lib/server/db/index.js';
import { appSecret, passwordPepper } from '#lib/server/secrets.js';
import { newId } from '#lib/server/crypto.js';
import { hashPassword, passwordProblem } from '#lib/server/auth/password.js';
import { createSession } from '#lib/server/auth/session.js';
import { createFirstOwner } from '#lib/server/auth/first-owner.js';
import { formText } from '#lib/server/forms.js';
import type { Actions, PageServerLoad } from './$types';

async function hasUsers(db: App.Locals['db']) {
	const row = await db.select({ n: count() }).from(schema.users).get();
	return (row?.n ?? 0) > 0;
}

export const load: PageServerLoad = async ({ locals }) => {
	const migrated = await isMigrated();
	if (migrated && (await hasUsers(locals.db))) redirect(303, locals.user ? '/' : '/login');
	return { migrated, secretConfigured: appSecret() !== null };
};

const SetupSchema = v.object({
	name: v.pipe(v.string(), v.trim(), v.minLength(1, 'Enter your name.'), v.maxLength(100)),
	email: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email('Enter a valid email address.')),
	password: v.string()
});

export const actions: Actions = {
	default: async ({ request, locals, cookies, url, getClientAddress }) => {
		const data = await request.formData();
		const form = Object.fromEntries(data);
		const parsed = v.safeParse(SetupSchema, form);
		const values = { name: formText(data, 'name'), email: formText(data, 'email') };
		if (!parsed.success) return fail(400, { ...values, error: parsed.issues[0].message });

		const problem = passwordProblem(parsed.output.password);
		if (problem) return fail(400, { ...values, error: problem });
		if (await hasUsers(locals.db)) redirect(303, '/login');

		const userId = newId();
		const hash = await hashPassword(parsed.output.password, await passwordPepper());
		const created = await createFirstOwner(locals.db, {
			id: userId,
			email: parsed.output.email,
			name: parsed.output.name,
			hash,
			ip: getClientAddress()
		});
		if (!created) redirect(303, '/login');
		await createSession(locals.db, cookies, url, userId, {
			ip: getClientAddress(),
			userAgent: request.headers.get('user-agent')
		});
		redirect(303, '/');
	}
};
