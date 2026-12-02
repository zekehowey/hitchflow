# Hitchflow: build plan

Hitchflow is a self-hosted, white-label client portal for Webflow. You deploy it to your own Cloudflare account, paste a Webflow site token for each site, and get:

1. A CMS and site-content editor with permissions far more granular than Webflow's own roles.
2. A Pastel-style review tool: clients pin comments on the real site from a share link.
3. An approval queue, revision history and audit log sitting between clients and Webflow.
4. Your own branding: product name, logos and a full shadcn-svelte design system, so clients see your portal, not Hitchflow.

One deployment serves one agency or freelancer: many Webflow sites, many clients, one Cloudflare account. It is not multi-tenant SaaS.

Deployers are assumed to be on the Workers Paid plan ($5/month, card on file). That removes the free plan's 10 ms CPU and 50-subrequest limits and gives D1 10 GB per database.

Status: phase 0 complete (see section 10 and `spikes/README.md`).

---

## 1. What the Webflow Data API allows

I read the full v2 OpenAPI spec (156 operations), the v2 beta spec (44 more) and every guide page. Section 12 maps every endpoint group to a module. The findings that shape the design:

### Fully editable through the API

| Area | What we can do |
| --- | --- |
| CMS items | List with filter/sort/search, create, update, delete, archive, publish, unpublish, per locale. Up to 100 items per request. |
| CMS schema | Create and delete collections; add and delete fields; change a field's display name, help text and required flag. |
| Assets | List, upload (two-step S3 upload with MD5 hash), rename, alt text, delete, folders. |
| Page settings | Title, slug, SEO title and description, Open Graph. JSON-LD schema markup (beta). |
| Forms | List forms and submissions, edit hidden fields on a submission, delete submissions. |
| Publishing | Publish the whole site or one page to the webflow.io subdomain and/or chosen custom domains. |
| Webhooks | Create, list and delete. Site tokens get a per-webhook `secretKey` for signature checks. |
| Webflow comments | List threads and replies, reply, resolve. |
| Custom fonts | Full CRUD. |
| Ecommerce | Products, SKUs, inventory, orders (update, fulfil, unfulfil, refund). |

### Hard limits you should know about

| Limit | Consequence for this app |
| --- | --- |
| **Static page content can only be written in secondary locales.** `POST /pages/{id}/dom` and the component content endpoints reject the primary locale. There is no API for creating pages, or for elements, styles or layout. | "Same editing as Webflow" is achievable for CMS, assets, SEO, forms and publishing. It is not achievable for static page text in the primary locale. The plan covers this with *suggested edits* (section 6.5): the client edits text visually, CMS-bound text is applied through the CMS API, static text becomes a before/after task for you. |
| Site tokens cannot call custom code endpoints or `GET /token/authorized_by`. | Custom code screens only appear if an OAuth app token is connected (optional, late phase). |
| Rate limit is per token: 60 requests/min on Starter and Basic site plans, 120 on CMS, Ecommerce and Business. Site publish is limited to one per minute. | All Webflow calls go through a central rate limiter. CMS content is mirrored in D1 so browsing and searching cost no Webflow calls. |
| Scheduled publishing is not exposed by the API. | The app implements its own scheduled publish. |
| Field validation rules are read-only through the API. | The editor enforces the rules it reads; rules themselves are still set in the Designer. |
| CMS image and file fields accept only a public URL. | Uploads go to Webflow Assets first; the returned hosted URL is written to the field. |
| Rich text code blocks are dropped by the API. | The rich text editor does not offer code blocks. |
| Webflow comment threads cannot be created through the API, only replied to and resolved. | The review tool keeps its own comments. Webflow-native threads are synced in read/reply/resolve form. |
| Tokens expire after 365 days without use; five tokens per site. | Token health check and a rotation screen. |
| Redirects, robots.txt, well-known files, activity logs, site and workspace members, branches, sitemap settings and llms.txt are Enterprise only. Analyze, Optimize and AEO depend on those products being enabled. | Capability detection hides what a token cannot do. These modules ship last. |

### Terms of service

You already flagged the risk. The relevant clauses in the Developer Terms are "you will not make available to a third party any token" and "will not use the Developer Resources to compete with Webflow". A deployment where the token stays encrypted inside the owner's own Cloudflare account, and clients never see it, fits the first. Whether a free open-source client portal counts as competing is a judgement call I can't make for you; it is worth a read before the repo goes public.

---

## 2. Decisions already made

| Question | Decision |
| --- | --- |
| Review tool mechanism | Proxy by default (zero install, like Pastel), plus an optional embed script for sites where proxying is imperfect. |
| Sign-in | Invite link, then password or passkey. Works on a bare workers.dev deploy. Email is an optional add-on. |
| Approvals | Per role: write directly, write as draft only, or submit for approval. |
| Build order | CMS, pages/SEO, assets, forms and the review tool first. Ecommerce, localization and Enterprise modules last. |
| Framework | SvelteKit on Cloudflare Workers. |
| Tenancy | Single tenant per deployment. |
| Cloudflare plan | Workers Paid assumed. |
| Product name | Hitchflow (hitchflow.app). |
| Design system | shadcn-svelte, default preset `b3S8qor20` (Mira style, neutral base, amber theme, Nunito Sans, Lucide icons). Every dial is changeable at runtime by admins. |
| Sites | Many sites per deployment, a site switcher, and people managed per site (section 5). |
| Rendering | Client-side only (`ssr = false`). Navigation is instant; each screen shows skeletons while its data loads. The server sends a shell with the saved branding already in it. |
| Data | SvelteKit remote functions (`query` / `command`) in `src/lib/remote/*.remote.ts`, each checking permissions on the server. No `load` functions besides the session. |
| Realtime | A priority. Every write publishes which topics changed to a `RealtimeHub` Durable Object; open screens re-fetch those queries. Presence everywhere (section 3.1). |

---

## 3. Architecture

```
Browser (SvelteKit app)            Guest reviewer (share link)
        |                                   |
        v                                   v
+---------------------------------------------------------------+
| Cloudflare Worker (SvelteKit via adapter-cloudflare)          |
|                                                               |
|  routes -> services -> policy engine -> Webflow client        |
|                |             |               |                |
|            approvals     audit log      WebflowGate (DO)      |
|                                                               |
|  /_r/...  review proxy (HTMLRewriter)                         |
|  /hooks/webflow  webhook receiver                             |
+---------------------------------------------------------------+
     |           |              |                 |
     D1          R2        Durable Objects     Workflows
  app data    screenshots  WebflowGate         SiteSync
  CMS mirror  attachments  ReviewRoom          BulkOperation
  revisions   exports      SiteSync debounce   ScheduledPublish
```

### Cloudflare resources

| Resource | Use | Paid plan note |
| --- | --- | --- |
| Worker + static assets | SvelteKit app, API, proxy, webhook receiver | 30 s CPU per request by default (up to 5 min), 10,000 subrequests |
| D1 `DB` | Users, permissions, CMS mirror, comments, change requests, revisions, audit log | 500 MB per database |
| R2 `FILES` | Logos, screenshots, comment attachments, image/PDF canvases, exports, large revision blobs | 10 GB-month free, then usage-based |
| Durable Objects (SQLite) | `WebflowGate` rate limiter per token; `ReviewRoom` realtime per review project; `SiteSync` webhook debounce | 100,000 requests/day |
| Workflows | Initial and repair sync, bulk import/export, scheduled publish, queued site publish | 30 s CPU per step by default, 10,000 steps per instance |
| Cron trigger | Reconciliation sweep, webhook health check, cleanup | 5 per account; we use 1 |
| Email (optional) | Cloudflare Email Service binding or a Resend API key | Free plan sends only to verified addresses, so it stays optional |
| Browser Rendering (optional) | Server-side screenshots when client-side capture fails | 10 minutes/day |

No KV and no Queues: sessions live in D1, proxy assets use the Cache API, and webhook bursts are coalesced in a Durable Object, which keeps the number of moving parts down. Queues can be added later if webhook volume needs them.

### Stack

- SvelteKit 3 with Svelte 5 and TypeScript, `@sveltejs/adapter-cloudflare`.
- Tailwind 4 with shadcn-svelte components, vendored in their style-neutral form (section 6.0).
- Drizzle ORM on D1. `drizzle-kit` generates SQL migrations; `wrangler d1 migrations apply` runs them in the `deploy` script.
- Valibot for input validation on every server entry point.
- Tiptap (ProseMirror) for rich text.
- A thin Webflow fetch client we own, with lean hand-written types checked against the pinned OpenAPI spec by contract tests. (Types generated with `openapi-typescript` came to 2 MB per spec, so they are only a local reference tool.) The official `webflow-api` SDK is not used: we need direct access to rate-limit headers, the EU base URL and a small bundle.
- Vitest for unit and integration tests, Playwright for end-to-end, and a mock Webflow API generated from the pinned spec (every endpoint answers from its schema; tokens, scopes and rate limits are enforced).

### Framework notes (settled in phase 0)

1. **Durable Objects, Workflows and cron in one Worker.** The SvelteKit adapter only exports a fetch handler. `scripts/postbuild.mjs` bundles `src/worker/` with esbuild and writes a wrapper entry that re-exports SvelteKit's handler plus those classes and `scheduled`. In `vite dev` SvelteKit runs in Node with bindings from Wrangler's platform proxy, which cannot host classes from the app, so `pnpm dev` also starts a sibling `hitchflow-runtime` Worker and points the bindings at it by `script_name`. Both dev configs are generated from `wrangler.jsonc`.
2. **SvelteKit 3 specifics.** `#lib` replaces `$lib` (Node subpath imports, so imports need `.js` extensions); `Handle` moved to `@sveltejs/kit/hooks` and `$app/environment` to `$app/env`.
3. **Client-side rendering.** `ssr = false` app-wide. `hooks.server.ts` still injects the branding (theme variables, style and font stylesheets, title, favicon) into the HTML shell so the first paint is branded; the root layout takes over those tags on mount. `HTMLRewriter` is workerd-only, so worker-only paths (`src/worker/routes.json`: realtime today, the review proxy later) are routed to `src/worker` by the production entry and proxied to the runtime Worker by Vite in dev.

### 3.1 Realtime and editing collisions

- **Transport.** One `RealtimeHub` Durable Object per scope (`deployment`, and `site:<id>` per site), holding hibernating WebSockets. `/api/realtime` authenticates the session cookie, checks Origin and site access, then hands the socket to the hub.
- **Invalidation, not data.** After any write, the server publishes the topics that changed (`users`, `site:<id>:members`, later `site:<id>:collection:<cid>`…). Browsers re-fetch the matching remote queries, so every read still passes the same permission checks. After a reconnect, everything open re-fetches.
- **Access changes are immediate.** Removing or demoting someone closes their sockets and makes their tabs re-check access; removed people are sent off the site at once.
- **Presence.** Each tab reports its path and focus (`item:<id>`, `field:<slug>`); avatars show who else is on a screen.
- **Collisions in the CMS (phase 2).** The item editor shows who else has the item open and which field they are in; a field someone else is typing in is softly locked with their name; saves send the item's `lastUpdated` and are refused with a merge view if it changed underneath; other people's saves appear live in open editors (fields you haven't touched update in place).

### Repository layout

```
src/
  worker/                   Worker-only code (workerd): Durable Objects, Workflows, cron, review proxy
    index.ts                exports merged into the deployed entry by scripts/postbuild.mjs
    webflow-gate.ts         per-token rate limiter
    review-room.ts          realtime review comments and presence
    site-sync.ts            webhook debounce + SiteSync Workflow
    review-proxy.ts         (phase 4) HTMLRewriter proxy for the review canvas
  lib/
    server/
      webflow/              client, rate limiter, lean API types
      auth/                 sessions, passwords (passkeys and invites in phase 1)
      db/                   Drizzle schema
      policy/               (phase 1) permission engine and presets
      services/             (phase 2+) cms, assets, pages, forms, publish, review, approvals
      sync/                 (phase 2) mirror, webhooks, reconciliation
    theme/                  design-system catalog, runtime theme state, vendored styles
    icons/                  icon map and generated per-library icon sets
    components/
      ui/                   vendored shadcn-svelte components (do not edit; see UPSTREAM.md)
      app/, branding/       app shell, site switcher, branding controls
  routes/
    (auth)/                 setup, login
    (app)/                  authenticated app: /s/[siteId]/…, /sites, /settings/…
    brand/[id]/             public logo files from R2
    hooks/webflow/          (phase 2) webhook receiver
overlay/                    (phase 4) injected review agent and embed script (separate build)
scripts/                    dev runner, post-build wrapper, shadcn sync, icon build
spikes/                     phase 0 experiments and results
migrations/
tests/                      unit tests and the mock Webflow API
```

---

## 4. Webflow integration layer

**Connecting a site.** Paste a site token. The server calls `GET /token/introspect` for scopes, rate limit and authorised site IDs, then `GET /sites` for site details, domains and locales. The setup screen shows a scope checklist: which modules each missing scope would unlock. A region switch selects `api.eu.webflow.com` for EU-hosted workspaces. Add more sites by pasting more tokens.

**Token storage.** AES-256-GCM, key derived with HKDF from the `APP_SECRET` Worker secret. Decrypted only inside the Webflow client. Never returned to the browser, never logged.

**`WebflowGate` Durable Object, one per token.** A token bucket seeded from `X-RateLimit-Limit` and `X-RateLimit-Remaining`. Webflow counts requests in fixed one-minute windows, so when it reports zero remaining the gate blocks until that window ends. Background work cannot use the last 20% of capacity, so interactive requests stay responsive. It honours `Retry-After` on 429 and keeps a separate one-per-minute gate for site publish.

**CMS mirror in D1.** Collections, fields, items (per locale, staged and live state), pages, assets and forms are mirrored. Reads come from the mirror; writes go to Webflow first and the response updates the mirror. This is what makes fast search, reference pickers, item-level permission filters and one-click restore possible under a 60 requests/min limit.

**Keeping the mirror fresh.**
- First connection starts a `SiteSync` Workflow that pages through everything, 100 records at a time, one step per page so each retries on its own.
- The app registers webhooks for `collection_item_created`, `_changed`, `_deleted`, `_published`, `_unpublished`, `page_created`, `page_metadata_updated`, `page_deleted`, `site_publish`, `form_submission` and `comment_created`.
- The receiver verifies the HMAC-SHA256 signature against the stored `secretKey` and rejects timestamps older than five minutes. It writes the event to an inbox table and returns 200 at once. A `SiteSync` Durable Object alarm debounces bursts into one targeted refresh.
- A cron sweep reconciles drift every few hours and re-registers webhooks that Webflow deactivated after delivery failures.
- Every list screen has a manual refresh.

**Capability detection.** Scopes come from introspection. Enterprise and product-gated endpoints are probed once and remembered. The UI shows only what the token can do.

**Optional token types, later.** OAuth app credentials (unlocks custom code and `authorized_by`) and a workspace token (unlocks workspace audit logs).

---

## 5. Permissions

The Webflow token can do everything its scopes allow, so every restriction is enforced in the Worker. Routes never call the Webflow client directly: they call services, and every service method calls `authorize(actor, action, resource)` first. The default is deny.

### Sites and people

- **Many sites per deployment.** Owners and admins connect sites from the Sites page by pasting each site's token (one token can cover several sites). Every site appears in the **site switcher** at the top of the sidebar; everything below it (CMS, pages, review…) is scoped to the selected site, and the URL carries the site (`/s/<site>/…`) so links can be shared.
- **Deployment roles:** Owner (one or more; can do everything, including deleting the deployment's data), Admin (everything except managing owners), Member (sees only sites they are added to).
- **Site roles**, per site: **Site manager** (adds, removes and re-roles people on that site, creates share links, manages the site's roles; cannot connect or disconnect sites or touch other sites), plus the content roles below. A client's in-house marketing lead can be a site manager for their own site without seeing your other clients.
- **People page per site** (phase 1): invite by link, choose a role, see pending invites, remove access. Admins also get a deployment-wide Users page showing every person and their sites.
- A person can hold different roles on different sites; the switcher only lists sites they can open.

### Model

- **Users** belong to **groups** (for example "Acme Co"). Users or groups get **roles** per site.
- A **role** is a policy (built: `src/lib/permissions/policy.ts`). A person's roles on a site combine as a **union**: anything any of their roles allows is allowed, and restricting someone means giving them a narrower role. This replaced the allow/deny grant model in the first draft of this plan: it is easier to explain in the role matrix and impossible to misconfigure into a lock-out. "After approval" write mode behaves as drafts-only until approvals ship in phase 3.
- **Resource tree:** deployment → site → module → collection → item or field; pages → page; assets → folder; forms → form; review → project.

### What can be controlled

| Level | Controls |
| --- | --- |
| Site | Which sites a user sees at all, and whether they can manage that site's people. |
| Module | CMS, assets, pages, forms, publishing, review, settings: each on or off. |
| Collection | View, create items, edit, delete, archive, publish, unpublish, bulk actions, import/export, edit schema. |
| Field | Hidden, read-only or editable, per collection per role. Slug is a field like any other, so slug changes can be locked. |
| Item | All items; only items the user created; items matching a filter (for example `client` reference equals this user's group, or `status` option equals Draft); or an explicit list. |
| Locale | Which locales a user may read or write. |
| Write mode | Per collection: direct, draft only (cannot publish, forced `isDraft: true`), or approval required. |
| Publishing | Publish items; publish site to staging only; publish site to named custom domains; publish single pages. |
| Pages | Per page or folder: view, edit SEO, edit Open Graph, edit slug, edit schema markup. |
| Assets | Per folder: view, upload, edit alt text, rename, delete. Allowed file types and maximum size. |
| Forms | Per form: view submissions, export, delete. Field redaction for personal data. |
| Rich text | Allowed formatting per field (for example no H1, no embeds, no images). |
| Quotas | Maximum items a role may create per collection. |
| Review | View comments, comment, resolve, see internal notes, manage projects and share links. |
| Admin | Manage users, roles, sites, tokens, branding, audit log. |

### Making it usable

- Presets: Site manager, Editor, Author (own items only), Reviewer (comments only), Viewer. Custom roles start as a copy of a preset and can be shared across sites or kept per site.
- A matrix editor: collections down the side, actions across the top, a drawer per collection for field rules and item filters.
- **View as user**: an admin previews the app exactly as a given user sees it.
- An "explain" panel on any denied action shows which grant decided it.

### Enforcement details

- Reads: hidden fields are removed from mirror results before they leave the server. Item filters are compiled to SQL on the mirror.
- Writes: the server loads the current item, merges only the fields the actor may edit, validates, and rejects anything else. A client cannot smuggle a field into a request.
- The engine is covered by table-driven tests, including a test that fails if any service method is missing its `authorize` call.

---

## 6. Modules

### 6.0 White-label branding (built in phase 0)

Admins open **Settings → Branding** and control everything clients see:

- **Identity:** product name (sidebar, sign-in page, browser tab), a logo for light backgrounds, an optional dark-mode logo, and a square icon used as the favicon. Uploads go to R2 (PNG, JPEG, WebP or SVG up to 1 MB; file signatures are checked; SVGs are served with a sandboxing CSP).
- **Every dial on shadcn-svelte's /create page:** style (Vega, Nova, Maia, Lyra, Mira, Luma, Sera, Rhea), base color, theme color, chart color, icon library (Lucide, Tabler, Hugeicons, Phosphor, Remix Icon), body font and heading font (26 each), radius, menu accent and menu color (including inverted and translucent menus).
- **Presets:** the current settings as one shadcn-svelte preset code, copy and paste a code or a `/create?preset=` link, open the current look in shadcn's builder, reset to Hitchflow's default `b3S8qor20`.
- **Live preview:** every change applies to the whole app instantly, with a component sampler beside the controls; nothing is saved until **Save**, and leaving or discarding restores the saved look.

How it works: the shadcn-svelte CLI bakes one style into each component's class strings, which would make style a build-time choice. Upstream also keeps components in a style-neutral form (`cn-*` classes) with each style as a CSS file scoped under `.style-<name>`. `scripts/sync-shadcn.mjs` vendors that form at a pinned commit. Each style and font is built as its own CSS file, and the page links only the active ones (about 22 KB gzipped per style), so switching is a class swap on `<html>` plus a stylesheet. Colors and radius are CSS variables rendered by the server. Icons go through one component backed by per-library icon sets generated by `scripts/build-icons.mjs`, which checks every icon exists in all five libraries. The server renders the saved branding into the first response, so there is no flash of the default theme.

### 6.1 CMS editor

- **Collection list** with item counts and the user's access level.
- **Item table:** configurable columns, search, filter and sort from the mirror, saved views, bulk actions. Status chips match Webflow: Published, Changes in draft, Draft, Queued to publish, Archived.
- **Item editor,** one input per field type:

| Field type | Editor |
| --- | --- |
| PlainText | Single or multi-line input with length rules |
| RichText | Tiptap, producing Webflow-compatible HTML; `<wf-component>` instances preserved as locked blocks that round-trip untouched |
| Image, MultiImage | Upload or pick from Assets; alt text; reorder |
| File | Upload or pick from Assets |
| VideoLink, Link, Email, Phone | Validated inputs |
| Number | Numeric input honouring format rules |
| DateTime | Date and time picker in the site's time zone |
| Switch, Color | Toggle, colour picker |
| Option | Select from the field's options |
| Reference, MultiReference | Searchable picker backed by the mirror |
| ExtFileRef, User | Read-only |

- Required flags and validation rules from the schema are enforced in the browser and again on the server.
- Slug is generated from the name, checked for uniqueness, and changing a published slug shows a broken-links warning.
- **Actions:** save draft, save and queue for next publish, publish now, unpublish, archive, duplicate, delete, schedule publish.
- **Conflict safety:** the item's Webflow `lastUpdated` is compared before a write. A `ReviewRoom`-style presence channel shows who else has the item open.
- **Local autosave** of unsaved edits in the browser.
- **Preview:** opens the item's page on the staging domain through the review proxy, beside the editor.
- **Locales:** a locale switcher when the site has secondary locales.
- **Schema management** (admins): create and delete collections, add and delete fields, edit display name, help text and required flag.
- **Import and export** as CSV through a Workflow.

### 6.2 Assets

Folder tree, grid and list views, search, upload with drag and drop, alt text, rename, delete, create folder. Upload computes the MD5 hash, requests the upload from Webflow, relays the file to the returned S3 URL, then refreshes the mirror. The same picker is used by CMS image and file fields.

### 6.3 Pages and SEO

Page tree with folders, drafts and archived state. Per-page editor for title, slug, SEO title and description, Open Graph, and JSON-LD schema markup (beta). A bulk SEO table for editing many pages at once, with character counters and a search-result preview. Static content is shown read-only in the primary locale and is editable in secondary locales.

### 6.4 Forms

Forms list, a submissions inbox per form with search, CSV export, delete, and hidden-field editing. New submissions arrive by webhook and raise a notification.

**File uploads without a paid site plan.** Webflow only accepts file upload fields on paid site plans. Hitchflow can take the uploads instead:
- A small script, added once to the site's custom code (Hitchflow shows the snippet and checks it is installed), turns file inputs marked with `data-hitchflow-upload` into upload buttons.
- Files go straight to the deployment's R2 bucket through short-lived signed upload URLs from the Worker. The form then submits a hidden field holding links to the files, so the submission reaches Webflow, its notification emails and any integrations as normal.
- The Forms inbox shows the files inline, with download, preview and delete.
- Protection:
  - Cloudflare Turnstile on upload;
  - per-form size and type limits (allow-listed MIME types, checked against file signatures);
  - per-site and per-IP rate limits in a Durable Object;
  - unguessable links whose downloads require a signature or a signed-in user;
  - a retention setting that deletes files after N days.
- Files nobody submitted (uploaded, then the form was abandoned) are deleted by the cron after a day.

### 6.5 Review tool

**Canvases.** A review project points at a connected site's staging or live domain. Image and PDF canvases come later.

**Share links.** A link carries a signed, scoped token. Per-link settings: guest commenting with just a name and email, optional password, expiry, pause commenting, restrict to certain pages.

**How the proxy works.**
- The canvas is an iframe pointing at `/_r/<signed token>/<path>`. The token names the project and allowed hosts and expires.
- The Worker fetches the page from the allowed host and streams it through `HTMLRewriter`: it rewrites `href`, `src`, `srcset`, `action` and `poster`, removes CSP, frame-blocking headers and `integrity` attributes, drops cookies, and injects the review agent at the top of `<head>`.
- Stylesheet `url()` references are rewritten in a streaming pass. A small runtime shim patches `fetch`, `XMLHttpRequest`, `history` and form submission so in-page navigation and requests stay inside the proxy.
- **Isolation.** The proxied site's scripts must never be able to act as the signed-in user. The iframe is sandboxed without `allow-same-origin`, which gives it an opaque origin: no access to the app's cookies, storage or parent window. Authentication for proxied requests is the token in the path, not a cookie. In-memory shims stand in for `localStorage`, `sessionStorage` and `document.cookie`, which are unavailable in an opaque origin.
- The proxy fetches only hosts attached to the project, refuses IP literals and private ranges, caps response size, rate-limits per token, and sends `X-Robots-Tag: noindex`.
- Form submissions are blocked in review mode by default so reviewers do not create real submissions.

**The injected agent** is small. It reports the element under the pointer, builds selectors, tracks scroll and resize, positions pins, captures screenshots, runs text-edit mode, and reports navigation. Comment UI is drawn by the parent app. The two talk over `postMessage`, authenticated by window reference and a per-session nonce.

**Modes:** Browse, Comment, Edit text. Device presets resize the canvas; each comment records viewport width and the Webflow breakpoint.

**Pins.** Each stores a robust selector (preferring Webflow's `data-w-id`), a text fingerprint, the offset within the element, page coordinates as fallback, viewport, scroll position, URL, browser, OS and pixel ratio. On load, pins re-anchor; any that cannot are listed as detached and keep their screenshot.

**Screenshots** are captured in the browser and stored in R2. Cross-origin images are re-fetched through an allowlisted asset route so the capture is not tainted.

**Threads.** Replies, @mentions, attachments, labels, status (open, in progress, resolved), assignee, priority, due date. Visibility is either client-visible or internal-only, so your team can discuss privately on the same pin.

**Inbox.** All threads across pages as a list or a board by status, with filters by page, label, assignee and round. Export to CSV or Markdown.

**Review rounds.** Close a round to archive its resolved threads and start a clean pass. `site_publish` webhooks mark which threads predate the latest publish.

**Realtime.** A `ReviewRoom` Durable Object per project uses hibernating WebSockets for live comments and presence.

**Webflow-aware features, which Pastel cannot offer:**
- On a collection page, the app matches the URL to the CMS item in the mirror and adds an "Open in editor" link to the thread.
- **Suggested edits.** In Edit text mode the reviewer changes copy in place. The app looks for the original text in the matching item's fields.
  - Found in a CMS field: the suggestion carries an "Apply to CMS" button, which runs through the normal permission and approval pipeline.
  - Static text in a secondary locale: applied through the page content API.
  - Static text in the primary locale: becomes a before/after task for the designer, because the API cannot write it.
- Webflow's own comment threads are synced into the same inbox, with reply and resolve.

**Embed mode (optional, later).** One script tag pasted into the site's custom code. It stays dormant unless the visitor arrives with a review token. The overlay runs in a shadow root on the real page and calls the app's API with the review token. Use it for password-protected pages, logged-in areas or sites with scripts that resist proxying.

### 6.6 Approvals, revisions and audit

- **Change requests.** When a role's write mode is "approval", an edit, create, delete, publish or upload is stored as a change request with a field-by-field diff, including a rich text diff. An approver can approve, edit then approve, or reject with a note. If the item changed in Webflow meanwhile, the request is flagged stale and shows a three-way comparison.
- **Revisions.** Every applied write stores the before and after snapshot. Each item gets a history timeline with one-click restore. Webflow's API has no item history, so this is new capability. Retention is configurable.
- **Audit log.** Who did what, when and from where, for every mutation, publish, login and permission change. Filterable and exportable.

### 6.7 Publishing

- Publish individual items, single pages, or the site.
- Site publish lets the user choose the webflow.io subdomain and specific custom domains, limited by permission. A summary lists what is queued: changed items and pending drafts.
- A `PublishSite` Workflow queues requests behind the one-per-minute limit and reports progress.
- **Scheduled publish** for items and for the site, using a Workflow that sleeps until the chosen time, then re-checks permissions before acting.

### 6.8 Notifications

In-app notifications for mentions, assignments, approval requests and decisions, new form submissions and failed syncs. Email delivery is used when a provider is configured, with per-user preferences and a daily digest option.

### 6.9 Later modules

| Module | Contents |
| --- | --- |
| Localization | Per-locale CMS editing, static page and component translation in secondary locales, a translation status view. |
| Ecommerce | Products, SKUs, inventory, orders with fulfil, unfulfil and refund, order notes and tracking. |
| Analytics | Read-only dashboards for Analyze, AEO and Optimize where the site has them. |
| Site settings | Webhook manager, custom fonts, Google tags, custom domains. |
| Enterprise | Redirects, robots.txt, well-known files, activity logs, site and workspace members, branches, sitemap settings, llms.txt. |
| OAuth app | Optional app credentials for custom code and scripts management. |
| Integrations | Outbound webhooks for review events, and an MCP server so coding agents can read and act on review threads. |

---

## 7. Data model (D1)

| Group | Tables |
| --- | --- |
| Identity | `users`, `credentials` (password hashes, passkeys), `sessions`, `invites`, `groups`, `group_members` |
| Access | `roles`, `grants`, `memberships` (user or group × site × role) |
| Webflow | `sites` (encrypted token, region, scopes, capabilities), `webhooks`, `webhook_inbox`, `sync_state` |
| Mirror | `wf_collections`, `wf_fields`, `wf_items` (per locale, field data as JSON, draft and published state), `wf_pages`, `wf_assets`, `wf_asset_folders`, `wf_forms`, `wf_form_submissions`, `wf_comments` |
| Workflow | `change_requests`, `revisions`, `scheduled_jobs`, `audit_log` |
| Review | `review_projects`, `review_links`, `review_rounds`, `review_threads`, `review_comments`, `review_labels`, `attachments` |
| Other | `notifications`, `settings` (branding and deployment settings as JSON) |

Field data is stored as JSON with generated columns and indexes for name, slug, status and timestamps. A 10,000-item site at roughly 5 KB per item is about 50 MB, well inside D1's 10 GB per database. Large revision blobs spill to R2.

---

## 8. Auth and security

- **First run.** `/setup` creates the owner account and is closed once any account exists. Whoever opens a fresh deployment first becomes the owner, so the deployer should do this right after deploying.
- **Invites.** Single-use, expiring links that the admin copies and sends. The recipient sets a password or registers a passkey.
- **Passwords.** PBKDF2-SHA256 through WebCrypto at 100,000 iterations (the most Cloudflare's production runtime allows), with a per-user salt and a pepper derived from `APP_SECRET`. The iteration count is stored per hash.
- **Passkeys.** WebAuthn.
- **Sessions.** Random tokens stored hashed in D1, in a `__Host-` cookie that is HttpOnly, Secure and SameSite=Lax, with 30-day idle and 90-day absolute expiry. State-changing requests require a matching Origin (SvelteKit's built-in check).
- **Login throttling** per account and per address.
- **Guests** on share links are confined to their review project and have no route to CMS data.
- **Content safety.** Rich text is sanitised against an allowlist on the server before it reaches Webflow. Comment content is escaped. The app sets a strict Content Security Policy.
- **Secrets.** One required secret, `APP_SECRET`. Keys for token encryption, cookie signing and proxy tokens are derived from it with distinct HKDF labels.

---

## 9. Deployment

- The README carries a Deploy to Cloudflare button. Cloudflare clones the repo into the deployer's GitHub or GitLab account, provisions D1, R2 and the Durable Objects from `wrangler.jsonc`, and prompts for `APP_SECRET` (declared in `.dev.vars.example`, described in `package.json` under `cloudflare.bindings`).
- The `deploy` script applies D1 migrations by binding name, then runs `wrangler deploy`, so upgrades migrate automatically.
- After deploy: open the Worker URL, create the owner, paste a Webflow token. The setup wizard lists the exact scopes to tick when generating the token.
- **Updates.** The deployer's copy is a clone, not a fork. Its `.github/workflows/upgrade.yml` (weekly or on demand) runs `scripts/upgrade.mjs`, which merges the latest release and keeps the deployment's own `wrangler.jsonc` values, then opens a pull request; merging it triggers a Workers Build. See `docs/upgrading.md`.
- **Prerequisites:** the repository must be public (it is private today), and the deploying account needs the Workers Paid plan with R2 enabled.
- `wrangler.jsonc` ships placeholder resource IDs, the pattern Cloudflare's own templates use; the button creates the D1 database and R2 bucket and rewrites them in the deployer's copy.

---

## 10. Phases

Each phase ends with something usable and a deploy from a clean account.

**Phase 0 is done.** What was built and what the spikes found is in section 10.1 and `spikes/README.md`.

| Phase | Scope | Exit criteria |
| --- | --- | --- |
| **0. Foundations and spikes** ✅ | Scaffold SvelteKit on Workers with D1, R2, Durable Objects and Workflows. White-label branding. Mock Webflow server. The spikes in section 11. | A blank authenticated, brandable app builds for one Worker. Spike results are written up and the plan is adjusted. |
| **1. Platform core** ✅ (1a, 1b, 1c) | **1c (done):** passkeys: sign in with one, add, rename and remove them on the Account page, or accept an invite with a passkey instead of a password (and set a password later). **1b (done):** the permission engine. Roles are policies: modules, site rights (people, roles, sync, site publish), and per CMS collection access, create, publish, archive, delete, how changes go live (directly, after approval, drafts only), which items (all, their own, or matching a field), per-field hidden / read-only / editable, quotas and rich text limits. Five presets (Site manager, Editor, Author, Reviewer, Viewer) and custom roles per site, edited in a matrix. Groups get roles on sites. A person's roles combine as a union. Every read and write is enforced on the server (hidden fields never leave it, item filters compile to SQL), refusals explain themselves, and a test fails if a remote function has no guard. View as user (read-only). **1a (done):** invites, Users page, per-site People pages and site managers, Account page, sign-in throttling, audit log viewer, realtime and presence. **Remaining:** groups, passkeys, permission engine, presets, role editor, view-as-user. Original scope: Invites, users and groups, per-site People pages and site managers, login throttling, passkeys. Permission engine, presets, role editor, view-as-user. Audit log viewer. (Setup, sign-in, connecting sites, the site switcher and the Webflow client already exist from phase 0.) | An owner invites a client who logs in and sees only the sites and modules granted; a site manager adds a colleague to their own site and cannot see any other site. |
| **2. CMS editor** ✅ (2a, 2b, 2c) | **2c (done):** live updates from Webflow (webhooks registered by Hitchflow, or added by hand when Webflow refuses the token; deliveries coalesced by the SiteSync Durable Object into targeted refreshes), item history with before/after diffs and undo, changes made in Webflow recorded in history, and an asset library picker for image fields. Field and item rules arrived with the permission engine (1b). **2b (done):** an editor for every field type, including rich text that keeps Webflow figures, embeds and components byte for byte; image and file uploads to Webflow Assets; new items; Save as draft, Save and Publish; unpublish, archive, restore and delete, one at a time or in bulk. Two people can edit the same item: saves send only the changed fields and are checked against Webflow, so edits to different fields both land, while a collision on the same field shows both versions to choose from. Other people's saves appear in place, and each field shows who is in it, with a soft lock. **2a (done):** a D1 copy of every collection, field and item, filled by the SiteSync Workflow on connect, every three hours and on "Sync now"; collection list, item table with search, status filters, sorting and paging; read-only item view for every field type; live updates and per-item presence. **Next:** 2b editing, drafts and publishing with collision handling; then webhooks, field and item rules, assets and revisions. Original scope: Mirror and sync with webhooks. Item table. Editor for every field type. Asset picker and upload. Draft, publish, unpublish, archive, delete. Field and item-level rules enforced. Revisions and restore. | A client with a restricted role edits and publishes blog posts on a real site; forbidden fields and items are provably unreachable. |
| **3. Approvals and publishing** ✅ | **Done:** change requests for "after approval" roles (edit, create, publish, unpublish, archive, delete) with field diffs and a three-way comparison when stale; approve, approve and publish, edit then approve, reject with a note, withdraw. Site publish to chosen domains (roles can be limited to the staging address), scheduled site and item publishes, cancellable, run by the PublishWorkflow, which waits out the one-a-minute limit without blocking other API calls and re-checks rights at run time. Single-page publish is Enterprise-only and waits for phase 7. Original scope: Change requests with diffs. Write modes per role. Site and page publish with domain permissions. Scheduled publish. | An approval-mode user's edit reaches Webflow only after approval. A scheduled item publishes on time. |
| **4. Review tool** ✅ (4a, 4b, 4c) | **4a (done):** review projects per site; the canvas proxy (signed, expiring tokens; only the project's hosts; private addresses refused; sandboxed even when opened directly; framing, CSP and cookies stripped; links, CSS, `fetch`, XHR and `history` kept inside the proxy; forms blocked); the injected agent (pins that re-anchor by `data-w-id`, id or path plus a text fingerprint, detached pins reported); Browse and Comment modes, device presets with the Webflow breakpoint recorded; threads with replies, statuses (open, in progress, resolved) and team-only threads and notes; share links with optional password and expiry, pause and revoke; guests comment with a name and optional email; live updates for team and guests. **4b (done):** screenshots taken in the browser when a pin is placed (with a marker), stored in R2 and served by signed URL; attachments up to 10 MB for team and guests; @mentions of the site's Review people (stored for notifications in phase 5); assignee, priority, due date and labels; review rounds (closing one keeps resolved threads with it and carries open ones over); an Inbox with list and board views (drag between statuses), filters kept in the URL, and CSV and Markdown export. **4c (done):** collection pages are matched to their CMS item ("This page shows … Open in editor"); Edit text mode turns an in-place edit into a suggestion with a word diff; the team applies it to the CMS through the normal save (field rules, item scopes, approvals and drafts all apply), or, for text that is part of the design, gets a note to copy for the designer; Webflow's own comment threads are listed, answered and resolved from Review › Webflow comments. Static text in secondary locales waits for localization (phase 7). Original scope: Proxy, agent, pins, threads, guests, share links, screenshots, device presets, realtime, inbox and board, rounds. CMS deep links and suggested edits. | A guest opens a share link on a phone, pins a comment with a screenshot, and you apply a suggested copy change to the CMS in one click. |
| **5. Pages, assets, forms** ✅ (5a–5d) | **5a (done):** Pages & SEO: page list (drafts, archived, collection templates, utility pages, SEO health), per-page editor for title, address, search title and description with length guidance and a search-result preview, social title and description with a card preview, and JSON-LD schema markup (Webflow beta API) with templates; a bulk SEO table that saves many pages at once; every save is checked against Webflow's current page so concurrent edits are caught; live updates. Page text is shown read-only (Webflow only lets apps change it in secondary locales, phase 7). **5b (done):** asset manager: a D1 copy of the site's assets and folders (refreshed when older than ten minutes, or on demand), folder list with counts, grid and list views, search, type filter and sorting, upload with drag and drop into the folder in view, rename and alt text, copy link, new folders, and delete (site managers and admins). Webflow's API can't move assets between folders. **5c inbox (done):** forms list and a submissions inbox per form from a D1 copy (refreshed when two minutes old, new submissions arrive live through the form_submission webhook, deletions in Webflow are followed), search, paging, CSV export (formula-safe), hidden-field editing, and delete for site managers and admins. **5c uploads (done):** file uploads on any Webflow plan: a script added once to the site turns file inputs marked `data-hitchflow-upload` into uploads to R2 and submits links in a hidden field; files are checked against allow-listed kinds by their contents, size limits per site and per form, allowed page origins, rate limits per visitor and per site, optional Turnstile; download links are signed; the inbox shows files with preview, open and delete; a retention setting and the cron delete old and abandoned files; an installation check. **5d (done):** notifications: a bell with live counts for mentions, assignments, changes to approve, decisions on your requests, form submissions and failed syncs; per-person choices (in the app, email right away, daily digest at a chosen hour); email through Resend when RESEND_API_KEY and EMAIL_FROM are set; the cron sends digests and prunes old notifications. Webflow comments were done in 4c. Original scope: SEO and Open Graph editor with bulk table, schema markup. Full asset manager. Forms inbox and export. Webflow comments sync. Notifications and optional email. | A client updates SEO for ten pages and exports form submissions without Designer access. |
| **6. Reach** ✅ (6a–6f) | **6a (done):** embed mode: one script tag in the site's head code, dormant for visitors; a share link's “live site” address (`?hf_review=<token>`) docks the comments panel (an app iframe that only the project's hosts may frame) and runs the review agent on the real page, for the rest of that tab. Pins, comments, text suggestions and screenshots work as in the canvas; navigation keeps the review going and opening a thread on another page goes there; the panel hides to a button with the open count; Exit ends it. Works on password-protected sites and pages behind a login, which the proxy can't reach. **6b (done):** reviews of images and PDFs: a review can be of files instead of a website (PNG, JPEG, GIF, WebP, PDF; checked by their bytes, no SVG; 30 MB each). Each file is a page of the review; PDF pages render with PDF.js (loaded only when needed), lazily as they scroll into view. Pins sit at a fraction of their page, so they hold at any zoom; each comment gets a cropped screenshot with the pin marked; threads read as the file's name (and page). Managers add and remove files as the review goes; guests and the team see the list change live. Share links work the same, without the live-site address. **6c (done):** CSV export and import for any collection. Export writes the items the list shows (its filter and search, within the person's item scope) with the fields they may see: options by name, references by slug, several values separated by semicolons, images and files by URL, Webflow's format where it has one; cells a spreadsheet would run as formulas get an apostrophe, taken off again on import. Import reads CSV, semicolon or tab separated files (up to 10,000 rows) in the browser, maps columns to fields by name, then checks every row on the server before anything changes: new, updated (only fields that differ), unchanged, skipped or a problem with the reason. Rows match items by Item ID, then by slug, so a file exported from another site updates the matching items. It honours the role exactly as the editor does (fields, item scope, item limit, rich text limits, drafts-only); roles whose changes need approval can't import. Writes go to Webflow in bulk, 100 items per request, with a revision per item; rows with problems download as a CSV to fix and import again. **6d (done):** outbound webhooks for review events, on a new Integrations page for site managers with Review. Each webhook picks its events (new threads, replies, status changes, assignments, rounds closed) and one review or all of them, and sends either signed JSON (an HMAC-SHA256 `x-hitchflow-signature` of the timestamp and body, with a signing secret shown once, encrypted at rest and rotatable) or a ready-made Slack or Discord message (escaped, and never pings anyone). Deliveries run in the DeliveryWorkflow with five retries and growing gaps; each is recorded with the receiver's answer, can be sent again, and is kept for 30 days. A webhook that fails 20 times in a row pauses itself until someone turns it back on. Addresses must be public https hosts (local receivers only while the app runs locally); Slack and Discord addresses are shown masked. Send test sends a ping and reports the answer; changes and delivery results appear live. **6e (done):** an MCP server for coding agents at `/api/mcp` (Streamable HTTP, stateless JSON answers), with personal API tokens made on Account → API tokens. A token acts as its person with their permissions, narrowed to read only or read and reply, to all their sites or chosen ones, and to an expiry; it is shown once, kept as a SHA-256, works only on the MCP endpoint (never the session cookie there), stops when revoked or when its person is disabled, and is limited to 120 requests a minute. Tools: list_sites, list_reviews, list_threads (unresolved by default; filter by page or assignee), get_thread (every comment, attachments and screenshot links, the page address, the pinned element's CSS selector and text, viewport and browser, suggested text changes; the page and position for files), reply_to_thread (optionally internal) and set_thread_status (with an optional comment first). They call the same functions as the app, so replies and status changes appear live, notify people and fire outbound webhooks. The token page shows the setup for Claude Code, Cursor and VS Code. **6f (done):** a Settings page for each site, shown to roles with the new “Change site settings” switch (on for site managers; roles saved before it existed keep their preset's value). General shows the site's Webflow details, staging address, custom domains and languages, with a link to Webflow's own settings for what the API can't change. Fonts: upload WOFF2, WOFF, TTF or OTF files (checked by their bytes, 10 MB each; family, weight and style guessed from the file name), grouped by family with a preview in the font itself; change a font's family, weight, style and font-display, replace its file (keeping its id and a variable font's axes), or delete it. Uploads go through the Worker, which computes the MD5 Webflow's storage needs. Google tags: add, rename and remove Google Analytics, Ads and Floodlight tag IDs (checked, up to Webflow's 25). Webhooks: the site's Webflow webhooks with when each last fired, marking the ones live updates use; add one for any trigger to a public https address (Webflow allows this only for tokens from a Data Client App, and the page says so) or delete one. Every change is in the audit log and appears live for others on the page. **Next:** phase 7. | A password-protected site is reviewed through the embed script. |
| **7. Long tail** ✅ (7a–7f) | **7a (done):** CMS translations (Webflow Localization). Each secondary language's version of every item is copied with the CMS sync (its own rows in the D1 copy) and kept current by webhooks, with how many of the item's prose fields read differently from the original. A Translations page (shown when the site has more than one language) gives each collection's progress per language: translated, partly, not translated, and “changed since” (the original was saved after the translation). A collection's list filters by those and searches both languages; the editor shows the original above each text field with Copy, the fields that are the same in every language below, and the translation's own status and history. Saves go through the CMS editor's checks: field rules, conflicts with “keep mine”, drafts, approvals (a request remembers its language and the approver writes in it) and publishing just that language. Roles gain Languages: all of them (presets, and roles saved before) or chosen ones, so a translator can change French without touching English. The CMS item page has a Translate menu. **7b (done):** static page and component translation. The Translations page lists the site's pages and components (for roles with Pages & SEO). A page's translation edits its title, address, search and social details and every text on it, as in the Designer: headings and paragraphs as plain text (keeping their tags), text with formatting as checked HTML (no scripts, frames, styles or event handlers), form placeholders, select options, button labels, and the text a page gives a component. A component's translation edits its default texts (properties) and the fixed text inside it. Each string shows the original with Copy and “Not translated yet”; saves send only what changed with what it started from, so a string someone else changed in the meantime shows their version with Use theirs / Keep mine. Webflow only allows these writes in secondary languages, so the original stays in Pages & SEO, which now has a Translate menu and is read-only for roles limited to other languages. New scope used: components:write (shown when reconnecting). **7c (done):** Ecommerce, for sites with Webflow Ecommerce switched on (read when the site is opened or synced, then every few hours; nothing shows for sites without a shop or a token without the ecommerce scopes). Products lists the shop's products with price ranges, variants and draft or archived state, and adds new ones (name, price, shipped or not). A product's page edits its name, address, description, shipping, tax category and status, and each variant's price, compare-at price, SKU code and stock (a number or unlimited). Saves send only what changed with what it started from, so a field someone else changed shows their version with Use theirs / Keep mine; “Save” waits for the next site publish and “Save and publish” puts it in the shop now. Stock is changed by the difference from what the person saw, so orders placed while they edit still count. Orders lists orders by status with search and paging; an order's page shows items, totals, the customer, addresses, payment and timeline, keeps tracking details and an internal note (with the same collision handling), marks it fulfilled (optionally emailing the customer) or unfulfilled, and refunds it after the order number is typed. New orders, order changes and stock changes arrive by webhook: open pages refresh, and people who can see orders get a “New orders” notification. Roles gain Shop rights: products hidden, view or edit; changing stock; orders hidden, view or edit; refunds. Managers get everything, editors products and stock, viewers can see products, authors and reviewers nothing; roles saved before get their preset's rights. Every change is in the audit log. New scopes used: ecommerce:read, ecommerce:write (shown when reconnecting). **7d (done):** read-only analytics dashboards for the Webflow products a site has (read when the site is opened or synced, then every six hours; nothing shows for sites without them). Analytics (Webflow Analyze): sessions, daily visitors and page views against the period before, time on page, a daily chart with the period before under it, top pages with a sparkline each (choosing one shows where its visitors came from and went next), sources by channel, referrer, country, device and campaign, events, goals with their conversions and value, and how far visitors scroll; filtered by 7, 28 or 90 days and by device, counted in the viewer's time zone. AI search (AEO): visibility (the share of answers that mention the organization's name, with a note when it isn't set in Webflow) over time and per topic, AI bot requests and the pages bots read most, the most cited domains and the site's most cited pages, answers that cited a competitor instead, the questions Webflow asks with each engine's answers in full, and Webflow's recommendations (beta) with what each suggests; filtered by range and answer engine. Optimize: the site's tests and personalizations, and for each its variations against the base (sessions, conversions, rate, lift, confidence, the winner, or the AI's weighting), conversion rate over time per variation, and results by device, country or new and returning visitors, per setup and goal. Webflow answers one analytics request per token at a time, so the sections load one after another, a busy answer is retried briefly without pausing the CMS, and every report is kept in D1 for 15 minutes (the cron drops them after a day). Charts have a crosshair readout by pointer or arrow keys, a legend for two or more lines and a table view. Roles gain an Analytics module: managers, editors and viewers have it, authors and reviewers don't; roles saved before get their preset's choice. New scope used: recommendations:read (optional; shown when reconnecting). **7e-1 (done):** search and crawling settings for sites on Webflow Enterprise, in a new SEO settings page (shown only for Enterprise sites; detected with one request for other sites when the site is opened or synced, then every six hours, along with which betas the site has and its hosting plan). Redirects: list, search, test an address (following patterns like /blog/(.*) → /news/%1 and warning about chains), add with checks (a path, not itself, not already redirected, no loop back), change with “someone changed this redirect” and Use theirs / Keep mine, remove one or several, add a list pasted from a spreadsheet (up to 200, with a preview of lines that won't work) and export as CSV. robots.txt as text (or as crawler rules, where Webflow keeps it that way, saying which lines it can't keep) and llms.txt (with a draft made from the site's live pages), each saved against the version the person started from: a version saved meanwhile shows theirs with Use theirs / Keep mine, and one that arrives while editing offers to load it. Sitemap: which static pages and CMS items are listed in sitemap.xml, per language, one at a time or all that match a search. Well-known files (Apple app links, Android asset links, security.txt and others) with their content checked before saving; Webflow can't list them, so the app keeps its own copy with who saved each and when, and can remove a file set elsewhere by name. Settings can rename the site and show its hosting plan. Every change is audited and shown live to others with the page open. Roles gain SEO settings rights: redirects and indexing files (robots.txt, llms.txt, sitemap, well-known), each hidden, view or edit; managers edit both, editors edit redirects and view the rest, viewers view both, authors and reviewers see neither; roles saved before get their preset's rights. New scopes used: site_config:read and site_config:write (shown when reconnecting). Deliberately left out: deleting a site, creating sites and buying plans or add-ons, which belong in Webflow. Original scope: Localization, Ecommerce, analytics dashboards, Enterprise modules, optional OAuth app. **7e-2 (done):** the Webflow team of Enterprise sites, on a new Webflow team page. Activity: the site's activity log in Webflow (Designer changes, pages, styles and components, the CMS, custom code, languages, branches, libraries, backups and publishing) with who made each change, or whether Webflow AI, an app, an AI agent or Webflow itself did, grouped by day and filtered by kind, person or name, 100 at a time. Members: who has access to the site in Webflow with their site role and workspace role; people with the right can give a workspace member access (chosen from the workspace's members when the token can list them) with a site role or one of the workspace's custom roles, change someone's role and remove their access. A change someone made meanwhile shows their version with Use theirs / Keep mine, giving access to someone who already has it opens their role instead, and the workspace owner's access is locked. Changes are audited and shown live to others with the page open. Owners and admins also get the workspace audit log (sign-ins, invitations, workspace members, site access, custom roles and settings, by kind and period) when the site's token can read it, which takes a workspace token. Detection learns which of these the token can read and which scopes are missing, and the page says how to reconnect. Roles gain Webflow team rights: see the activity (managers and editors) and Webflow members hidden, view or edit (managers edit); roles saved before get their preset's rights. New scopes used: site_activity:read, site_access:read, site_access:write, workspace_members:read (shown when connecting). Deliberately left out: inviting people to the workspace, changing workspace roles and removing people from the workspace, which change paid seats and belong in Webflow. **7e-3 (done):** page branches (Webflow beta, for Enterprise workspaces with page branching), on a new Branches page. Each branch shows its page and address, whether it's ready to merge, behind main or has conflicts (Webflow works this out per branch, so each card asks for its own), when it last changed, its preview on the staging domain and whether it's in review in Webflow, with a link that opens the branch's page in the Designer. People with the right make a branch of a page (pages that already have one, and collection templates, can't be chosen), update a branch with main, publish its preview to staging, start a review of the preview in the review tool, and delete it; merging into main is a right of its own. Webflow does each of these as a task: the person who started it sees it running and a message when it finishes or fails, the card says Updating or Merging meanwhile (and is read again until Webflow is done when someone else started it), and everyone with the page open sees the result live, reading again only the branch that changed. Updating or merging asks which side to keep (main or the branch) for every style and component both changed; if more conflicts appear while the person is choosing (someone working in the Designer), Webflow refuses, the new ones are marked and the choices already made are kept. Webflow refuses a second update or merge while one runs, and a branch merged or deleted elsewhere says so. Roles gain Branches rights: hidden, view (see branches and their previews) or edit (make, update, preview and delete them), and merging into main; managers have all of it, editors and viewers can see them, authors and reviewers can't; roles saved before get their preset's rights. Pages & SEO no longer lists Webflow's branch copies of pages. Every change is audited. New scopes used: branches:read, :create, :update, :merge, :publish and :delete (shown when connecting; the page says which to reconnect with). **7f (done):** custom code, through an optional Webflow app (Webflow only lets an app's token change a site's scripts, never a site token). On the Sites page an admin registers an app in Webflow with the redirect URI and the four scopes shown (sites:read, custom_code:read, custom_code:write, authorized_user:read), pastes its client ID and secret (the secret encrypted at rest; an EU app is kept separately for EU sites), then approves it for sites or a whole workspace on Webflow's screen. The app's token is encrypted like site tokens; the page lists each authorization with who approved it in Webflow and the connected sites it reaches (sites connected later are linked to it), says which scopes are missing, and disconnects one, revoking it in Webflow. Approving again replaces the older authorization, and changing the app's client ID disconnects the old one's. Each site with the app gets a Custom code page: scripts on every page, scripts on single pages, and the scripts registered with the site. Scripts are registered as code (up to Webflow's 2,000 characters, without the `<script>` tag; the app keeps a copy to show) or as a file at an https address, pinned with a SHA-384 integrity hash the app works out (Check the file says when it changed and browsers would refuse it). Versions can't change once registered, so a new version is suggested, and can replace the old one wherever it's used. Adding a script picks where (every page or a page), head or end of body, a version and up to 10 attributes. Each change is applied to the list as it is now in Webflow, so others' changes are kept, and one that touches a script someone changed meanwhile shows theirs with Use theirs / Keep mine; others with the page open see changes live, and the page says changes go live on the next publish. The form uploads page can add its script to every page through the app. Roles gain Custom code: hidden, view or edit; managers edit, the others don't see it (roles saved before get their preset's choice), since scripts run for every visitor. Every change is audited. **Next:** Release. | Every endpoint group in section 12 is covered or deliberately excluded. |
| **Release** ✅ (R1–R4) | **R1 (done):** combining roles safely, checked by fuzz tests. A person's roles on a site (direct and through groups) used to merge setting by setting, so two roles could add up to more than either allowed: a Viewer who was also an Author could edit everyone's items, a view-only role's leftover switches counted, a translator who was also a Viewer could write every language, and a role without the CMS still gave CMS rules. Now each role's rule for a collection is kept, and a change is allowed only when one role allows all of it: the action, the item, every field, the rich text added, the language, and whether it goes live, as a draft or for approval (that role's way applies). Item pages show and allow each item's fields as the roles that reach that item do, so a Viewer + Author sees everyone's posts and edits only their own, as drafts. Approving, scheduling, CSV import and the review tool's “Apply to CMS” follow the same rule; approving checks the approver's own item scope, fields, rich text and language. Languages are kept per kind of content (pages, each collection, products), so a role only adds the languages of what it can change. Other rights combine as before, except that a right needing sight of something (merging branches, stock, refunds) comes only from a role that sees it. Pages: roles gain “Change pages” (titles, addresses, SEO and page translations), on for managers and editors and off for viewers, who now read Pages & SEO without changing it; custom roles saved before take their preset's setting. Fuzz tests combine thousands of random roles (as saved, through the same reading of stored roles) and check every decision against the roles one by one: never more than one role allows, never less, the same in any order, unchanged for a single role, item scopes the same in SQL and in memory, and damaged stored roles always readable. **R2 (done):** the security review's verified findings, fixed. Authorization: page, asset and branch ids are checked against the site being worked on; nobody gives, invites with or edits a role beyond their own; approval requests follow item and field scope; publishing stays with the publish right. Sign-in: every attempt counts before the password is checked, with limits per account and address that stop guessing without locking the real person out; invites are re-checked against their sender when accepted and claimed in one statement; first-run setup makes only one owner; the session cookie is accepted only under its `__Host-` name on https; HSTS and a minimal CSP on every page. Public routes: the review proxy passes only content headers; private-address detection covers every IPv4 form and trailing dots; review paths stay on the site; form uploads and Webflow deliveries read capped bodies, and unsigned deliveries are only hints. Injection: rich text rules compare against the stored item, not a “before” sent by the browser; embeds are anything that runs code, however it's written; translated HTML is decoded before it's checked; JSON-LD can't close its script tag; rich text is sanitised again where the app shows it (frames only from known video hosts, sandboxed); only web addresses become links; Markdown export escapes what people typed; outbound fetches check every redirect. **R3 (done):** updates. The app knows its version, and Settings → About tells owners and admins when a newer release is out (GitHub's latest release, cached for six hours; `UPDATE_CHECK=off` turns it off). Each deployment's repository has an Update Hitchflow workflow (weekly, or on demand) that merges a release and opens a pull request; merging it deploys, and the deploy script migrates the database. `wrangler.jsonc` takes the release's file with the deployment's own values put back (Worker name, routes, database, buckets, workflows, vars), keeping comments; new bindings are called out. A Deploy-button copy has no shared history, so its first update replaces the files and says so; later updates are ordinary merges that keep local changes, and conflicts stop the update with the files listed. Workflow files follow the release when a token that may change them is set. Guide in `docs/upgrading.md`; `SECURITY.md` describes how the app protects data and how to report a vulnerability. **R4 (done):** documentation and 1.0.0. The README describes what's built and how to deploy; guides in `docs/` for deploying (custom domains, manual deploys, troubleshooting), getting started, people and permissions, configuration and updating; `CHANGELOG.md`; `keep_vars` so dashboard variables survive deploys; a fresh install checked from an empty database; version 1.0.0 tagged and released. **Still to do outside the code:** make the repository public, which the Deploy button, the update notice and the update workflow need. Original scope: Documentation, security review, permission-engine fuzz tests, upgrade workflow, public repository. | A stranger deploys from the README and connects a site without help. |

Phases 2 and 4 are largely independent after phase 1 and can run in either order.

### 10.1 Phase 0 results

Built:

- SvelteKit 3 on one Worker with D1, R2, three Durable Objects, a Workflow and a cron trigger; `pnpm dev` runs the same bindings locally; `wrangler deploy --dry-run` passes.
- Setup gated by `APP_SECRET`, password sign-in and sessions, connecting Webflow sites by token (encrypted at rest, scopes shown), a site switcher, and per-site membership in the schema.
- White-label branding (section 6.0) with live preview, preset codes and logo uploads.
- Webflow client with the `WebflowGate` rate limiter, a spec-driven mock of all 156 v2 endpoints, and 24 unit tests.

Changed in the plan as a result:

- Workers Paid is assumed; free-plan workarounds (client-only rendering, tiny Workflow steps) are dropped.
- Durable Objects and Workflows ship through a post-build wrapper rather than a second Worker; dev uses a sibling runtime Worker.
- The review proxy runs in `src/worker/` because `HTMLRewriter` is workerd-only; allowlists treat a site's `www` and apex hosts as one site.
- Generated OpenAPI types (2 MB per spec) are replaced by lean hand-written types with contract tests.

- The review proxy was prototyped against seven production Webflow sites (all render through a sandboxed iframe); results and the fixes it needs are in `spikes/README.md`.

Still open (need a real account or token): a real Deploy-button run, site-token webhook secrets, and the rich text round trip. Details in `spikes/README.md`.

---

## 11. Risks and spikes

These are settled in phase 0, before feature work depends on them.

| Risk | Spike | Fallback |
| --- | --- | --- |
| ~~Password hashing exceeds the CPU limit~~ | **Done.** Production Workers cap PBKDF2 at 100,000 iterations (found on the first real deploy; local workerd has no cap); 100k costs about 17 ms CPU | n/a |
| ~~The sandboxed proxy breaks real Webflow sites~~ | **Done.** 7 of 7 production Webflow sites render faithfully in an opaque-origin sandbox with storage shims; same-site navigation stays proxied. Needed: www/apex as one site, start the agent on DOMContentLoaded, a `history` shim for embedded single-page apps | Embed mode stays a phase 6 fallback |
| ~~SvelteKit adapter and Durable Object or Workflow exports~~ | **Done.** Wrapper entry works under `wrangler dev` on the production build (DO RPC, Workflow instances completing, alarm-started Workflow, cron); dev mode works via the sibling runtime Worker | n/a |
| Deploy button does not provision everything in `wrangler.jsonc` | **Open:** needs a public repo and a Cloudflare account. Config follows Cloudflare's own templates (placeholder IDs, migrations in the deploy script) | First-run wizard creates missing resources through documented manual steps |
| Site-token webhooks: creation and `secretKey` behaviour differs from the docs | Register each trigger type with a real site token | Polling reconciliation only, at a slower refresh rate |
| Client-side screenshots are slow or inaccurate on heavy pages | Capture on the same five sites | Viewport-only capture; Browser Rendering when available |
| Rich text round trip changes Webflow's HTML | Read, edit trivially and write back real rich text fields; diff the result | Preserve unknown nodes verbatim as locked blocks |
| Mirror drifts from Webflow | Kill webhooks mid-test and measure reconciliation | Per-collection "verify before write" |
| Rate limits under several concurrent editors | Load test against the mock with realistic limits | Longer mirror reliance; queue feedback in the UI |

---

## 12. Endpoint coverage

v2 has 156 operations. The beta spec adds 44 more.

| Group | Ops | Module | Phase |
| --- | --- | --- | --- |
| Token (introspect, authorized_by) | 2 | Site connection; `authorized_by` needs OAuth | 1 |
| Sites (list, get, custom domains, publish) | 4 | Site connection, publishing | 1, 3 |
| Sites (update, delete) | 2 | Enterprise | 7 |
| Collections and fields | 8 | CMS schema management | 2 |
| Collection items, staged and live | 11 | CMS editor | 2 |
| Assets and asset folders | 8 | Assets | 2, 5 |
| Pages (list, get, update metadata, get and update content) | 5 | Pages and SEO; content writes are secondary-locale only | 5, 7 |
| Components (list, content, properties) | 5 | Rich text component lookup; localization | 2, 7 |
| Forms and submissions | 8 | Forms | 5 |
| Comments | 5 | Review inbox sync | 5 |
| Webhooks | 4 | Sync; webhook manager | 2, 6 |
| Custom fonts | 8 | Site settings | 6 |
| Google tags | 4 | Site settings | 6 |
| Products, SKUs | 6 | Ecommerce | 7 |
| Orders | 6 | Ecommerce | 7 |
| Inventory | 2 | Ecommerce | 7 |
| Ecommerce settings | 1 | Ecommerce | 7 |
| Analyze reports and goals | 9 | Analytics | 7 |
| AEO reports, prompts, executions | 13 | Analytics | 7 |
| Optimize | 8 | Analytics | 7 |
| Site and page custom code, registered scripts | 10 | Custom code; OAuth tokens only | 7 |
| Redirects, robots.txt, well-known | 10 | Enterprise | 7 |
| Site activity and workspace audit logs | 2 | Enterprise; audit logs need a workspace token | 7 |
| Site members, workspace members | 12 | Enterprise | 7 |
| Workspaces, create site, site plan | 3 | Enterprise | 7 |
| **Beta:** bulk page metadata, schema markup | 5 | Pages and SEO | 5 |
| **Beta:** comment user search | 1 | @mentions in Webflow comment replies | 5 |
| **Beta:** AEO recommendations | 5 | Analytics | 7 |
| **Beta:** form submission by ID (get, modify, delete) | 3 | Forms; the v2 site-scoped paths are used instead | n/a |
| **Beta:** sitemap settings, llms.txt, robots content, branches, site plans and add-ons | 28 | Enterprise | 7 |
| **Beta:** ID token resolve, app subscriptions | 2 | Not applicable: Designer Extension and Marketplace app features | n/a |

Webhook events consumed: `collection_item_created`, `collection_item_changed`, `collection_item_deleted`, `collection_item_published`, `collection_item_unpublished`, `page_created`, `page_metadata_updated`, `page_deleted`, `site_publish`, `form_submission`, `comment_created`, and for sites with a shop `ecomm_new_order`, `ecomm_order_changed`, `ecomm_inventory_changed`.

---

## 13. Feature ideas beyond the brief

Already folded into the plan: approval queue, revision history with restore, scheduled publishing, view-as-user, suggested edits with one-click apply, internal-only comments, review rounds tied to publishes.

Worth considering later:

- **Content checks before publish:** missing alt text, empty SEO fields, broken internal links, oversized images.
- **Client dashboard:** what is waiting on the client, what is waiting on you, recent changes.
- **Field-level help and templates:** per-field guidance and starter content written by you for each client.
- **Per-client branding** of the portal: logo and accent colour.
- **AI assistance,** bring your own key: draft SEO descriptions, alt text and translations as change requests rather than direct writes.
- **Backups:** scheduled export of the mirror to R2.
