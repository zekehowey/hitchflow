// Outbound webhooks: addresses, signatures and the messages Slack and Discord get.
import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/lib/server/secrets', () => ({
	hookSecretKey: async () =>
		crypto.subtle.importKey('raw', new Uint8Array(32), 'AES-GCM', false, ['encrypt', 'decrypt'])
}));
vi.mock('../../src/lib/server/realtime', () => ({ publish: async () => {} }));

const {
	describe: describeEvent,
	hookUrlProblem,
	newHookSecret,
	openSecret,
	renderBody,
	sealSecret,
	signature
} = await import('../../src/lib/server/outbound');
import type { OutboundEvent } from '../../src/lib/server/outbound';

const event = (over: Partial<OutboundEvent> = {}): OutboundEvent => ({
	id: 'evt1',
	type: 'review.thread.created',
	createdAt: '2026-12-02T10:00:00.000Z',
	site: { id: 's1', name: 'Acme' },
	review: { id: 'r1', name: 'Homepage <beta>', url: 'https://app.example/s/s1/review/r1' },
	thread: {
		id: 't1',
		number: 7,
		status: 'open',
		visibility: 'public',
		priority: 'none',
		labels: [],
		page: '/pricing',
		pageUrl: 'https://acme.com/pricing',
		url: 'https://app.example/s/s1/review/r1?thread=t1',
		author: { id: null, name: 'Casey', guest: true },
		assignee: null
	},
	comment: {
		id: 'c1',
		body: 'The <b>price</b> & tax line is wrong @everyone',
		internal: false,
		author: { id: null, name: 'Casey', guest: true }
	},
	actor: { id: null, name: 'Casey', guest: true },
	...over
});

describe('webhook addresses', () => {
	it('takes public https addresses only', () => {
		expect(hookUrlProblem('https://hooks.slack.com/services/T/B/x')).toBeNull();
		expect(hookUrlProblem('http://example.com/hook')).toMatch(/https/);
		expect(hookUrlProblem('https://127.0.0.1/hook')).toMatch(/public/);
		expect(hookUrlProblem('https://intranet.local/hook')).toMatch(/public/);
		expect(hookUrlProblem('https://user:pw@example.com/')).toMatch(/credentials/);
		expect(hookUrlProblem('not a url')).toMatch(/full address/);
	});

	it('allows local receivers only for an app running locally', () => {
		expect(hookUrlProblem('http://localhost:9999/hook')).not.toBeNull();
		expect(hookUrlProblem('http://localhost:9999/hook', true)).toBeNull();
		expect(hookUrlProblem('http://10.0.0.1/hook', true)).not.toBeNull();
	});
});

describe('webhook deliveries', () => {
	it('signs the timestamp and body so receivers can check them', async () => {
		const secret = newHookSecret();
		const body = renderBody('json', event());
		const header = await signature(secret, 1_800_000_000, body);
		const expected = createHmac('sha256', secret).update(`1800000000.${body}`).digest('hex');
		expect(header).toBe(`t=1800000000,v1=${expected}`);
		expect(JSON.parse(body)).toMatchObject({
			type: 'review.thread.created',
			thread: { number: 7 }
		});
	});

	it('keeps signing secrets encrypted at rest', async () => {
		const secret = newHookSecret();
		const sealed = await sealSecret(secret);
		expect(sealed).not.toContain(secret);
		expect(await openSecret(sealed)).toBe(secret);
	});

	it('writes Slack messages with escaped text and a link', () => {
		const slack = JSON.parse(renderBody('slack', event())) as { text: string };
		expect(slack.text).toContain('Casey commented on #7 in “Homepage &lt;beta&gt;” (/pricing)');
		expect(slack.text).toContain('&lt;b&gt;price&lt;/b&gt; &amp; tax');
		expect(slack.text).toMatch(/<https:\/\/app\.example\/s\/s1\/review\/r1\?thread=t1\|Open>$/);
	});

	it('writes Discord messages that never ping anyone', () => {
		const discord = JSON.parse(renderBody('discord', event())) as {
			content: string;
			allowed_mentions: { parse: string[] };
		};
		expect(discord.allowed_mentions.parse).toEqual([]);
		expect(discord.content.endsWith('\nhttps://app.example/s/s1/review/r1?thread=t1')).toBe(true);
	});

	it('describes each kind of event', () => {
		expect(
			describeEvent(
				event({
					type: 'review.thread.status_changed',
					actor: { id: 'u1', name: 'Olivia', guest: false },
					change: { field: 'status', from: 'open', to: 'in_progress' }
				})
			).text
		).toBe('Olivia marked #7 in “Homepage <beta>” in progress.');
		const assigned = event({ type: 'review.thread.assigned' });
		assigned.thread!.assignee = { id: 'u2', name: 'Max' };
		expect(describeEvent(assigned).text).toContain('assigned #7 in “Homepage <beta>” to Max.');
		expect(
			describeEvent(
				event({
					type: 'review.round.closed',
					thread: undefined,
					round: { closed: 1, next: 2, carriedOver: 1 }
				})
			).text
		).toBe('Casey closed round 1 of “Homepage <beta>”. 1 open comment moves to round 2.');
		expect(describeEvent(event({ type: 'ping', review: undefined })).text).toMatch(/Test/);
		const long = event({ type: 'review.comment.created' });
		long.comment!.body = 'x'.repeat(1000);
		expect(describeEvent(long).text.length).toBeLessThan(400);
	});
});
