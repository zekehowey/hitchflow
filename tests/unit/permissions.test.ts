// The permission engine: presets, how roles combine, and refusals that explain themselves.
import { describe, expect, it } from 'vitest';
import {
	canCms,
	collectionRights,
	collectionRule,
	fieldMode,
	grantsFor,
	itemFieldModes,
	mayApprove,
	mayRequest,
	mergePolicies,
	normalizePolicy,
	presetPolicy,
	richTextViolations,
	rule,
	type Policy
} from '../../src/lib/permissions/policy';

const POSTS = 'c-posts';
const AUTHORS = 'c-authors';

function custom(collections: Policy['cms']['collections'], base = presetPolicy('viewer')): Policy {
	return { ...base, cms: { default: base.cms.default, collections } };
}

describe('presets', () => {
	const table: [string, Parameters<typeof canCms>[1], boolean][] = [
		['manager', 'delete', true],
		['editor', 'publish', true],
		['editor', 'delete', false],
		['author', 'create', true],
		['author', 'publish', false],
		['reviewer', 'view', true],
		['reviewer', 'edit', false],
		['viewer', 'edit', false]
	];
	it.each(table)('%s may %s: %s', (preset, action, allowed) => {
		expect(canCms(presetPolicy(preset as never), action, POSTS).ok).toBe(allowed);
	});

	it('limits authors to their own items, as drafts', () => {
		const r = presetPolicy('author').cms.default;
		expect(r.items).toEqual([{ kind: 'own' }]);
		expect(r.writeMode).toBe('draft');
		expect(canCms(presetPolicy('author'), 'publish', POSTS, 'Blog Posts').reason).toBe(
			"Your role can't publish items in Blog Posts (drafts only)."
		);
	});
});

describe('custom rules', () => {
	const clientEditor = custom({
		[POSTS]: rule({
			access: 'edit',
			publish: true,
			fields: { slug: 'read', 'internal-notes': 'hidden' },
			items: [{ kind: 'match', field: 'client', value: 'acme' }]
		}),
		[AUTHORS]: rule({ access: 'none' })
	});

	it('applies per-collection and per-field rules over the default', () => {
		expect(canCms(clientEditor, 'edit', POSTS).ok).toBe(true);
		expect(canCms(clientEditor, 'view', AUTHORS).ok).toBe(false);
		expect(canCms(clientEditor, 'view', 'c-other').ok).toBe(true); // viewer default
		const r = clientEditor.cms.collections[POSTS];
		expect(fieldMode(r, 'summary')).toBe('edit');
		expect(fieldMode(r, 'slug')).toBe('read');
		expect(fieldMode(r, 'internal-notes')).toBe('hidden');
		expect(fieldMode(rule({ access: 'view', fields: { name: 'hidden' } }), 'name')).toBe('read');
	});

	it('combines roles: whatever one role allows, never rights of two added together', () => {
		const merged = mergePolicies([clientEditor, presetPolicy('author')]);
		const posts = merged.cms.collections[POSTS];
		expect(posts.items).toEqual([
			{ kind: 'match', field: 'client', value: 'acme' },
			{ kind: 'own' }
		]);
		// Neither role reaches every item, so the combined rule keeps only what both allow...
		expect(posts.writeMode).toBe('draft');
		expect(fieldMode(posts, 'internal-notes')).toBe('hidden'); // the client editor hides it
		// ...and each change goes through the one role that allows it.
		const ways = grantsFor(merged, POSTS).map((p) => collectionRule(p, POSTS));
		expect(ways.map((r) => r.writeMode)).toEqual(['direct', 'draft']);
		expect(collectionRights(merged, POSTS)).toMatchObject({ create: true, publish: true });
		const theirs = { createdBy: 'someone', fieldData: { client: 'acme' } };
		const mine = { createdBy: 'me', fieldData: {} };
		const slugs = ['summary', 'internal-notes'];
		expect(itemFieldModes(merged, POSTS, slugs, theirs, 'me')).toEqual({
			summary: 'edit',
			'internal-notes': 'hidden'
		});
		expect(itemFieldModes(merged, POSTS, slugs, mine, 'me')).toEqual({
			summary: 'edit',
			'internal-notes': 'edit' // the author sees every field of their own items
		});
		expect(canCms(merged, 'edit', AUTHORS).ok).toBe(true); // author's default covers it
		expect(merged.people).toBe(false);
		expect(mergePolicies([presetPolicy('viewer'), presetPolicy('manager')]).people).toBe(true);
	});

	it('explains refusals and reports rights for the UI', () => {
		const rights = collectionRights(presetPolicy('reviewer'), POSTS, 'Blog Posts');
		expect(rights).toMatchObject({ view: true, edit: false, publish: false });
		expect(rights.why.edit).toBe("Your role can't edit items in Blog Posts (read-only).");
		const noCms = {
			...presetPolicy('editor'),
			modules: { ...presetPolicy('editor').modules, cms: false }
		};
		expect(canCms(noCms, 'view', POSTS).reason).toBe('Your role does not include the CMS.');
	});

	it('fills in policies saved by older versions', () => {
		const p = normalizePolicy(
			{ cms: { default: { access: 'edit' }, collections: { x: { publish: true } } } },
			'viewer'
		);
		expect(p.cms.default).toMatchObject({
			access: 'edit',
			create: false,
			items: [{ kind: 'all' }]
		});
		expect(p.cms.collections.x).toMatchObject({ access: 'edit', publish: true });
		expect(p.modules.cms).toBe(true);
	});

	it('counts rich text a role may not add', () => {
		const html =
			'<h2>A</h2><p>b</p><figure class="w-richtext-figure-type-image"></figure><div class="w-embed"></div>';
		expect(richTextViolations(html, { headings: false, images: false, embeds: true })).toEqual({
			headings: 1,
			images: 1,
			embeds: 0
		});
	});

	it('counts embeds however they are written', () => {
		const none = { headings: true, images: true, embeds: false };
		const embeds = (html: string) => richTextViolations(html, none).embeds;
		for (const html of [
			"<div class='w-embed'><p>x</p></div>",
			'<div class=w-embed>x</div>',
			'<div data-rt-embed-type="true">x</div>',
			'<script>alert(1)</script>',
			'<SCRIPT src=//x.example></SCRIPT>',
			'<iframe/src="https://x.example">',
			'<svg/onload=alert(1)>',
			'<img src=x onerror=alert(1)>',
			'<p\nonclick="go()">x</p>',
			'<a href="javascript:alert(1)">x</a>',
			'<a href=" JavaScript:alert(1)">x</a>',
			'<a href="java&#115;cript:alert(1)">x</a>',
			'<a href="java&#x09;script:alert(1)">x</a>',
			'<a href="javascript&colon;alert(1)">x</a>',
			'<a href="data:text/html,<b>">x</a>',
			'<object data="x"></object>',
			'<style>p{}</style>',
			'<form action="https://x.example"><input></form>'
		]) {
			expect(embeds(html), html).toBeGreaterThan(0);
		}
		for (const html of [
			'<p>Turn it on = off, onward</p>',
			'<p><a href="https://acme.com/javascript">JavaScript tips</a></p>',
			'<figure class="w-richtext-figure-type-image"><div><img src="https://x.example/a.png" alt="javascript book" loading="lazy"></div></figure>',
			'<p>&lt;script&gt; is escaped text</p>',
			'<h2 id="one">One</h2><ul><li>item</li></ul><blockquote>q</blockquote>'
		]) {
			expect(embeds(html), html).toBe(0);
		}
	});

	it('counts images and headings however they are written', () => {
		const none = { headings: false, images: false, embeds: true };
		expect(richTextViolations('<IMG/src=x><H3 class="a">b</H3><h1/>', none)).toMatchObject({
			images: 1,
			headings: 2
		});
	});
});

describe('approvals', () => {
	const asker = custom({ c1: rule({ access: 'edit', create: true, writeMode: 'approval' }) });

	it('lets approval-mode roles ask for the changes their role covers', () => {
		expect(mayRequest(asker, 'edit', 'c1')).toBe(true);
		expect(mayRequest(asker, 'create', 'c1')).toBe(true);
		expect(mayRequest(asker, 'delete', 'c1')).toBe(false);
		expect(mayRequest(presetPolicy('editor'), 'edit', 'c1')).toBe(false); // edits directly
		expect(canCms(asker, 'publish', 'c1').ok).toBe(false);
	});

	it('lets people approve what they could do directly, field by field', () => {
		const editor = presetPolicy('editor');
		expect(mayApprove(editor, 'edit', 'c1', ['summary'])).toBe(true);
		expect(mayApprove(editor, 'delete', 'c1')).toBe(false);
		expect(mayApprove(presetPolicy('manager'), 'delete', 'c1')).toBe(true);
		expect(mayApprove(asker, 'edit', 'c1', ['summary'])).toBe(false);
		const noSlug = custom({ c1: rule({ access: 'edit', fields: { slug: 'read' } }) });
		expect(mayApprove(noSlug, 'edit', 'c1', ['summary'])).toBe(true);
		expect(mayApprove(noSlug, 'edit', 'c1', ['slug'])).toBe(false);
	});
});

describe('site publishing', () => {
	it('combines where roles may publish: any role with every domain wins', () => {
		const staging = { ...presetPolicy('editor'), siteDomains: 'staging' as const };
		expect(mergePolicies([staging]).siteDomains).toBe('staging');
		expect(mergePolicies([staging, presetPolicy('manager')]).siteDomains).toBe('all');
		expect(mergePolicies([staging, presetPolicy('viewer')]).siteDomains).toBe('staging');
		expect(normalizePolicy({ publishSite: true }, 'editor').siteDomains).toBe('all');
	});
});
