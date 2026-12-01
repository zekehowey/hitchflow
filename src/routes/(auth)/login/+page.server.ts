import { fail, redirect } from '@sveltejs/kit';
import { count, eq, sql } from 'drizzle-orm';
import { isMigrated, schema } from '#lib/server/db/index.js';
import { passwordPepper } from '#lib/server/secrets.js';
import { hashPassword, verifyPassword } from '#lib/server/auth/password.js';
import { createSession } from '#lib/server/auth/session.js';
import { formText } from '#lib/server/forms.js';
import { clear, hit, limited, SIGN_IN } from '#lib/server/throttle.js';
import { audit } from '#lib/server/audit.js';
import type { Actions, PageServerLoad } from './$types';

/** Only same-site paths, so the login page cannot be used as an open redirect. */
function safeRedirect(target: string | null): string {
	return target && target.startsWith('/') && !target.startsWith('//') && !target.startsWith('/\\')
		? target
		: '/';
}

export const load: PageServerLoad = async ({ locals, url }) => {
	if (locals.user) redirect(303, safeRedirect(url.searchParams.get('redirectTo')));
	if (!(await isMigrated())) redirect(303, '/setup');
	const row = await locals.db.select({ n: count() }).from(schema.users).get();
	if ((row?.n ?? 0) === 0) redirect(303, '/setup');
	return {};
};

let dummyHash: Promise<string> | undefined;

export const actions: Actions = {
	default: async ({ request, locals, cookies, url, getClientAddress }) => {
		const form = await request.formData();
		const email = formText(form, 'email').trim().toLowerCase();
		const password = formText(form, 'password');
		const fail401 = () => fail(401, { email, error: 'Email or password is incorrect.' });
		if (!email || !password) return fail401();

		const ip = getClientAddress();
		const emailKey = SIGN_IN.emailKey(email);
		const ipKey = SIGN_IN.ipKey(ip);
		if (
			(await limited(locals.db, emailKey, SIGN_IN.maxPerEmail)) ||
			(await limited(locals.db, ipKey, SIGN_IN.maxPerIp))
		) {
			return fail(429, {
				email,
				error: 'Too many attempts. Wait 15 minutes, or ask an admin to reset your password.'
			});
		}

		const pepper = await passwordPepper();
		const user = await locals.db
			.select({
				id: schema.users.id,
				disabledAt: schema.users.disabledAt,
				hash: schema.passwordCredentials.hash
			})
			.from(schema.users)
			.leftJoin(schema.passwordCredentials, eq(schema.passwordCredentials.userId, schema.users.id))
			.where(eq(sql`lower(${schema.users.email})`, email))
			.get();

		// Spend the same time whether or not the account exists.
		dummyHash ??= hashPassword('not-a-real-password', pepper);
		const ok = await verifyPassword(password, pepper, user?.hash ?? (await dummyHash));
		if (!user || !user.hash || !ok || user.disabledAt) {
			const [byEmail] = await Promise.all([
				hit(locals.db, emailKey, SIGN_IN.windowMs),
				hit(locals.db, ipKey, SIGN_IN.windowMs)
			]);
			if (byEmail.count === SIGN_IN.maxPerEmail) {
				await audit(locals.db, {
					actorUserId: user?.id ?? null,
					action: 'signin.locked',
					target: email,
					ip
				});
			}
			return fail401();
		}
		await clear(locals.db, emailKey);

		await createSession(locals.db, cookies, url, user.id, {
			ip: getClientAddress(),
			userAgent: request.headers.get('user-agent')
		});
		redirect(303, safeRedirect(url.searchParams.get('redirectTo')));
	}
};
