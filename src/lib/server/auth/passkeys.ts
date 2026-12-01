// Passkeys (WebAuthn) via SimpleWebAuthn. The relying party is the deployment's own host, so a
// passkey works on the domain it was made on (and keeps working after a rebrand).
// SimpleWebAuthn's certificate parsing uses tsyringe, which needs the reflect-metadata polyfill
// loaded before it. Bundlers may evaluate a static import of it first, so the library is loaded
// on first use instead, after the polyfill.
import 'reflect-metadata';
import { and, eq, lt } from 'drizzle-orm';
import type {
	AuthenticationResponseJSON,
	AuthenticatorTransport,
	RegistrationResponseJSON
} from '@simplewebauthn/server';
import { newId } from '../crypto.js';
import type { Db } from '../db/index.js';
import { schema } from '../db/index.js';

const webauthn = () => import('@simplewebauthn/server');
const helpers = () => import('@simplewebauthn/server/helpers');

const CHALLENGE_MS = 5 * 60 * 1000;

function party(url: URL, productName: string) {
	return { rpID: url.hostname, rpName: productName || 'Hitchflow', origin: url.origin };
}

async function saveChallenge(
	db: Db,
	values: Omit<typeof schema.webauthnChallenges.$inferInsert, 'id' | 'expiresAt'>
) {
	const now = Date.now();
	await db
		.delete(schema.webauthnChallenges)
		.where(lt(schema.webauthnChallenges.expiresAt, new Date(now)));
	const id = newId();
	await db
		.insert(schema.webauthnChallenges)
		.values({ ...values, id, expiresAt: new Date(now + CHALLENGE_MS) });
	return id;
}

/** Takes a challenge once: it is deleted whether or not the response checks out. */
export async function takeChallenge(db: Db, id: string, purpose: 'register' | 'login' | 'invite') {
	const row = await db
		.select()
		.from(schema.webauthnChallenges)
		.where(
			and(eq(schema.webauthnChallenges.id, id), eq(schema.webauthnChallenges.purpose, purpose))
		)
		.get();
	await db.delete(schema.webauthnChallenges).where(eq(schema.webauthnChallenges.id, id));
	if (!row || row.expiresAt.getTime() < Date.now()) return null;
	return row;
}

export async function registrationOptions(
	db: Db,
	url: URL,
	productName: string,
	person: { id: string; email: string; name: string },
	purpose: 'register' | 'invite',
	extra: { inviteId?: string; name?: string } = {}
) {
	const { rpID, rpName } = party(url, productName);
	const existing = await db
		.select({ id: schema.passkeys.id, transports: schema.passkeys.transports })
		.from(schema.passkeys)
		.where(eq(schema.passkeys.userId, person.id));
	const { generateRegistrationOptions } = await webauthn();
	const options = await generateRegistrationOptions({
		rpName,
		rpID,
		userName: person.email,
		userDisplayName: person.name,
		userID: new TextEncoder().encode(person.id),
		attestationType: 'none',
		excludeCredentials: existing.map((c) => ({
			id: c.id,
			transports: (c.transports ?? undefined) as AuthenticatorTransport[] | undefined
		})),
		authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' }
	});
	const challengeId = await saveChallenge(db, {
		challenge: options.challenge,
		purpose,
		userId: person.id,
		inviteId: extra.inviteId ?? null,
		name: extra.name ?? null
	});
	return { challengeId, options };
}

export async function verifyRegistration(
	url: URL,
	challenge: string,
	response: RegistrationResponseJSON
) {
	const { rpID, origin } = party(url, '');
	const { verifyRegistrationResponse } = await webauthn();
	const { isoBase64URL } = await helpers();
	const result = await verifyRegistrationResponse({
		response,
		expectedChallenge: challenge,
		expectedOrigin: origin,
		expectedRPID: rpID,
		requireUserVerification: false
	});
	if (!result.verified || !result.registrationInfo) return null;
	const { credential, credentialDeviceType, credentialBackedUp } = result.registrationInfo;
	return {
		id: credential.id,
		publicKey: isoBase64URL.fromBuffer(credential.publicKey),
		counter: credential.counter,
		transports: credential.transports ?? null,
		deviceType: credentialDeviceType,
		backedUp: credentialBackedUp
	};
}

/** A guess at a friendly name for a new passkey, from the browser's user agent. */
export function passkeyName(userAgent: string | null): string {
	const ua = userAgent ?? '';
	const os = /iPhone|iPad/.test(ua)
		? 'iPhone or iPad'
		: /Mac OS X/.test(ua)
			? 'Mac'
			: /Android/.test(ua)
				? 'Android'
				: /Windows/.test(ua)
					? 'Windows'
					: /Linux/.test(ua)
						? 'Linux'
						: 'This device';
	const browser = /Edg\//.test(ua)
		? 'Edge'
		: /Chrome\//.test(ua)
			? 'Chrome'
			: /Firefox\//.test(ua)
				? 'Firefox'
				: /Safari\//.test(ua)
					? 'Safari'
					: '';
	return browser ? `${os} (${browser})` : os;
}

export async function loginOptions(db: Db, url: URL) {
	const { rpID } = party(url, '');
	const { generateAuthenticationOptions } = await webauthn();
	const options = await generateAuthenticationOptions({ rpID, userVerification: 'preferred' });
	const challengeId = await saveChallenge(db, { challenge: options.challenge, purpose: 'login' });
	return { challengeId, options };
}

/** Checks a sign-in; returns the user id, or null. Updates the signature counter. */
export async function verifyLogin(
	db: Db,
	url: URL,
	challenge: string,
	response: AuthenticationResponseJSON
): Promise<string | null> {
	const passkey = await db
		.select()
		.from(schema.passkeys)
		.where(eq(schema.passkeys.id, response.id))
		.get();
	if (!passkey) return null;
	const { rpID, origin } = party(url, '');
	const { verifyAuthenticationResponse } = await webauthn();
	const { isoBase64URL } = await helpers();
	let result;
	try {
		result = await verifyAuthenticationResponse({
			response,
			expectedChallenge: challenge,
			expectedOrigin: origin,
			expectedRPID: rpID,
			requireUserVerification: false,
			credential: {
				id: passkey.id,
				publicKey: isoBase64URL.toBuffer(passkey.publicKey),
				counter: passkey.counter,
				transports: passkey.transports ?? undefined
			}
		});
	} catch {
		return null;
	}
	if (!result.verified) return null;
	await db
		.update(schema.passkeys)
		.set({ counter: result.authenticationInfo.newCounter, lastUsedAt: new Date() })
		.where(eq(schema.passkeys.id, passkey.id));
	return passkey.userId;
}
