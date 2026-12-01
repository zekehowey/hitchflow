# Phase 0 spikes

What the phase 0 experiments set out to learn, what they found, and what changed in the plan.
Dates are from 1 December 2026.

| #   | Question                                                                       | Result                                                                    |
| --- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| 1   | Can Durable Objects, a Workflow and cron live in the same Worker as SvelteKit? | **Yes** (with a post-build wrapper)                                       |
| 2   | Is password hashing affordable in a Worker?                                    | **Yes**, at 100k iterations (production cap): ~17 ms CPU                  |
| 3   | Can the white-label style be switched at runtime?                              | **Yes**: vendored style-neutral components                                |
| 4   | Does Webflow's rate limit need special handling?                               | **Yes**: fixed one-minute windows, now modelled                           |
| 5   | Can a Worker proxy real Webflow sites into a sandboxed iframe for commenting?  | See below                                                                 |
| 6   | Does the build deploy as one Worker?                                           | **Yes** (`wrangler deploy --dry-run`); a real button deploy is still open |
| 7   | Webhook `secretKey`, rich text round trip                                      | **Open**: needs a real Webflow site token                                 |

## 1. Durable Objects, Workflows and cron alongside SvelteKit

SvelteKit's Cloudflare adapter (v9) only emits a fetch handler and gives no hook for other
exports.

- **Production:** `scripts/postbuild.mjs` bundles `src/worker/index.ts` with esbuild into the
  adapter output and writes `entry.js`, which re-exports SvelteKit's handler, the Durable Object
  and Workflow classes, and a `scheduled` handler; it then points the generated config's `main` at
  it. Under `wrangler dev` on the production build, a SvelteKit route made RPC calls to all
  three Durable Objects, created a Workflow instance that completed, a Durable Object alarm
  started a second Workflow five seconds later, and the cron handler fired.
- **Development:** in `vite dev` SvelteKit runs in **Node**, with bindings from Wrangler's
  platform proxy. Classes defined in the app cannot run there ("no such actor class"). Appending
  exports to the adapter's entry in dev does not help, because the dev server never runs that
  entry. Fix: `pnpm dev` also starts a sibling Worker (`hitchflow-runtime`) that hosts the
  classes, and the generated dev config binds to it by `script_name`. Verified with Durable
  Object RPC and Workflow creation from a route.
- **Consequence for the review tool:** `HTMLRewriter` only exists in workerd, so the review
  proxy belongs in `src/worker/` (runtime), with Vite forwarding `/_r/*` to it in dev.

## 2. Password hashing cost

PBKDF2-SHA256 via WebCrypto in local workerd:

| Iterations           | CPU time |
| -------------------- | -------- |
| 100,000              | 17 ms    |
| 310,000              | ~55 ms   |
| 600,000 (OWASP 2023) | ~102 ms  |

Far over the free plan's 10 ms limit, comfortably inside the paid plan's 30 s default. Hitchflow
first used 600,000 iterations, which failed on the first real deploy: Cloudflare's production
runtime rejects PBKDF2 above 100,000 iterations, while local workerd has no such cap. It now uses
100,000 (about 17 ms) plus a pepper derived from `APP_SECRET`, and stores the count with each hash.

## 3. Runtime-switchable design system

The shadcn-svelte CLI writes one style's classes into each component. Upstream also keeps a
style-neutral form (`cn-*` classes) plus one CSS file per style scoped under `.style-<name>`,
which is how its own `/create` page previews styles live. Hitchflow vendors that form
(`scripts/sync-shadcn.mjs`, pinned commit). Findings:

- Each style compiles to ~265 KB of CSS (~22 KB gzipped), so all eight in the main bundle
  would be ~2 MB. Instead each style and each of the 26 fonts is emitted as its own asset via
  Vite `?url` imports, and only the active ones are linked.
- Menu color (inverted, translucent) is a CLI transform upstream; Hitchflow implements it in
  CSS (`:root[data-menu-color]` selectors and the `dark` variant), so server-rendered pages are
  right on first paint without upstream's MutationObserver.
- Icons: a mapping mined from upstream's ~900 icon usages, plus a small local supplement, feeds
  `scripts/build-icons.mjs`, which emits one module per icon library and fails the build if any
  icon is missing from any library (49 icons × 5 libraries today).
- The preset codec is vendored too, so `b3S8qor20` round-trips exactly and the theme variables
  match what the CLI wrote for it (checked in `tests/unit/theme.test.ts`).
- TypeScript 6 DOM types break upstream's `WithElementRef<T, U extends HTMLElement>` for
  `<select>`; Hitchflow's `utils.ts` drops the constraint.

## 4. Rate limiting

The mock API (`tests/mock-webflow`) counts requests per token in fixed one-minute windows and
returns `X-RateLimit-*` headers and `429` + `Retry-After`, as Webflow documents. The first token
bucket refilled continuously and, once Webflow reported zero remaining, trickled requests into
429s. `WebflowGate` now records when a window starts (Remaining = Limit − 1) and blocks until it
ends once Remaining reaches 0; background work keeps 20% of capacity free for people. Unit tests
cover pacing 25 requests against a 10/min limit with no 429s, and `Retry-After` handling.

## 5. Review proxy fidelity

`spikes/review-proxy/worker.ts` is a ~150-line prototype of the review canvas proxy: it fetches a
page from an allowed host, strips framing headers (`X-Frame-Options`, CSP), rewrites same-site
URLs in HTML and CSS with `HTMLRewriter` so navigation stays inside `/_r/<host>/…`, and injects a
shim first in `<head>`. The page is shown in an iframe sandboxed **without** `allow-same-origin`
(an opaque origin, so site scripts can never act as the signed-in user); the shim supplies
in-memory `localStorage`, `sessionStorage` and `document.cookie`, which otherwise throw there.
`run.cjs` screenshots each site directly and through the proxy at 1280×800.

Framing is not optional: 4 of the 6 production sites checked send `X-Frame-Options: SAMEORIGIN`
and `frame-ancestors 'self'`, so a plain iframe would be blank.

| Site         | Renders              | Pixel diff* | Script errors direct → proxied | Internal link stays proxied          |
| ------------ | -------------------- | ----------- | ------------------------------ | ------------------------------------ |
| webflow.com  | ✅                   | 16.8%       | 0 → 2                          | ✅                                   |
| jasper.ai    | ✅ (load event late) | 11.2%       | 1 → 10                         | ✅                                   |
| relume.ai    | ✅                   | 1.5%        | 0 → 0                          | ❌ (link into their non-Webflow app) |
| finsweet.com | ✅                   | 4.1%        | 1 → 3                          | ✅                                   |
| lattice.com  | ✅                   | 3.5%        | 0 → 2                          | ✅                                   |
| flowbase.co  | ✅                   | 0.0%        | 0 → 2                          | ✅                                   |
| mural.co     | ✅                   | 0.0%        | 2 → 2                          | (no suitable link)                   |

\* Share of pixels that differ noticeably. On inspection the larger numbers are not rendering
defects: auto-scrolling carousels caught at a different moment, an A/B-tested header button, and
cookie banners that do not appear in the sandbox.

What the errors are:

- **Consent managers** (Transcend and similar) refuse to run on an unknown domain. That is
  welcome: no cookie banners over the page while reviewing.
- **Scripts reaching for `window.top` / `parent`**, blocked by the sandbox. Harmless.
- **Jasper:** a smooth-scrolling library failed to initialise (`Lenis is not defined`) and the
  `load` event took over 45 s because of a slow third-party resource. The page still looked
  right. The review agent must start on `DOMContentLoaded` rather than `load`.

Problems found and fixed in the prototype:

- `www.` → apex redirects (and the reverse) left the proxy and hit the framing block. The real
  allowlist will be the site's domains from Webflow's API plus its `webflow.io` subdomain, with
  `www` and apex treated as one site.

Problems to handle in phase 4:

- **Client-side routers.** Relume's `/app` is a separate single-page app whose router rewrote
  the URL to `/app/_r/…`. Plain Webflow pages do not do this, but the planned
  `history`/`location` shim is needed for sites that embed such apps.
- **Failed requests** (6–118 per site, most on flowbase.co) are not yet broken down; none
  changed what rendered. Expected causes are analytics beacons and requests that rely on cookies.
- **HTMLRewriter is workerd-only**, so the proxy lives in `src/worker/`; Vite forwards `/_r/*`
  to the runtime Worker in dev.

**Verdict:** the zero-install proxy approach is viable for Webflow sites. Embed mode stays a
phase 6 fallback for password-protected pages and sites with unusual scripts; it does not need
to move earlier.

## 6. Deploy

`pnpm build` then `wrangler deploy --dry-run` succeeds: one Worker, 84 modules, 2.0 MB
(420 KB gzipped), with all bindings (three Durable Objects, the Workflow, D1, R2, assets).
`wrangler.jsonc` follows Cloudflare's own deploy-button templates: placeholder `database_id`,
migrations applied by binding name in the `deploy` script, secrets declared in
`.dev.vars.example` and described under `cloudflare.bindings` in `package.json`.

Still to verify with a real account: the button itself (it needs this repository to be public),
Durable Object and Workflow provisioning through it, and migrations in Workers Builds.

## 7. Open: needs a real Webflow token

- **Webhooks created with a site token:** does each get its own `secretKey` as documented, and
  which trigger types does a site token accept? (`POST /sites/{id}/webhooks` says it needs an
  OAuth app token, while the webhooks guide says site tokens work and return a `secretKey`.)
- **Rich text round trip:** read, change one word, write back, and diff the HTML.

Both take about ten minutes with a test site and a token; they are the first task of phase 2.
