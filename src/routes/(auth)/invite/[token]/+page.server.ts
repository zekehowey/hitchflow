import { fail, redirect } from '@sveltejs/kit';
import { eq, inArray } from 'drizzle-orm';
import * as v from 'valibot';
import { runBatch, schema } from '#lib/server/db/index.js';
import { newId } from '#lib/server/crypto.js';
import { formText } from '#lib/server/forms.js';
import { passwordPepper } from '#lib/server/secrets.js';
import { hashPassword, passwordProblem } from '#lib/server/auth/password.js';
import { createSession } from '#lib/server/auth/session.js';
import { auditInsert } from '#lib/server/audit.js';
import {
	findInviteByToken,
	findUserByEmail,
	inviteStatus,
	membershipStatements
} from '#lib/server/invites.js';
import { accessChanged, publish } from '#lib/server/realtime.js';
import { topics } from '#lib/realtime/protocol.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, locals }) => {
	const invite = await findInviteByToken(locals.db, params.token);
	if (!invite) return { status: 'invalid' as const };
	const status = inviteStatus(invite);
	if (status !== 'pending') return { status };
	const [inviter, sites, existing] = await Promise.all([
		invite.invitedBy
			? locals.db
					.select({ name: schema.users.name })
					.from(schema.users)
					.where(eq(schema.users.id, invite.invitedBy))
					.get()
			: null,
		invite.sites.length
			? locals.db
					.select({ name: schema.sites.name })
					.from(schema.sites)
					.where(
						inArray(
							schema.sites.id,
							invite.sites.map((s) => s.siteId)
						)
					)
			: [],
		findUserByEmail(locals.db, invite.email)
	]);
	return {
		status,
		email: invite.email,
		inviter: inviter?.name ?? null,
		sites: sites.map((s) => s.name),
		hasAccount: !!existing,
		signedInAs: locals.user?.email ?? null
	};
};

async function finish(
	locals: App.Locals,
	invite: schema.Invite,
	userId: string,
	extra: Parameters<typeof runBatch>[1]
) {
	await runBatch(locals.db, [
		...extra,
		...membershipStatements(locals.db, userId, invite.sites),
		locals.db
			.update(schema.invites)
			.set({ acceptedAt: new Date(), acceptedBy: userId })
			.where(eq(schema.invites.id, invite.id)),
		auditInsert(locals.db, {
			actorUserId: userId,
			action: 'invite.accept',
			target: invite.id,
			data: { email: invite.email }
		})
	]);
	await Promise.all([
		publish('deployment', [topics.users, topics.invites, topics.audit], userId),
		...invite.sites.map((s) => publish(`site:${s.siteId}`, [topics.siteMembers(s.siteId)], userId)),
		accessChanged(['deployment'], userId)
	]);
}

const CreateSchema = v.object({
	name: v.pipe(v.string(), v.trim(), v.minLength(1, 'Enter your name.'), v.maxLength(100)),
	password: v.string()
});

export const actions: Actions = {
	/** New account from an invite. */
	create: async ({ params, request, locals, cookies, url, getClientAddress }) => {
		const invite = await findInviteByToken(locals.db, params.token);
		if (!invite || inviteStatus(invite) !== 'pending')
			return fail(400, { error: 'This invite is no longer valid.' });
		const form = await request.formData();
		const parsed = v.safeParse(CreateSchema, {
			name: formText(form, 'name'),
			password: formText(form, 'password')
		});
		if (!parsed.success) return fail(400, { error: parsed.issues[0].message });
		const problem = passwordProblem(parsed.output.password);
		if (problem) return fail(400, { error: problem });
		if (await findUserByEmail(locals.db, invite.email)) {
			return fail(400, { error: 'An account with this email already exists. Sign in to accept.' });
		}
		const userId = newId();
		const hash = await hashPassword(parsed.output.password, await passwordPepper());
		await finish(locals, invite, userId, [
			locals.db
				.insert(schema.users)
				.values({ id: userId, email: invite.email, name: parsed.output.name, role: invite.role }),
			locals.db.insert(schema.passwordCredentials).values({ userId, hash })
		]);
		await createSession(locals.db, cookies, url, userId, {
			ip: getClientAddress(),
			userAgent: request.headers.get('user-agent')
		});
		redirect(303, '/');
	},

	/** Existing account, signed in as the invited email. */
	accept: async ({ params, locals }) => {
		const invite = await findInviteByToken(locals.db, params.token);
		if (!invite || inviteStatus(invite) !== 'pending')
			return fail(400, { error: 'This invite is no longer valid.' });
		if (!locals.user)
			redirect(303, `/login?redirectTo=${encodeURIComponent(`/invite/${params.token}`)}`);
		if (locals.user.email.toLowerCase() !== invite.email) {
			return fail(403, { error: `This invite is for ${invite.email}. Sign in with that account.` });
		}
		const statements = [];
		// Accepting an admin invite as a member upgrades the account; never downgrades.
		if (invite.role === 'admin' && locals.user.role === 'member') {
			statements.push(
				locals.db
					.update(schema.users)
					.set({ role: 'admin' })
					.where(eq(schema.users.id, locals.user.id))
			);
		}
		await finish(locals, invite, locals.user.id, statements);
		redirect(303, '/');
	}
};
