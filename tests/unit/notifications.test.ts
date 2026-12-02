// Notifications: who gets them, what each person chose, instant email and daily digests.
import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

const sent: { to: string; subject: string; text: string }[] = [];
vi.mock('../../src/lib/server/email', () => ({
	emailConfigured: () => true,
	appUrl: () => 'https://app.test',
	sendEmail: async (m: { to: string; subject: string; text: string }) => {
		sent.push(m);
		return true;
	}
}));
vi.mock('../../src/lib/server/realtime', () => ({ publish: async () => {} }));
vi.mock('../../src/lib/server/branding', () => ({
	getBranding: async () => ({ productName: 'Acme Studio' })
}));

const schema = await import('../../src/lib/server/db/schema');
const { notify, sendDigests, pruneNotifications } =
	await import('../../src/lib/server/notifications');
const { siteUsers } = await import('../../src/lib/server/site-users');
const { mayApprove } = await import('../../src/lib/permissions/policy');
const { SITE, connected } = await import('./cms-fixture');

async function people() {
	const ctx = await connected();
	const add = (id: string, role: 'owner' | 'member', name = id) =>
		ctx.db.insert(schema.users).values({ id, email: `${id}@example.com`, name, role });
	await add('owner1', 'owner', 'Olivia');
	await add('editor1', 'member', 'Eddie');
	await add('author1', 'member', 'Ana');
	await add('outsider', 'member', 'Otto');
	await ctx.db.insert(schema.siteMembers).values([
		{ siteId: SITE, userId: 'editor1', role: 'editor' },
		{ siteId: SITE, userId: 'author1', role: 'author' }
	]);
	return ctx;
}

describe('notifications', () => {
	it('respects each person’s choices and never notifies the actor', async () => {
		const { db } = await people();
		await db.insert(schema.notificationPrefs).values([
			{ userId: 'editor1', prefs: { mention: { inApp: false, email: 'off' } } },
			{ userId: 'author1', prefs: { mention: { inApp: true, email: 'off' } } }
		]);
		sent.length = 0;
		await notify(db, {
			userIds: ['owner1', 'editor1', 'author1', 'owner1'],
			kind: 'mention',
			siteId: SITE,
			title: 'Olivia mentioned you',
			href: '/s/x/review/y',
			actorId: 'owner1'
		});
		const rows = await db.select().from(schema.notifications);
		expect(rows.map((r) => r.userId)).toEqual(['author1']);
		expect(sent).toHaveLength(0);

		// Defaults: mentions are emailed right away.
		await notify(db, {
			userIds: ['owner1'],
			kind: 'mention',
			title: 'Eddie mentioned you',
			href: '/x'
		});
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({
			to: 'owner1@example.com',
			subject: 'Eddie mentioned you · Acme Studio'
		});
		expect(sent[0].text).toContain('https://app.test/x');
		const emailed = await db
			.select()
			.from(schema.notifications)
			.where(eq(schema.notifications.userId, 'owner1'))
			.get();
		expect(emailed?.emailedAt).toBeInstanceOf(Date);
	});

	it('gathers digest kinds into one email a day, after the chosen hour', async () => {
		const { db } = await people();
		await db
			.insert(schema.notificationPrefs)
			.values({ userId: 'editor1', prefs: {}, digestHour: 9 });
		sent.length = 0;
		for (const title of ['Ana asked to edit “Post A”', 'Ana asked to publish “Post B”']) {
			await notify(db, {
				userIds: ['editor1'],
				kind: 'approval_requested',
				siteId: SITE,
				title,
				href: '/a'
			});
		}
		expect(sent).toHaveLength(0);
		const morning = new Date();
		morning.setUTCHours(8, 0, 0, 0);
		expect(await sendDigests(db, morning)).toEqual({ sent: 0 });
		const later = new Date(morning.getTime() + 2 * 3600_000);
		expect(await sendDigests(db, later)).toEqual({ sent: 1 });
		expect(sent[0].subject).toBe('2 updates · Acme Studio');
		expect(sent[0].text).toContain('Post A');
		// Not again the same day.
		expect(await sendDigests(db, new Date(later.getTime() + 3600_000))).toEqual({ sent: 0 });
		await pruneNotifications(db, later.getTime() + 400 * 86_400_000);
		expect(await db.select().from(schema.notifications)).toHaveLength(0);
	});

	it('finds the people who can approve a change', async () => {
		const { db } = await people();
		const approvers = await siteUsers(db, SITE, (policy) =>
			mayApprove(policy, 'edit', 'c1', ['name'])
		);
		expect(approvers.map((u) => u.id).sort()).toEqual(['editor1', 'owner1']);
		const all = await siteUsers(db, SITE, () => true);
		expect(all.map((u) => u.id)).not.toContain('outsider');
	});
});
