// Fidelity harness for the review proxy spike. Usage:
//   npx wrangler dev -c spikes/review-proxy/wrangler.jsonc --port 8795 &
//   node spikes/review-proxy/run.cjs <out-dir>
// For each site: screenshot it directly and through the proxy in a sandboxed iframe, count
// script errors in each, and follow one internal link to check navigation stays proxied.
const { chromium } = require('playwright');
const fs = require('fs');

const SITES = [
	'https://webflow.com/',
	'https://www.jasper.ai/',
	'https://www.relume.ai/',
	'https://www.finsweet.com/',
	'https://www.lattice.com/',
	'https://www.flowbase.co/',
	'https://www.mural.co/'
];
const OUT = process.argv[2] || 'spike-out';
const PROXY = 'http://localhost:8795';
fs.mkdirSync(OUT, { recursive: true });

async function settle(page) {
	await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
	await page.waitForTimeout(2500);
}

(async () => {
	const browser = await chromium.launch();
	const results = [];
	for (const site of SITES) {
		const name = new URL(site).host;
		const r = { site };
		// Direct
		const direct = await browser.newPage({ viewport: { width: 1280, height: 800 } });
		const directErrors = [];
		direct.on('pageerror', (e) => directErrors.push(e.message.slice(0, 160)));
		try {
			await direct.goto(site, { waitUntil: 'load', timeout: 45000 });
			await settle(direct);
			await direct.screenshot({ path: `${OUT}/${name}-direct.png` });
		} catch (e) {
			r.directFailed = e.message.slice(0, 120);
		}
		r.directErrors = directErrors.length;
		await direct.close();

		// Proxied, in a sandboxed iframe like the review canvas
		const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
		const proxiedErrors = [];
		page.on('pageerror', (e) => proxiedErrors.push(e.message.slice(0, 160)));
		const failed = [];
		page.on('requestfailed', (req) => failed.push(req.url().slice(0, 100)));
		const t0 = Date.now();
		try {
			await page.goto(`${PROXY}/__harness?url=${encodeURIComponent(site)}`, {
				timeout: 60000,
				waitUntil: 'domcontentloaded'
			});
			await page.waitForFunction(() => window.__ready, null, { timeout: 45000 }).catch(() => {});
			r.readyMs = Date.now() - t0;
			r.ready = await page.evaluate(() => window.__ready || null);
			await settle(page);
			await page.locator('#f').screenshot({ path: `${OUT}/${name}-proxied.png` });
			// Navigation: click the first same-site link inside the frame.
			const frame = page.frames().find((f) => f.url().includes('/_r/'));
			if (frame) {
				const href = await frame.evaluate(() => {
					const a = [...document.querySelectorAll('a[href^="/_r/"]')].find((x) => {
						const u = new URL(x.href);
						return u.pathname.split('/').length > 4 && x.offsetParent !== null && !x.target;
					});
					if (a) {
						a.click();
						return a.getAttribute('href');
					}
					return null;
				});
				r.clicked = href;
				if (href) {
					await page.waitForTimeout(4000);
					const after = page.frames().find((f) => f !== page.mainFrame());
					r.navigatedTo = after ? new URL(after.url()).pathname : null;
					r.navigationStayedProxied = !!r.navigatedTo && r.navigatedTo.startsWith('/_r/');
				}
			}
		} catch (e) {
			r.proxiedFailed = e.message.slice(0, 160);
		}
		r.proxiedErrors = proxiedErrors.length;
		r.proxiedErrorSamples = [...new Set(proxiedErrors)].slice(0, 4);
		r.failedRequests = failed.length;
		await page.close();
		results.push(r);
		console.log(JSON.stringify(r));
	}
	fs.writeFileSync(`${OUT}/results.json`, JSON.stringify(results, null, 2));
	await browser.close();
})();
