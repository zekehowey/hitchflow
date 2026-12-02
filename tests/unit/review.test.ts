// The review tool's credentials and safety checks: canvas tokens, private hosts, the agent.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/server/secrets', () => ({
	requireAppSecret: () => 'test-secret-that-is-long-enough'
}));

const { signCanvasToken, verifyCanvasToken, isPrivateHost, bareHost } =
	await import('../../src/lib/server/review/tokens');
const { agentScript } = await import('../../src/lib/review/agent');

describe('canvas tokens', () => {
	it('round-trips the project and the share link', async () => {
		const team = await signCanvasToken('project-1', 60);
		expect(await verifyCanvasToken(team)).toMatchObject({ p: 'project-1' });
		expect((await verifyCanvasToken(team))?.l).toBeUndefined();
		const guest = await signCanvasToken('project-1', 60, 'link-1');
		expect(await verifyCanvasToken(guest)).toMatchObject({ p: 'project-1', l: 'link-1' });
	});

	it('refuses tampered, malformed and expired tokens', async () => {
		const token = await signCanvasToken('project-1', 60, 'link-1');
		const [body, sig] = token.split('.');
		const forged = Buffer.from(JSON.stringify({ p: 'project-2', e: 9e9, l: 'link-1' })).toString(
			'base64url'
		);
		expect(await verifyCanvasToken(`${forged}.${sig}`)).toBeNull();
		expect(await verifyCanvasToken(`${body}.${sig.slice(0, -1)}x`)).toBeNull();
		expect(await verifyCanvasToken(body)).toBeNull();
		expect(await verifyCanvasToken('')).toBeNull();
		expect(await verifyCanvasToken(token, Date.now() + 61_000)).toBeNull();
	});
});

describe('hosts', () => {
	it('treats localhost, local names and IP literals as private', () => {
		for (const h of [
			'localhost',
			'localhost:8791',
			'app.localhost',
			'printer.local',
			'db.internal',
			'127.0.0.1',
			'10.0.0.8:80',
			'[::1]',
			'169.254.169.254'
		]) {
			expect(isPrivateHost(h), h).toBe(true);
		}
		for (const h of ['example.com', 'acme.webflow.io', 'www.acme.com:443']) {
			expect(isPrivateHost(h), h).toBe(false);
		}
	});

	it('counts www and the bare domain as one site', () => {
		expect(bareHost('WWW.Acme.com')).toBe('acme.com');
		expect(bareHost('acme.com')).toBe('acme.com');
	});
});

describe('agent', () => {
	it('inlines its config without letting it close the script', () => {
		const html = agentScript({ base: '/_r/t/acme.com', host: 'acme.com</script><b>' });
		expect(html.startsWith('<script data-hitchflow-agent>')).toBe(true);
		expect(html.match(/<\/script>/g)).toHaveLength(1);
		expect(html).toContain('\\u003c/script>');
	});

	it('only listens to its parent app', () => {
		const html = agentScript({ base: '/_r/t/acme.com', host: 'acme.com' });
		expect(html).toContain('e.source!==parent');
		expect(html).toContain("source!=='hitchflow-app'");
	});
});
