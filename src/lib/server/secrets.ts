import { env } from 'cloudflare:workers';
import { deriveAesKey, derivePepper } from './crypto';

/** APP_SECRET is the one required secret; every other key is derived from it. */
export function appSecret(): string | null {
	const value = (env as unknown as { APP_SECRET?: string }).APP_SECRET;
	return value && value.length >= 16 ? value : null;
}

export function requireAppSecret(): string {
	const secret = appSecret();
	if (!secret) throw new Error('APP_SECRET is not set (or shorter than 16 characters).');
	return secret;
}

let tokenKey: Promise<CryptoKey> | undefined;
let pepper: Promise<string> | undefined;
let hookKey: Promise<CryptoKey> | undefined;
let appKey: Promise<CryptoKey> | undefined;

/** Key for encrypting Webflow API tokens at rest. */
export function webflowTokenKey(): Promise<CryptoKey> {
	return (tokenKey ??= deriveAesKey(requireAppSecret(), 'webflow-token-encryption/v1'));
}

export function passwordPepper(): Promise<string> {
	return (pepper ??= derivePepper(requireAppSecret(), 'password-pepper/v1'));
}

/** Key for encrypting outbound webhook signing secrets at rest. */
export function hookSecretKey(): Promise<CryptoKey> {
	return (hookKey ??= deriveAesKey(requireAppSecret(), 'outbound-hook-secret/v1'));
}

/** Key for encrypting the Webflow app's client secret at rest. */
export function webflowAppSecretKey(): Promise<CryptoKey> {
	return (appKey ??= deriveAesKey(requireAppSecret(), 'webflow-app-secret/v1'));
}
