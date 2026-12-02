// The review tool's credentials and safety checks: canvas tokens, private hosts, the agent.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/server/secrets', () => ({
	requireAppSecret: () => 'test-secret-that-is-long-enough'
}));

const { signCanvasToken, verifyCanvasToken, isPrivateHost, bareHost } =
	await import('../../src/lib/server/review/tokens');
const { agentScript } = await import('../../src/lib/review/agent');
const { signedFileUrl, verifyFileSignature } = await import('../../src/lib/server/review/files');
const { csvCell, threadsToCsv, threadsToMarkdown } = await import('../../src/lib/review/export');
import type { CanvasThread } from '../../src/lib/review/types';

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

describe('signed file URLs', () => {
	it('verify for their key until they expire, and stay stable within a window', async () => {
		const key = 'review/p1/files/abc/brief.pdf';
		const url = new URL(await signedFileUrl(key), 'https://app.test');
		expect(url.pathname).toBe('/api/review-files/review/p1/files/abc/brief.pdf');
		const e = Number(url.searchParams.get('e'));
		const s = url.searchParams.get('s')!;
		expect(await verifyFileSignature(key, e, s)).toBe(true);
		expect(await verifyFileSignature('review/p2/files/abc/brief.pdf', e, s)).toBe(false);
		expect(await verifyFileSignature(key, e + 1, s)).toBe(false);
		expect(await verifyFileSignature(key, e, s, (e + 1) * 1000)).toBe(false);
		expect(await signedFileUrl(key)).toBe(await signedFileUrl(key));
	});
});

describe('export', () => {
	const thread = (over: Partial<CanvasThread> = {}): CanvasThread => ({
		id: 't1',
		number: 1,
		pagePath: '/pricing',
		pageTitle: 'Pricing',
		anchor: {
			selector: 'h1',
			text: 'Pricing',
			offsetX: 0.5,
			offsetY: 0.5,
			pageX: 10,
			pageY: 10,
			viewportWidth: 1280,
			viewportHeight: 800,
			breakpoint: 'desktop',
			devicePixelRatio: 1,
			userAgent: 'test'
		},
		status: 'open',
		visibility: 'public',
		author: 'Dana',
		guest: true,
		createdAt: '2026-12-01T10:00:00.000Z',
		updatedAt: '2026-12-01T10:00:00.000Z',
		round: 1,
		assignee: { id: 'u1', name: 'Max' },
		priority: 'high',
		dueAt: '2026-12-05T17:00:00.000Z',
		labels: ['copy'],
		screenshotUrl: null,
		comments: [
			{
				id: 'c1',
				body: 'Make it "bigger", please',
				internal: false,
				author: 'Dana',
				guest: true,
				createdAt: '2026-12-01T10:00:00.000Z',
				mentions: [],
				attachments: []
			},
			{
				id: 'c2',
				body: 'On it',
				internal: true,
				author: 'Max',
				guest: false,
				createdAt: '2026-12-01T11:00:00.000Z',
				mentions: [],
				attachments: []
			}
		],
		...over
	});

	it('quotes CSV cells and never lets a spreadsheet read them as formulas', () => {
		expect(csvCell('plain')).toBe('plain');
		expect(csvCell('a, b')).toBe('"a, b"');
		expect(csvCell('say "hi"')).toBe('"say ""hi"""');
		expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
		expect(csvCell('+1')).toBe("'+1");
		expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
		expect(csvCell(null)).toBe('');
	});

	it('writes a CSV row per thread', () => {
		const csv = threadsToCsv([thread()], (t) => `https://app.test/t/${t.id}`);
		const [header, row] = csv.trim().split('\r\n');
		expect(header.split(',')[0]).toBe('Number');
		expect(row).toContain('Open,High,Max,2026-12-05,copy,/pricing,desktop,1,Shared,Dana');
		expect(row).toContain('"Make it ""bigger"", please"');
		expect(row).toContain('Max (team note): On it');
		expect(row.endsWith('https://app.test/t/t1')).toBe(true);
	});

	it('writes Markdown grouped by page, with checkboxes', () => {
		const md = threadsToMarkdown(
			'Homepage',
			[thread(), thread({ id: 't2', number: 2, pagePath: '/', status: 'resolved', labels: [] })],
			(t) => `https://app.test/t/${t.id}`
		);
		expect(md.startsWith('# Homepage')).toBe(true);
		expect(md.indexOf('## /\n')).toBeLessThan(md.indexOf('## /pricing'));
		expect(md).toContain('- [x] **[#2](https://app.test/t/t2)**');
		expect(md).toContain('- [ ] **[#1](https://app.test/t/t1)** Make it "bigger", please');
		expect(md).toContain('High, @Max, due 2026-12-05, `copy`');
		expect(md).toContain('  - Max (team note): On it');
	});
});
