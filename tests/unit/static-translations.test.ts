// Translating static pages and components (7b): the strings in Webflow's DOM nodes, the update
// bodies built from them, and reading and writing a secondary locale against the mock API.
import { describe, expect, it } from 'vitest';
import {
	contentStrings,
	decodeEntities,
	nodeUpdates,
	plainText,
	propertyStrings,
	propertyUpdates,
	unsafeHtml,
	htmlText,
	withPlainText,
	type DomNode
} from '../../src/lib/static-content';
import {
	applyPageChanges,
	componentDomPath,
	fetchPage,
	listComponents,
	pageDomPath,
	pageView,
	readComponentNodes,
	readComponentProperties,
	readPageNodes,
	writeNodes
} from '../../src/lib/server/webflow/pages';
import { localizeMockCms } from '../mock-webflow/cms';
import { createMockWebflow } from '../mock-webflow/mock';
import { createWebflowClient } from '../../src/lib/server/webflow/client';
import { buildMockCms } from '../mock-webflow/cms';
import { WF_SITE } from './cms-fixture';

const NODES: DomNode[] = [
	{
		id: 'h',
		type: 'text',
		text: { html: '<h1 data-w-id="x1">Hello &amp; welcome</h1>', text: 'Hello & welcome' }
	},
	{ id: 'img', type: 'image', image: { alt: 'A cat', assetId: 'a1' } },
	{
		id: 'cta',
		type: 'component-instance',
		componentId: 'comp',
		propertyOverrides: [
			{
				propertyId: 'heading',
				type: 'Plain Text',
				label: 'Heading',
				text: { html: null, text: 'Go' }
			},
			{
				propertyId: 'body',
				type: 'Rich Text',
				label: 'Body',
				text: { html: '<p>Hi <b>there</b></p>', text: 'Hi there' }
			}
		]
	},
	{ id: 'email', type: 'text-input', placeholder: 'Your email' },
	{
		id: 'plan',
		type: 'select',
		choices: [
			{ value: 'm', text: 'Monthly' },
			{ value: 'y', text: 'Yearly' }
		]
	},
	{ id: 'send', type: 'submit-button', value: 'Send', waitingText: 'Sending…' },
	{ id: 'find', type: 'search-button', value: 'Search' }
];

describe('static content strings', () => {
	it('lists every translatable string with a stable key, leaving images out', () => {
		const strings = contentStrings(NODES);
		expect(strings.map((s) => s.key)).toEqual([
			't:h',
			'p:cta:heading',
			'p:cta:body',
			'ph:email',
			'c:plan:0',
			'c:plan:1',
			'b:send',
			'w:send',
			's:find'
		]);
		expect(strings[0]).toMatchObject({
			html: true,
			value: '<h1 data-w-id="x1">Hello &amp; welcome</h1>'
		});
		expect(strings[1]).toMatchObject({
			html: false,
			value: 'Go',
			label: 'Heading',
			componentId: 'comp'
		});
		expect(strings[2]).toMatchObject({ html: true, value: '<p>Hi <b>there</b></p>' });
		expect(htmlText(strings[0].value)).toBe('Hello & welcome');
		expect(
			htmlText('<p>Try it free for <strong>14 days</strong>.</p><p>Then&nbsp;pay<br>later</p>')
		).toBe('Try it free for 14 days. Then pay later');
		expect(propertyStrings([{ propertyId: 'p1', label: 'Title', text: { text: 'Hi' } }])).toEqual([
			{ key: 'd:p1', kind: 'default', label: 'Title', value: 'Hi', html: false }
		]);
	});

	it('builds Webflow update bodies, keeping the parts of a node that did not change', () => {
		const updates = nodeUpdates(NODES, {
			't:h': '<h1 data-w-id="x1">Bonjour</h1>',
			'p:cta:heading': 'Allez',
			'p:cta:body': '<p>Salut</p>',
			'ph:email': 'Votre e-mail',
			'c:plan:1': 'Annuel',
			'w:send': 'Envoi…',
			's:find': 'Chercher',
			't:missing': 'x'
		});
		expect(updates).toEqual([
			{ nodeId: 'h', text: '<h1 data-w-id="x1">Bonjour</h1>' },
			{
				nodeId: 'cta',
				propertyOverrides: [
					{ propertyId: 'heading', text: 'Allez' },
					{ propertyId: 'body', text: '<p>Salut</p>' }
				]
			},
			{ nodeId: 'email', placeholder: 'Votre e-mail' },
			{
				nodeId: 'plan',
				choices: [
					{ value: 'm', text: 'Monthly' },
					{ value: 'y', text: 'Annuel' }
				]
			},
			{ nodeId: 'send', value: 'Send', waitingText: 'Envoi…' },
			{ nodeId: 'find', value: 'Chercher' }
		]);
		expect(propertyUpdates({ 'd:p1': 'Salut', 't:h': 'x' })).toEqual([
			{ propertyId: 'p1', text: 'Salut' }
		]);
	});

	it('edits one-element HTML as plain text, keeping the tag and its attributes', () => {
		const html = '<h1 data-w-id="x1" class="hero">Hello &amp; welcome</h1>';
		expect(plainText(html)).toBe('Hello & welcome');
		expect(withPlainText(html, 'Bonjour & <bienvenue>')).toBe(
			'<h1 data-w-id="x1" class="hero">Bonjour &amp; &lt;bienvenue&gt;</h1>'
		);
		expect(plainText('<p>Hi <b>there</b></p>')).toBeNull();
		expect(plainText('<p>One</p><p>Two</p>')).toBeNull();
		expect(plainText('Just text')).toBe('Just text');
		expect(decodeEntities('&#39;&#x41;&nbsp;&bogus;')).toBe("'A &bogus;");
	});

	it('refuses scripts, frames, handlers and script links in translated text', () => {
		expect(unsafeHtml('<p>Hi <a href="https://x.test">there</a></p>')).toBeNull();
		expect(unsafeHtml('<script>alert(1)</script>')).toMatch(/scripts/);
		expect(unsafeHtml('<IFRAME src="x">')).toMatch(/frames/);
		expect(unsafeHtml('<img src=x onerror=alert(1)>')).toMatch(/event handlers/);
		expect(unsafeHtml('<a href=" javascript:alert(1)">x</a>')).toMatch(/javascript/);
		expect(unsafeHtml('<a href="data:text/html,x">x</a>')).toMatch(/data/);
		expect(unsafeHtml('Plain words, nothing else')).toBeNull();
	});

	it('reads translated text as a browser would before checking it', () => {
		// Inline SVG and MathML can run code without a script tag.
		expect(unsafeHtml('<svg/onload=alert(1)>')).toMatch(/scripts/);
		expect(unsafeHtml('<math><mi>x</mi></math>')).toMatch(/scripts/);
		// Handlers after a slash or a closing quote, not only after a space.
		expect(unsafeHtml('<img/src=x/onerror=alert(1)>')).toMatch(/event handlers/);
		expect(unsafeHtml('<img src="x"onerror=alert(1)>')).toMatch(/event handlers/);
		// Encoded, split or namespaced script addresses.
		expect(unsafeHtml('<a href="java&#115;cript:alert(1)">x</a>')).toMatch(/javascript/);
		expect(unsafeHtml('<a href="&#x6A;avascript&colon;alert(1)">x</a>')).toMatch(/javascript/);
		expect(unsafeHtml('<a href="java\tscript:alert(1)">x</a>')).toMatch(/javascript/);
		expect(unsafeHtml('<a xlink:href="javascript:alert(1)">x</a>')).toMatch(/javascript/);
		// Styles that load things.
		expect(unsafeHtml('<span style="background:url(https://x.test/p.png)">x</span>')).toMatch(
			/Styles/
		);
		expect(unsafeHtml('<span style="width:expression(alert(1))">x</span>')).toMatch(/Styles/);
		// Ordinary formatting still passes, including words that look like the patterns.
		expect(
			unsafeHtml(
				'<p style="color:red">Online <strong>javascript: a guide</strong> &amp; <em>svg</em> tips</p>'
			)
		).toBeNull();
		expect(unsafeHtml('<a href="https://x.test/?q=on&amp;onload=1">x</a>')).toBeNull();
	});
});

function localizedSite() {
	const cms = buildMockCms([WF_SITE]);
	const locales = localizeMockCms(cms, WF_SITE)!;
	const mock = createMockWebflow({
		cms,
		sites: [{ id: WF_SITE, displayName: 'Acme', shortName: 'acme', locales }],
		tokens: {
			t: {
				scopes: ['sites:read', 'pages:read', 'pages:write', 'components:read', 'components:write'],
				siteIds: [WF_SITE],
				rateLimit: 10_000
			}
		}
	});
	const client = createWebflowClient({
		token: 't',
		baseUrl: 'https://mock.webflow.test/v2',
		fetch: mock.fetch as typeof fetch,
		gate: { acquire: () => ({ ok: true as const, retryInMs: 0 }), report: () => {} }
	});
	const fr = locales.secondary.find((l) => l.tag === 'fr')!;
	return { mock, client, locales, fr };
}

describe('pages and components in a secondary locale', () => {
	it("reads a page's settings and text per locale, and writes the translation only there", async () => {
		const { client, fr, mock } = localizedSite();
		const pages = await client.request<{ pages: { id: string; publishedPath: string }[] }>(
			'GET',
			`/sites/${WF_SITE}/pages`
		);
		const home = pages.pages.find((p) => p.publishedPath === '/')!;
		const original = await readPageNodes(client, home.id);
		const french = await readPageNodes(client, home.id, fr.id);
		expect(contentStrings(original)[0].value).toBe('<h1>Build better websites</h1>');
		expect(contentStrings(french)[0].value).toBe('<h1>Créez de meilleurs sites web</h1>');
		expect(pageView(await fetchPage(client, WF_SITE, home.id, fr.id)).title).toBe('Accueil');

		const strings = contentStrings(french);
		const changes = {
			[strings[1].key]: '<p>Acme aide les équipes.</p>',
			[strings.find((s) => s.kind === 'property')!.key]: 'Lancez votre projet',
			[strings.find((s) => s.kind === 'button')!.key]: "S'abonner"
		};
		await writeNodes(client, pageDomPath(home.id), fr.id, nodeUpdates(french, changes));
		const after = contentStrings(await readPageNodes(client, home.id, fr.id));
		expect(after[1].value).toBe('<p>Acme aide les équipes.</p>');
		expect(after.find((s) => s.kind === 'property')?.value).toBe('Lancez votre projet');
		expect(after.find((s) => s.kind === 'waiting')?.value).toBe('Please wait…');
		// The primary is untouched.
		expect(contentStrings(await readPageNodes(client, home.id))[1].value).toBe(
			'<p>Acme helps teams ship sites their clients love.</p>'
		);
		// Webflow writes static content only in secondary locales.
		await expect(
			writeNodes(client, pageDomPath(home.id), mock.sites.get(WF_SITE)!.locales!.primary.id, [
				{ nodeId: french[0].id, text: '<h1>x</h1>' }
			])
		).rejects.toMatchObject({ status: 400 });
	});

	it("checks a translated page's settings against what is there before saving", async () => {
		const { client, fr } = localizedSite();
		const pages = await client.request<{ pages: { id: string; slug: string }[] }>(
			'GET',
			`/sites/${WF_SITE}/pages`
		);
		const about = pages.pages.find((p) => p.slug === 'about')!;
		const saved = await applyPageChanges(
			client,
			WF_SITE,
			about.id,
			{ title: 'À propos', seoTitle: 'À propos | Acme' },
			{ title: 'About' },
			fr.id
		);
		expect(saved).toMatchObject({
			ok: true,
			page: { title: 'À propos', seoTitle: 'À propos | Acme' }
		});
		expect(pageView(await fetchPage(client, WF_SITE, about.id)).title).toBe('About');
		// Someone else retitled it meanwhile: a conflict, nothing written.
		const clash = await applyPageChanges(
			client,
			WF_SITE,
			about.id,
			{ title: 'Qui sommes-nous' },
			{ title: 'About' },
			fr.id
		);
		expect(clash).toMatchObject({ ok: false, conflicts: ['title'] });
		// A page of another site the token reaches is refused, read or written.
		await expect(fetchPage(client, 'another-site', about.id)).rejects.toMatchObject({
			status: 404
		});
		await expect(
			applyPageChanges(client, 'another-site', about.id, { title: 'x' }, {}, fr.id)
		).rejects.toMatchObject({ status: 404 });
		expect(pageView(await fetchPage(client, WF_SITE, about.id, fr.id)).title).toBe('À propos');
	});

	it("translates a component's text and default property values", async () => {
		const { client, fr } = localizedSite();
		const components = await listComponents(client, WF_SITE);
		expect(components.map((c) => c.name)).toEqual(['Navbar', 'Call to action', 'Footer']);
		const nav = components[0];
		expect(contentStrings(await readComponentNodes(client, WF_SITE, nav.id, fr.id))[0].value).toBe(
			'<a href="/fr">Accueil</a>'
		);
		const cta = components[1];
		const props = await readComponentProperties(client, WF_SITE, cta.id, fr.id);
		const strings = propertyStrings(props);
		expect(strings.map((s) => [s.label, s.html])).toEqual([
			['Heading', false],
			['Body', true],
			['Button label', false]
		]);
		await client.request('POST', `/sites/${WF_SITE}/components/${cta.id}/properties`, {
			query: { localeId: fr.id },
			body: { properties: propertyUpdates({ [strings[0].key]: 'Prêt à commencer ?' }) }
		});
		const nodes = await readComponentNodes(client, WF_SITE, cta.id, fr.id);
		await writeNodes(
			client,
			componentDomPath(WF_SITE, cta.id),
			fr.id,
			nodeUpdates(nodes, { [contentStrings(nodes)[0].key]: '<p>Des questions ?</p>' })
		);
		expect(
			propertyStrings(await readComponentProperties(client, WF_SITE, cta.id, fr.id))[0].value
		).toBe('Prêt à commencer ?');
		expect(propertyStrings(await readComponentProperties(client, WF_SITE, cta.id))[0].value).toBe(
			'Ready to start?'
		);
		expect(contentStrings(await readComponentNodes(client, WF_SITE, cta.id, fr.id))[0].value).toBe(
			'<p>Des questions ?</p>'
		);
	});
});
