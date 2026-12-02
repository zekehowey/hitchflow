// Passkeys: add and manage them on the Account page, sign in with one, or accept an invite with
// one instead of a password.
import { command, query, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { and, asc, count, eq } from 'drizzle-orm';
import * as v from 'valibot';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { newId } from '#lib/server/crypto.js';
import { schema } from '#lib/server/db/index.js';
import { allowAnonymous, clientAddress, requireUser } from '#lib/server/guard.js';
import { audit } from '#lib/server/audit.js';
import { createSession } from '#lib/server/auth/session.js';
import {
	loginOptions,
	passkeyName,
	registrationOptions,
	takeChallenge,
	verifyLogin,
	verifyRegistration
} from '#lib/server/auth/passkeys.js';
import {
	completeInvite,
	inviterAllows,
	findInviteByToken,
	findUserByEmail,
	inviteStatus
} from '#lib/server/invites.js';
import { hit, limited, SIGN_IN } from '#lib/server/throttle.js';

const Id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{8,64}$/));
/** The browser's WebAuthn responses; SimpleWebAuthn checks every part of them. */
const looksLikeCredential = (x: unknown) =>
	!!x &&
	typeof x === 'object' &&
	typeof (x as { id?: unknown }).id === 'string' &&
	(x as { id: string }).id.length < 1024;
const Registration = v.custom<RegistrationResponseJSON>(
	looksLikeCredential,
	'Not a passkey response.'
);
const Authentication = v.custom<AuthenticationResponseJSON>(
	looksLikeCredential,
	'Not a passkey response.'
);
const Name = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80));
const event = () => getRequestEvent();
const productName = () => event().locals.branding.productName;

export const listPasskeys = query(async () => {
	const user = requireUser();
	const [rows, password] = await Promise.all([
		event()
			.locals.db.select({
				id: schema.passkeys.id,
				name: schema.passkeys.name,
				createdAt: schema.passkeys.createdAt,
				lastUsedAt: schema.passkeys.lastUsedAt,
				backedUp: schema.passkeys.backedUp
			})
			.from(schema.passkeys)
			.where(eq(schema.passkeys.userId, user.id))
			.orderBy(asc(schema.passkeys.createdAt)),
		event()
			.locals.db.select({ n: count() })
			.from(schema.passwordCredentials)
			.where(eq(schema.passwordCredentials.userId, user.id))
			.get()
	]);
	return {
		passkeys: rows.map((r) => ({
			...r,
			createdAt: r.createdAt.toISOString(),
			lastUsedAt: r.lastUsedAt?.toISOString() ?? null
		})),
		hasPassword: (password?.n ?? 0) > 0
	};
});

export const startPasskeyRegistration = command(async () => {
	const user = requireUser();
	return registrationOptions(event().locals.db, event().url, productName(), user, 'register');
});

export const finishPasskeyRegistration = command(
	v.object({ challengeId: Id, response: Registration }),
	async ({ challengeId, response }) => {
		const user = requireUser();
		const { db } = event().locals;
		const challenge = await takeChallenge(db, challengeId, 'register');
		if (!challenge || challenge.userId !== user.id) error(400, 'That took too long. Try again.');
		const verified = await verifyRegistration(event().url, challenge.challenge, response).catch(
			() => null
		);
		if (!verified) error(400, "The passkey couldn't be verified. Try again.");
		const name = passkeyName(event().request.headers.get('user-agent'));
		await db.insert(schema.passkeys).values({ ...verified, userId: user.id, name });
		await audit(db, {
			actorUserId: user.id,
			action: 'passkey.add',
			target: verified.id,
			data: { name }
		});
		void listPasskeys().refresh();
		return { name };
	}
);

export const renamePasskey = command(
	v.object({ id: v.string(), name: Name }),
	async ({ id, name }) => {
		const user = requireUser();
		await event()
			.locals.db.update(schema.passkeys)
			.set({ name })
			.where(and(eq(schema.passkeys.id, id), eq(schema.passkeys.userId, user.id)));
		void listPasskeys().refresh();
	}
);

export const deletePasskey = command(v.string(), async (id) => {
	const user = requireUser();
	const { db } = event().locals;
	const { passkeys, hasPassword } = await listPasskeys();
	if (!passkeys.some((p) => p.id === id)) error(404, 'Passkey not found.');
	if (!hasPassword && passkeys.length === 1) {
		error(400, 'This is your only way to sign in. Add another passkey or set a password first.');
	}
	await db
		.delete(schema.passkeys)
		.where(and(eq(schema.passkeys.id, id), eq(schema.passkeys.userId, user.id)));
	await audit(db, { actorUserId: user.id, action: 'passkey.remove', target: id });
	void listPasskeys().refresh();
});

// ------------------------------------------------------------ signing in (no session yet)

async function throttled() {
	const ip = clientAddress() ?? 'unknown';
	const key = SIGN_IN.ipKey(ip);
	if (await limited(event().locals.db, key, SIGN_IN.maxPerIp)) {
		error(429, 'Too many attempts. Wait 15 minutes and try again.');
	}
	return key;
}

export const startPasskeyLogin = command(async () => {
	allowAnonymous();
	await throttled();
	// Each start stores a challenge, so starts are capped per address too.
	const ip = clientAddress() ?? 'unknown';
	const starts = await hit(event().locals.db, SIGN_IN.passkeyStartKey(ip), SIGN_IN.windowMs);
	if (starts.count > SIGN_IN.maxPasskeyStarts) {
		error(429, 'Too many attempts. Wait 15 minutes and try again.');
	}
	return loginOptions(event().locals.db, event().url);
});

export const finishPasskeyLogin = command(
	v.object({ challengeId: Id, response: Authentication }),
	async ({ challengeId, response }) => {
		allowAnonymous();
		const ipKey = await throttled();
		const { db } = event().locals;
		const challenge = await takeChallenge(db, challengeId, 'login');
		const userId = challenge
			? await verifyLogin(db, event().url, challenge.challenge, response)
			: null;
		const user = userId
			? await db.select().from(schema.users).where(eq(schema.users.id, userId)).get()
			: null;
		if (!user || user.disabledAt) {
			await hit(db, ipKey, SIGN_IN.windowMs);
			error(401, "That passkey isn't recognised here. Sign in with your email and password.");
		}
		await createSession(db, event().cookies, event().url, user.id, {
			ip: clientAddress(),
			userAgent: event().request.headers.get('user-agent')
		});
		return { ok: true };
	}
);

// ------------------------------------------------------------ accepting an invite with a passkey

const InviteInput = v.object({
	token: v.pipe(v.string(), v.minLength(10), v.maxLength(200)),
	name: v.pipe(v.string(), v.trim(), v.minLength(1, 'Enter your name.'), v.maxLength(100))
});

async function pendingInvite(token: string) {
	const invite = await findInviteByToken(event().locals.db, token);
	if (
		!invite ||
		inviteStatus(invite) !== 'pending' ||
		!(await inviterAllows(event().locals.db, invite))
	) {
		error(400, 'This invite is no longer valid.');
	}
	if (await findUserByEmail(event().locals.db, invite.email)) {
		error(400, 'An account with this email already exists. Sign in to accept.');
	}
	return invite;
}

export const startInvitePasskey = command(InviteInput, async ({ token, name }) => {
	allowAnonymous();
	await throttled();
	const invite = await pendingInvite(token);
	const person = { id: newId(), email: invite.email, name };
	return registrationOptions(event().locals.db, event().url, productName(), person, 'invite', {
		inviteId: invite.id,
		name
	});
});

export const finishInvitePasskey = command(
	v.object({ token: InviteInput.entries.token, challengeId: Id, response: Registration }),
	async ({ token, challengeId, response }) => {
		allowAnonymous();
		await throttled();
		const { db } = event().locals;
		const invite = await pendingInvite(token);
		const challenge = await takeChallenge(db, challengeId, 'invite');
		if (!challenge || challenge.inviteId !== invite.id || !challenge.userId || !challenge.name) {
			error(400, 'That took too long. Try again.');
		}
		const verified = await verifyRegistration(event().url, challenge.challenge, response).catch(
			() => null
		);
		if (!verified) error(400, "The passkey couldn't be verified. Try again.");
		const userId = challenge.userId;
		const done = await completeInvite(db, invite, userId, [
			db
				.insert(schema.users)
				.values({ id: userId, email: invite.email, name: challenge.name, role: invite.role }),
			db.insert(schema.passkeys).values({
				...verified,
				userId,
				name: passkeyName(event().request.headers.get('user-agent'))
			})
		]);
		if (!done) error(400, 'This invite is no longer valid.');
		await createSession(db, event().cookies, event().url, userId, {
			ip: clientAddress(),
			userAgent: event().request.headers.get('user-agent')
		});
		return { ok: true };
	}
);
