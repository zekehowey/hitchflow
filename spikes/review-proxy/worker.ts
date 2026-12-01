// Phase 0 spike: can a Worker proxy real Webflow sites into a sandboxed iframe faithfully
// enough for Pastel-style commenting? Not part of the app build; see spikes/README.md.
//
//   GET /_r/<host>/<path>   proxied page or asset (host must be in ALLOWED_HOSTS)
//   GET /__harness?url=...  a page that frames the proxied URL the way the review tool will
//
// The review tool will add signed, expiring tokens instead of the host allowlist.

interface Env {
	ALLOWED_HOSTS: string;
}

const PREFIX = '/_r/';

/** Injected first in <head>. The iframe is sandboxed without allow-same-origin (an opaque
 * origin), so storage and cookies throw SecurityError; in-memory stand-ins keep site scripts
 * (consent banners, analytics, Webflow interactions) from crashing. */
const SHIM = `<script data-hitchflow-shim>(function(){
function mem(){var d=Object.create(null);return{getItem:function(k){return k in d?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d=Object.create(null)},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}}
function patch(name){try{window[name].length}catch(e){Object.defineProperty(window,name,{value:mem(),configurable:true})}}
patch('localStorage');patch('sessionStorage');
try{document.cookie}catch(e){var jar='';Object.defineProperty(Document.prototype,'cookie',{get:function(){return jar},set:function(v){var kv=String(v).split(';')[0];jar=jar?jar+'; '+kv:kv},configurable:true})}
var errors=0;window.addEventListener('error',function(){errors++});
window.addEventListener('load',function(){setTimeout(function(){parent.postMessage({type:'hitchflow:ready',href:location.href,height:document.documentElement.scrollHeight,errors:errors},'*')},500)});
})();</script>`;

/** A site's www and apex hosts count as the same site (Webflow redirects between them). */
const bare = (host: string) => host.toLowerCase().replace(/^www\./, '');

function allowed(env: Env, host: string) {
	return env.ALLOWED_HOSTS.split(',').some((h) => bare(h.trim()) === bare(host));
}

/** Rewrites a URL found in the page so same-site navigation stays inside the proxy. */
function rewriteUrl(value: string, pageUrl: URL, env: Env): string {
	const v = value.trim();
	if (!v || v.startsWith('#') || /^(data|blob|mailto|tel|javascript):/i.test(v)) return value;
	let target: URL;
	try {
		target = new URL(v, pageUrl);
	} catch {
		return value;
	}
	if ((target.protocol === 'https:' || target.protocol === 'http:') && allowed(env, target.host)) {
		return `${PREFIX}${target.host}${target.pathname}${target.search}${target.hash}`;
	}
	return target.href; // other hosts (CDNs, fonts) load directly
}

function rewriteSrcset(value: string, pageUrl: URL, env: Env) {
	return value
		.split(',')
		.map((part) => {
			const [url, ...rest] = part.trim().split(/\s+/);
			return [rewriteUrl(url, pageUrl, env), ...rest].join(' ');
		})
		.join(', ');
}

function rewriteCss(css: string, pageUrl: URL, env: Env) {
	return css.replace(
		/url\(\s*(['"]?)([^'")]+)\1\s*\)/g,
		(_m, q, url) => `url(${q}${rewriteUrl(url, pageUrl, env)}${q})`
	);
}

const attr = (name: string, fn: (v: string) => string) => ({
	element(el: Element) {
		const value = el.getAttribute(name);
		if (value != null) el.setAttribute(name, fn(value));
	}
});

async function proxy(request: Request, env: Env, url: URL): Promise<Response> {
	const rest = url.pathname.slice(PREFIX.length);
	const slash = rest.indexOf('/');
	const host = slash === -1 ? rest : rest.slice(0, slash);
	const path = slash === -1 ? '/' : rest.slice(slash);
	if (!allowed(env, host)) return new Response('Host not allowed', { status: 403 });

	const upstreamUrl = new URL(`https://${host}${path}${url.search}`);
	const upstream = await fetch(upstreamUrl, {
		method: request.method === 'HEAD' ? 'HEAD' : 'GET',
		redirect: 'manual',
		headers: {
			'user-agent': request.headers.get('user-agent') ?? 'Mozilla/5.0',
			accept: request.headers.get('accept') ?? '*/*',
			'accept-language': request.headers.get('accept-language') ?? 'en'
		}
	});

	const headers = new Headers(upstream.headers);
	for (const h of [
		'x-frame-options',
		'content-security-policy',
		'content-security-policy-report-only',
		'set-cookie',
		'strict-transport-security',
		'content-length',
		'content-encoding'
	]) {
		headers.delete(h);
	}
	headers.set('x-robots-tag', 'noindex, nofollow');

	const location = upstream.headers.get('location');
	if (location && upstream.status >= 300 && upstream.status < 400) {
		headers.set('location', rewriteUrl(location, upstreamUrl, env));
		return new Response(null, { status: upstream.status, headers });
	}

	const type = upstream.headers.get('content-type') ?? '';
	if (type.includes('text/css')) {
		return new Response(rewriteCss(await upstream.text(), upstreamUrl, env), {
			status: upstream.status,
			headers
		});
	}
	if (!type.includes('text/html')) {
		return new Response(upstream.body, { status: upstream.status, headers });
	}

	const r = (v: string) => rewriteUrl(v, upstreamUrl, env);
	const rewriter = new HTMLRewriter()
		.on('head', { element: (el) => void el.prepend(SHIM, { html: true }) })
		.on('meta[http-equiv]', {
			element(el) {
				if (/content-security-policy/i.test(el.getAttribute('http-equiv') ?? '')) el.remove();
			}
		})
		.on('a[href], area[href], link[href]', attr('href', r))
		.on('script[src], img[src], iframe[src], source[src], video[src], audio[src]', attr('src', r))
		.on(
			'img[srcset], source[srcset]',
			attr('srcset', (v) => rewriteSrcset(v, upstreamUrl, env))
		)
		.on('form[action]', attr('action', r))
		.on('video[poster]', attr('poster', r))
		.on(
			'[style]',
			attr('style', (v) => rewriteCss(v, upstreamUrl, env))
		)
		.on('style', {
			text(chunk) {
				// Small inline styles only; enough for the spike.
				if (chunk.text.includes('url('))
					chunk.replace(rewriteCss(chunk.text, upstreamUrl, env), { html: true });
			}
		});
	return rewriter.transform(new Response(upstream.body, { status: upstream.status, headers }));
}

function harness(url: URL): Response {
	const target = url.searchParams.get('url') ?? '';
	const width = Number(url.searchParams.get('w') ?? 1280);
	const t = new URL(target);
	const src = `${PREFIX}${t.host}${t.pathname}${t.search}`;
	return new Response(
		`<!doctype html><meta charset="utf-8"><title>harness</title>
<style>html,body{margin:0;background:#888}iframe{border:0;display:block;background:#fff}</style>
<iframe id="f" sandbox="allow-scripts allow-forms allow-popups" style="width:${width}px;height:800px" src="${src}"></iframe>
<script>window.addEventListener('message',function(e){if(e.data&&e.data.type==='hitchflow:ready'){document.title='ready';window.__ready=e.data}});</script>`,
		{ headers: { 'content-type': 'text/html; charset=utf-8' } }
	);
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname.startsWith(PREFIX)) return proxy(request, env, url);
		if (url.pathname === '/__harness') return harness(url);
		return new Response('review proxy spike', { status: 404 });
	}
};
