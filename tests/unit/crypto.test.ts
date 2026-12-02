import { describe, expect, it } from 'vitest';
import {
	decryptString,
	deriveAesKey,
	encryptString,
	fromBase64Url,
	newId,
	safeEqual
} from '../../src/lib/server/crypto';
import { hashPassword, verifyPassword } from '../../src/lib/server/auth/password';

describe('crypto helpers', () => {
	it('encrypts and decrypts tokens, and a different secret cannot decrypt', async () => {
		const key = await deriveAesKey('a'.repeat(32), 'webflow-token-encryption/v1');
		const other = await deriveAesKey('b'.repeat(32), 'webflow-token-encryption/v1');
		const sealed = await encryptString(key, 'wf-token-123');
		expect(sealed.startsWith('v1.')).toBe(true);
		expect(await decryptString(key, sealed)).toBe('wf-token-123');
		await expect(decryptString(other, sealed)).rejects.toThrow();
	});

	it('hashes and verifies passwords with the pepper', async () => {
		const hash = await hashPassword('correct horse battery', 'pepper', 1_000);
		expect(await verifyPassword('correct horse battery', 'pepper', hash)).toBe(true);
		expect(await verifyPassword('wrong', 'pepper', hash)).toBe(false);
		expect(await verifyPassword('correct horse battery', 'other-pepper', hash)).toBe(false);
	});

	it('compares secrets and makes ids that start with the time', async () => {
		expect(await safeEqual('abc', 'abc')).toBe(true);
		expect(await safeEqual('abc', 'abd')).toBe(false);
		const time = (id: string) =>
			fromBase64Url(id)
				.slice(0, 6)
				.reduce((n, b) => n * 256 + b, 0);
		const a = newId();
		await new Promise((r) => setTimeout(r, 2));
		const b = newId();
		expect(time(b)).toBeGreaterThan(time(a));
		expect(Math.abs(time(b) - Date.now())).toBeLessThan(1000);
		expect(b).toMatch(/^[A-Za-z0-9_-]{22}$/);
	});
});
