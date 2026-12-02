// A small published website for trying the review tool locally (served under /site/ by the mock
// server). It does the awkward things real sites do: refuses framing, uses storage and cookies,
// mixes relative and absolute links, and has a form. Collection pages (/site/<collection>/<item>)
// render the mock CMS, so suggested edits can be traced back to item fields.
import type { MockCollection } from './cms.ts';

const escape = (text: string) =>
	text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const page = (title: string, body: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="frame-ancestors 'none'">
<title>${title} | Acme</title>
<link rel="stylesheet" href="/site/style.css">
<script>try { localStorage.setItem('visited', '1'); document.cookie = 'seen=1'; } catch (e) { document.title += ' (storage failed)'; }</script>
</head>
<body>
<header class="nav" data-w-id="nav-1">
  <img src="/site/logo.svg" alt="Acme" width="40" height="40">
  <a href="/site/">Home</a>
  <a href="about">About</a>
  <a href="http://localhost:8791/site/pricing">Pricing</a>
</header>
<main>${body}</main>
<footer><p>© Acme</p></footer>
</body>
</html>`;

const PAGES: Record<string, string> = {
	'/site/': page(
		'Home',
		`<section class="hero" data-w-id="hero-1">
  <h1 id="headline">Build better websites</h1>
  <p class="lead">Acme helps teams ship sites their clients love.</p>
  <a class="button" href="/site/pricing">See pricing</a>
</section>
<section class="features">
  <div class="card"><h2>Fast</h2><p>Pages load in a blink.</p></div>
  <div class="card"><h2>Friendly</h2><p>Editors that feel familiar.</p></div>
  <div class="card"><h2>Flexible</h2><p>Grows with your team.</p></div>
</section>
<div id="dynamic"></div>
<button type="button" id="tab-two">Show plan two</button>
<script>
  // What site scripts do: fetch with root-relative URLs, add links, change the URL in place.
  fetch('/site/data.json')
    .then((r) => r.json())
    .then((d) => {
      const box = document.getElementById('dynamic');
      box.textContent = 'Loaded: ' + d.message + ' ';
      const a = document.createElement('a');
      a.href = '/site/pricing';
      a.id = 'dynamic-link';
      a.textContent = 'Dynamic pricing link';
      box.appendChild(a);
    })
    .catch(() => (document.getElementById('dynamic').textContent = 'Load failed'));
  document.getElementById('tab-two').addEventListener('click', () => {
    history.pushState({}, '', '/site/?plan=2');
  });
</script>
<form action="/site/subscribe" method="post" class="signup">
  <input name="email" type="email" placeholder="Email">
  <button type="submit">Subscribe</button>
</form>`
	),
	'/site/about': page(
		'About',
		`<section class="hero"><h1>About us</h1><p class="lead">We have been building for the web since 2009.</p></section>`
	),
	'/site/pricing': page(
		'Pricing',
		`<section class="hero"><h1>Pricing</h1><p class="lead">Simple plans for every team.</p></section>`
	)
};

const CSS = `body{margin:0;font-family:system-ui,sans-serif;color:#111}
.nav{display:flex;gap:16px;align-items:center;padding:12px 24px;border-bottom:1px solid #eee}
.hero{padding:64px 24px;background:#f5f3ff url(/site/bg.svg) no-repeat right center}
.hero h1{font-size:48px;margin:0 0 12px}
.features{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:16px;padding:24px}
.card{border:1px solid #eee;border-radius:12px;padding:16px}
.signup{padding:24px;display:flex;gap:8px}
footer{padding:24px;color:#666}`;

const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><circle cx="20" cy="20" r="18" fill="#6d28d9"/></svg>`;
const BG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="200" height="200"><rect width="100" height="100" rx="20" fill="#ddd6fe"/></svg>`;

/** The sample site's response for a path under /site/, or null for anything else. */
export function sampleSite(
	pathname: string,
	collections: Iterable<MockCollection> = [],
	search: URLSearchParams = new URLSearchParams()
): Response | null {
	if (!pathname.startsWith('/site')) return null;
	const path = pathname === '/site' ? '/site/' : pathname;
	// A contact form with a file field handled by Hitchflow: /site/contact?hf=<key>&app=<origin>
	if (path === '/site/contact') {
		const key = search.get('hf');
		const app = search.get('app');
		const script =
			key && app && /^[\w-]+$/.test(key) && /^https?:\/\/[\w.:-]+$/.test(app)
				? `<script src="${app}/api/form-uploads/${key}/script" defer></script>`
				: '';
		return new Response(
			page(
				'Contact',
				`<section class="hero"><h1>Contact us</h1></section>
<form action="/site/forms/Contact" method="post" data-name="Contact" class="signup" style="flex-direction:column;max-width:420px">
  <label>Name <input name="Name" required></label>
  <label>Email <input name="Email" type="email" required></label>
  <label>Message <textarea name="Message"></textarea></label>
  <label>Brief <input type="file" name="Attachment" data-hitchflow-upload multiple></label>
  <button type="submit">Send</button>
</form>
${script}`
			),
			{ headers: { 'content-type': 'text/html; charset=utf-8' } }
		);
	}
	const [, , collectionSlug, itemSlug] = path.split('/');
	if (collectionSlug && itemSlug) {
		for (const collection of collections) {
			if (collection.slug !== collectionSlug) continue;
			const item = collection.items.find(
				(i) => i.fieldData.slug === decodeURIComponent(itemSlug) && !i.isArchived
			);
			if (!item) break;
			const data = item.fieldData as Record<string, unknown>;
			const text = (key: string) => (typeof data[key] === 'string' ? (data[key] as string) : '');
			const html = page(
				item.fieldData.name,
				`<article class="hero" data-w-id="item-${item.id}">
  <h1 class="item-name">${escape(item.fieldData.name)}</h1>
  <p class="summary">${escape(text('summary') || text('description') || text('result'))}</p>
  <div class="body">${text('body') || text('story') || text('bio')}</div>
</article>`
			);
			return new Response(html, {
				headers: { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY' }
			});
		}
	}
	const strict = { 'x-frame-options': 'DENY', 'set-cookie': 'tracking=1; Path=/' };
	if (PAGES[path]) {
		return new Response(PAGES[path], {
			headers: { 'content-type': 'text/html; charset=utf-8', ...strict }
		});
	}
	if (path === '/site/data.json') return Response.json({ message: 'hello from the site' });
	if (path === '/site/style.css')
		return new Response(CSS, { headers: { 'content-type': 'text/css' } });
	if (path === '/site/logo.svg')
		return new Response(LOGO, { headers: { 'content-type': 'image/svg+xml' } });
	if (path === '/site/bg.svg')
		return new Response(BG, { headers: { 'content-type': 'image/svg+xml' } });
	return new Response('<h1>Not found</h1>', {
		status: 404,
		headers: { 'content-type': 'text/html; charset=utf-8' }
	});
}
