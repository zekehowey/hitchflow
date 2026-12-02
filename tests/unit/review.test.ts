// The review tool's credentials and safety checks: canvas tokens, private hosts, the agent.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/server/secrets', () => ({
	requireAppSecret: () => 'test-secret-that-is-long-enough'
}));

const { signCanvasToken, verifyCanvasToken, isPrivateHost, bareHost } =
	await import('../../src/lib/server/review/tokens');
const { agentScript } = await import('../../src/lib/review/agent');
const { signedFileUrl, verifyFileSignature, sniffReviewFile } =
	await import('../../src/lib/server/review/files');
const { pageLabel } = await import('../../src/lib/review/types');
const { csvCell, threadsToCsv, threadsToMarkdown } = await import('../../src/lib/review/export');
import type { CanvasThread } from '../../src/lib/review/types';
const { locateText } = await import('../../src/lib/server/review/cms-match');
const { wordDiff } = await import('../../src/lib/review/diff');
const { embedScript } = await import('../../src/lib/review/embed-script');
const { embedToken, embedUrl } = await import('../../src/lib/server/review/embed');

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
		// Change the last character to a different one (never the same, or this would be a no-op).
		const other = sig.endsWith('x') ? 'y' : 'x';
		expect(await verifyCanvasToken(`${body}.${sig.slice(0, -1)}${other}`)).toBeNull();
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
			'169.254.169.254',
			// Trailing dots, and IPv4 written the other ways a URL accepts.
			'localhost.',
			'db.internal.',
			'127.1',
			'0x7f.0.0.1',
			'2130706433',
			'0177.0.0.1:80'
		]) {
			expect(isPrivateHost(h), h).toBe(true);
		}
		for (const h of [
			'example.com',
			'acme.webflow.io',
			'www.acme.com:443',
			'web3.example.com',
			'v2.io'
		]) {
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
		expect(html).toContain('e.source!==PEER()');
		expect(html).toContain('(function(){return parent})');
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
		suggestion: null,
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

	it('writes what people typed as text, never as links, images or HTML', () => {
		const md = threadsToMarkdown(
			'Site [x](javascript:alert(1))',
			[
				thread({
					pagePath: '/a\n# Owned',
					labels: ['a`b'],
					comments: [
						{
							...thread().comments[0],
							body: 'See ![](https://evil.test/t.png) and [here](javascript:alert(1)) <img src=x onerror=alert(1)>'
						}
					]
				})
			],
			(t) => `https://app.test/t/${t.id}`
		);
		expect(md).toContain('# Site \\[x\\](javascript:alert(1))');
		expect(md).toContain('## /a \\# Owned');
		expect(md).toContain(
			'See \\!\\[\\](https://evil.test/t.png) and \\[here\\](javascript:alert(1)) \\<img'
		);
		expect(md).toContain("`a'b`");
		expect(md).not.toMatch(/[^\\]!\[|[^\\]<img|\n# Owned/);
	});
});

describe('agent escapes', () => {
	it('keeps regex escapes through the template string', () => {
		const html = agentScript({ base: '/_r/t/acme.com', host: 'acme.com' });
		expect(html).toContain("replace(/\\s+/g,' ')");
		expect(html).not.toContain("replace(/s+/g,' ')");
		expect(html).toContain('replace(/^www\\./,');
	});
});

describe('suggested edits', () => {
	const field = (slug: string, type: string, isEditable = true) => ({
		id: slug,
		slug,
		displayName: slug[0].toUpperCase() + slug.slice(1),
		type,
		isRequired: false,
		isEditable,
		helpText: null,
		validations: null
	});
	const fields = [
		field('name', 'PlainText'),
		field('slug', 'PlainText'),
		field('summary', 'PlainText'),
		field('body', 'RichText'),
		field('secret', 'PlainText')
	];
	const data = {
		name: 'Launch week',
		slug: 'launch-week',
		summary: 'Five days of   new features.',
		body: '<h2>Day one</h2><p>We ship the editor &amp; the API.</p><p>More <strong>soon</strong>.</p>',
		secret: 'internal note'
	};
	const modes = (slug: string): 'hidden' | 'edit' => (slug === 'secret' ? 'hidden' : 'edit');

	it('finds plain text, even when spacing differs', () => {
		const hit = locateText(
			fields,
			data,
			modes,
			'Five days of new features.',
			'Five days of launches.'
		);
		expect(hit).toMatchObject({
			found: true,
			field: { slug: 'summary' },
			proposed: 'Five days of launches.',
			editable: true
		});
	});

	it('finds text inside rich text and escapes the replacement', () => {
		const hit = locateText(
			fields,
			data,
			modes,
			'We ship the editor & the API.',
			'We ship the editor & the <API>.'
		);
		expect(hit.found).toBe(true);
		if (hit.found) {
			expect(hit.field.slug).toBe('body');
			expect(hit.proposed).toContain('<p>We ship the editor &amp; the &lt;API&gt;.</p>');
			expect(hit.proposed).toContain('<h2>Day one</h2>');
		}
	});

	it('changes only text a reader sees, never tags, attributes or code', () => {
		const body =
			'<p class="lead">Pricing</p><a href="/pricing">See plans</a>' +
			'<div class="w-embed"><div><script>track("Pricing")</script></div></div><p>Tail</p>';
		const rich = { ...data, summary: 'x', body };
		// "lead" and "/pricing" only appear inside tags: not text, so not found.
		expect(locateText(fields, rich, modes, 'lead', 'x" onmouseover="alert(1)')).toEqual({
			found: false,
			reason: 'not-found'
		});
		expect(locateText(fields, rich, modes, '/pricing', 'javascript:alert(1)').found).toBe(false);
		// "Pricing" is in the text once (the script's is custom code), so that one is changed.
		const hit = locateText(fields, rich, modes, 'Pricing', 'Plans" onclick="x');
		expect(hit.found).toBe(true);
		if (hit.found) {
			expect(hit.proposed).toContain('<p class="lead">Plans&quot; onclick=&quot;x</p>');
			expect(hit.proposed).toContain('track("Pricing")');
		}
		// Text after the custom code is still found.
		expect(locateText(fields, rich, modes, 'Tail', 'End').found).toBe(true);
	});

	it('finds quoted text however its quotes are stored', () => {
		for (const stored of [
			'<p>He said "hi" & left</p>',
			'<p>He said &quot;hi&quot; &amp; left</p>'
		]) {
			const hit = locateText(
				fields,
				{ ...data, body: stored },
				modes,
				'He said "hi" & left',
				'Bye'
			);
			expect(hit, stored).toMatchObject({ found: true, proposed: '<p>Bye</p>' });
		}
	});

	it('never searches hidden fields or the slug, and reports what it cannot place', () => {
		expect(locateText(fields, data, modes, 'internal note', 'x')).toEqual({
			found: false,
			reason: 'not-found'
		});
		expect(locateText(fields, data, modes, 'launch-week', 'x').found).toBe(false);
		expect(locateText(fields, data, modes, 'More soon.', 'x')).toEqual({
			found: false,
			reason: 'not-found'
		});
		expect(locateText(fields, { ...data, summary: 'Day one' }, modes, 'Day one', 'x')).toEqual({
			found: false,
			reason: 'ambiguous'
		});
		expect(locateText(fields, data, modes, '  ', 'x')).toEqual({ found: false, reason: 'empty' });
	});

	it('marks read-only fields as not editable', () => {
		const hit = locateText(
			fields,
			data,
			(s) => (s === 'name' ? 'read' : 'edit'),
			'Launch week',
			'Launch month'
		);
		expect(hit).toMatchObject({ found: true, field: { slug: 'name' }, editable: false });
	});

	it('diffs by word', () => {
		expect(wordDiff('Make it pop', 'Make it shine')).toEqual([
			{ text: 'Make it ', kind: 'same' },
			{ text: 'pop', kind: 'del' },
			{ text: 'shine', kind: 'add' }
		]);
		expect(wordDiff('same', 'same')).toEqual([{ text: 'same', kind: 'same' }]);
	});
});

describe('embed script', () => {
	const run = (search: string, saved: string | null = null) => {
		const store = new Map<string, string>(saved ? [['hitchflow:review', saved]] : []);
		const calls: string[] = [];
		const win: Record<string, unknown> = {
			sessionStorage: {
				getItem: (k: string) => store.get(k) ?? null,
				setItem: (k: string, v: string) => store.set(k, v),
				removeItem: (k: string) => store.delete(k)
			}
		};
		const env = {
			window: win,
			location: { search, pathname: '/launch', hash: '' },
			history: {
				state: null,
				replaceState: (_s: unknown, _t: string, url: string) => calls.push(`replace ${url}`)
			},
			document: {
				createElement: () => {
					calls.push('mount');
					throw new Error('stop');
				},
				readyState: 'complete'
			},
			addEventListener: () => calls.push('listen'),
			URLSearchParams
		};
		// eslint-disable-next-line @typescript-eslint/no-implied-eval -- the script under test
		const fn = new Function(...Object.keys(env), embedScript({ app: 'https://app.example' })) as (
			...args: unknown[]
		) => void;
		try {
			fn(...Object.values(env));
		} catch (e) {
			if ((e as Error).message !== 'stop') throw e;
		}
		return { calls, store };
	};

	it('does nothing for ordinary visitors', () => {
		expect(run('').calls).toEqual([]);
		expect(run('?utm=x').calls).toEqual([]);
	});

	it('starts from the link, keeping the rest of the address', () => {
		const { calls, store } = run('?a=1&hf_review=abcdefghijklmnop');
		expect(calls[0]).toBe('replace /launch?a=1');
		expect(calls).toContain('mount');
		expect(JSON.parse(store.get('hitchflow:review')!)).toEqual({
			t: 'abcdefghijklmnop',
			open: true
		});
	});

	it('carries on in the same tab, and stops on request', () => {
		expect(run('', JSON.stringify({ t: 'abcdefghijklmnop' })).calls).toContain('mount');
		const off = run('?hf_review=off', JSON.stringify({ t: 'abcdefghijklmnop' }));
		expect(off.calls).toEqual(['replace /launch']);
		expect(off.store.size).toBe(0);
	});

	it('ignores malformed tokens', () => {
		expect(run('?hf_review=%3Cscript%3E').calls).toEqual(['replace /launch']);
		expect(run('', JSON.stringify({ t: '"><img>' })).calls).toEqual([]);
	});

	it('escapes the app origin', () => {
		expect(embedScript({ app: 'https://a</script>' })).not.toContain('</script>');
	});
});

describe('embed panel', () => {
	it('recognises only the panel path', () => {
		expect(embedToken('/r/abcdefghijklmnop/embed')).toBe('abcdefghijklmnop');
		expect(embedToken('/r/abcdefghijklmnop/embed/')).toBe('abcdefghijklmnop');
		expect(embedToken('/r/abcdefghijklmnop')).toBeNull();
		expect(embedToken('/r/abcdefghijklmnop/embed/x')).toBeNull();
		expect(embedToken('/x/r/abcdefghijklmnop/embed')).toBeNull();
	});

	it('builds the live-site address', () => {
		expect(embedUrl('https://acme.com/launch?x=1#top', 'tok')).toBe(
			'https://acme.com/launch?x=1&hf_review=tok#top'
		);
	});

	it('runs the agent against the panel in embed mode', () => {
		const html = agentScript({ base: '/_r/t/acme.com', host: 'acme.com' });
		expect(html).toContain('(function(){return parent})');
		expect(embedScript({ app: 'https://app.example' })).toContain(
			'(function(){return frame&&frame.contentWindow})'
		);
	});
});

describe('file reviews', () => {
	const bytes = (...b: number[]) => new Uint8Array([...b, ...new Array<number>(16).fill(0)]);
	it('recognises images and PDFs by their bytes, not their names', () => {
		expect(sniffReviewFile(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe(
			'image/png'
		);
		expect(sniffReviewFile(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
		expect(sniffReviewFile(bytes(0x47, 0x49, 0x46, 0x38, 0x39, 0x61))).toBe('image/gif');
		expect(sniffReviewFile(bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50))).toBe(
			'image/webp'
		);
		expect(sniffReviewFile(new TextEncoder().encode('%PDF-1.7\n'))).toBe('application/pdf');
	});

	it('refuses anything else, SVG and HTML included', () => {
		const text = (t: string) => sniffReviewFile(new TextEncoder().encode(t));
		expect(
			text('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
		).toBeNull();
		expect(text('<!doctype html><script>alert(1)</script>')).toBeNull();
		expect(sniffReviewFile(bytes(0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x41, 0x56, 0x49))).toBeNull();
		expect(sniffReviewFile(new Uint8Array())).toBeNull();
	});

	it('names file pages by the file', () => {
		expect(pageLabel({ pagePath: '/file/abc', pageTitle: 'guide.pdf · page 2' })).toBe(
			'guide.pdf · page 2'
		);
		expect(pageLabel({ pagePath: '/pricing', pageTitle: 'Pricing | Acme' })).toBe('/pricing');
		expect(pageLabel({ pagePath: '/file/abc', pageTitle: null })).toBe('/file/abc');
	});
});
