# Webflow Editor: build plan

A self-hosted client portal for Webflow. You deploy it to your own Cloudflare account, paste a Webflow site token, and get:

1. A CMS and site-content editor with permissions far more granular than Webflow's own roles.
2. A Pastel-style review tool: clients pin comments on the real site from a share link.
3. An approval queue, revision history and audit log sitting between clients and Webflow.

One deployment serves one agency or freelancer: many Webflow sites, many clients, one Cloudflare account. It is not multi-tenant SaaS.

Status: plan only. Nothing is built yet.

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

| Resource | Use | Free plan note |
| --- | --- | --- |
| Worker + static assets | SvelteKit app, API, proxy, webhook receiver | 100,000 requests/day, 10 ms CPU and 50 subrequests per request |
| D1 `DB` | Users, permissions, CMS mirror, comments, change requests, revisions, audit log | 500 MB per database |
| R2 `FILES` | Screenshots, comment attachments, image/PDF canvases, exports, large revision blobs | 10 GB free, but R2 must be enabled on the account, which needs a card on file |
| Durable Objects (SQLite) | `WebflowGate` rate limiter per token; `ReviewRoom` realtime per review project; `SiteSync` webhook debounce | 100,000 requests/day |
| Workflows | Initial and repair sync, bulk import/export, scheduled publish, queued site publish | 10 ms CPU per step, 1,024 steps per instance |
| Cron trigger | Reconciliation sweep, webhook health check, cleanup | 5 per account; we use 1 |
| Email (optional) | Cloudflare Email Service binding or a Resend API key | Free plan sends only to verified addresses, so it stays optional |
| Browser Rendering (optional) | Server-side screenshots when client-side capture fails | 10 minutes/day |

No KV and no Queues: sessions live in D1, proxy assets use the Cache API, and webhook bursts are coalesced in a Durable Object instead of a queue (a bulk import would exhaust the free Queues allowance).

### Stack

- SvelteKit 3 with Svelte 5 and TypeScript, `@sveltejs/adapter-cloudflare`.
- Tailwind 4 with shadcn-svelte components.
- Drizzle ORM on D1, with migrations applied in the `deploy` script.
- Valibot for input validation on every server entry point.
- Tiptap (ProseMirror) for rich text.
- Webflow types generated from the OpenAPI spec with `openapi-typescript`, over a thin fetch client we own. The official `webflow-api` SDK is not used: we need direct access to rate-limit headers, the EU base URL and a small bundle.
- Vitest with the Workers pool for unit and integration tests, Playwright for end-to-end, and a mock Webflow server built from the spec's examples.

### Two known framework wrinkles

1. The SvelteKit adapter does not yet export Durable Object or Workflow classes. The Worker entry is a small wrapper that re-exports the SvelteKit handler plus those classes and the `scheduled` handler. Local dev runs the built Worker under `wrangler dev` for anything touching them.
2. 10 ms of CPU on the free plan is tight for server rendering. App screens render on the client and load JSON from the server; only the login page, share-link landing page and proxy responses are produced server-side. HTML rewriting and sanitising use `HTMLRewriter`, which is native and streamed.

### Repository layout

```
src/
  worker.ts                 wrapper entry: SvelteKit + DO + Workflow exports
  lib/server/
    webflow/                generated types, client, gate, capability detection
    policy/                 permission engine and presets
    services/               cms, assets, pages, forms, publish, review, approvals
    sync/                   mirror, webhooks, reconciliation
    proxy/                  rewriter, runtime shim, token signing
    auth/                   sessions, passwords, passkeys, invites
    db/                     Drizzle schema and queries
  lib/components/           UI kit, field editors, rich text, review overlay
  routes/
    (app)/                  authenticated app
    (public)/r/[link]/      share-link review canvas
    _r/[...path]/           review proxy
    hooks/webflow/          webhook receiver
    setup/                  first-run wizard
  durable/                  WebflowGate, ReviewRoom, SiteSync
  workflows/                SiteSync, BulkOperation, ScheduledPublish, PublishSite
overlay/                    injected review agent and embed script (separate build)
migrations/
tests/
```

---

## 4. Webflow integration layer

**Connecting a site.** Paste a site token. The server calls `GET /token/introspect` for scopes, rate limit and authorised site IDs, then `GET /sites` for site details, domains and locales. The setup screen shows a scope checklist: which modules each missing scope would unlock. A region switch selects `api.eu.webflow.com` for EU-hosted workspaces. Add more sites by pasting more tokens.

**Token storage.** AES-256-GCM, key derived with HKDF from the `APP_SECRET` Worker secret. Decrypted only inside the Webflow client. Never returned to the browser, never logged.

**`WebflowGate` Durable Object, one per token.** A token bucket seeded from `X-RateLimit-Limit` and `X-RateLimit-Remaining`. Interactive requests take priority over sync. It honours `Retry-After` on 429 and keeps a separate one-per-minute gate for site publish.

**CMS mirror in D1.** Collections, fields, items (per locale, staged and live state), pages, assets and forms are mirrored. Reads come from the mirror; writes go to Webflow first and the response updates the mirror. This is what makes fast search, reference pickers, item-level permission filters and one-click restore possible under a 60 requests/min limit.

**Keeping the mirror fresh.**
- First connection starts a `SiteSync` Workflow that pages through everything, 100 records at a time, staying under 50 subrequests per step.
- The app registers webhooks for `collection_item_created`, `_changed`, `_deleted`, `_published`, `_unpublished`, `page_created`, `page_metadata_updated`, `page_deleted`, `site_publish`, `form_submission` and `comment_created`.
- The receiver verifies the HMAC-SHA256 signature against the stored `secretKey` and rejects timestamps older than five minutes. It writes the event to an inbox table and returns 200 at once. A `SiteSync` Durable Object alarm debounces bursts into one targeted refresh.
- A cron sweep reconciles drift every few hours and re-registers webhooks that Webflow deactivated after delivery failures.
- Every list screen has a manual refresh.

**Capability detection.** Scopes come from introspection. Enterprise and product-gated endpoints are probed once and remembered. The UI shows only what the token can do.

**Optional token types, later.** OAuth app credentials (unlocks custom code and `authorized_by`) and a workspace token (unlocks workspace audit logs).

---

## 5. Permissions

The Webflow token can do everything its scopes allow, so every restriction is enforced in the Worker. Routes never call the Webflow client directly: they call services, and every service method calls `authorize(actor, action, resource)` first. The default is deny.

### Model

- **Users** belong to **groups** (for example "Acme Co"). Users or groups get **roles** per site.
- A **role** is a named set of **grants**. A grant is `effect` (allow or deny), `action`, `resource selector` and optional `conditions`. Deny wins over allow.
- **Resource tree:** deployment → site → module → collection → item or field; pages → page; assets → folder; forms → form; review → project.

### What can be controlled

| Level | Controls |
| --- | --- |
| Site | Which sites a user sees at all. |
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
| Admin | Manage users, roles, sites, tokens, audit log. |

### Making it usable

- Presets: Owner, Admin, Editor, Author (own items only), Reviewer (comments only), Viewer. Custom roles start as a copy of a preset.
- A matrix editor: collections down the side, actions across the top, a drawer per collection for field rules and item filters.
- **View as user**: an admin previews the app exactly as a given user sees it.
- An "explain" panel on any denied action shows which grant decided it.

### Enforcement details

- Reads: hidden fields are removed from mirror results before they leave the server. Item filters are compiled to SQL on the mirror.
- Writes: the server loads the current item, merges only the fields the actor may edit, validates, and rejects anything else. A client cannot smuggle a field into a request.
- The engine is covered by table-driven tests, including a test that fails if any service method is missing its `authorize` call.

---

## 6. Modules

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
| Other | `notifications`, `settings` |

Field data is stored as JSON with generated columns and indexes for name, slug, status and timestamps. A 10,000-item site at roughly 5 KB per item is about 50 MB, well inside the 500 MB free limit. Large revision blobs spill to R2.

---

## 8. Auth and security

- **First run.** `/setup` asks for the `APP_SECRET` value entered at deploy time, so a stranger cannot claim a fresh deployment. It then creates the owner account.
- **Invites.** Single-use, expiring links that the admin copies and sends. The recipient sets a password or registers a passkey.
- **Passwords.** PBKDF2-SHA256 through WebCrypto, with a per-user salt and a pepper derived from `APP_SECRET`.
- **Passkeys.** WebAuthn. Verification is one signature check, so it is cheap on the free plan.
- **Sessions.** Random tokens stored hashed in D1, in a `__Host-` cookie that is HttpOnly, Secure and SameSite=Lax, with idle and absolute expiry. State-changing requests require a matching Origin.
- **Login throttling** per account and per address.
- **Guests** on share links are confined to their review project and have no route to CMS data.
- **Content safety.** Rich text is sanitised against an allowlist on the server before it reaches Webflow. Comment content is escaped. The app sets a strict Content Security Policy.
- **Secrets.** One required secret, `APP_SECRET`. Keys for token encryption, cookie signing and proxy tokens are derived from it with distinct HKDF labels.

---

## 9. Deployment

- The README carries a Deploy to Cloudflare button. Cloudflare clones the repo into the deployer's GitHub or GitLab account, provisions D1, R2 and the Durable Objects from `wrangler.jsonc`, and prompts for `APP_SECRET` (declared in `.dev.vars.example`, described in `package.json` under `cloudflare.bindings`).
- The `deploy` script applies D1 migrations by binding name, then runs `wrangler deploy`, so upgrades migrate automatically.
- After deploy: open the Worker URL, enter `APP_SECRET`, create the owner, paste a Webflow token. The setup wizard lists the exact scopes to tick when generating the token.
- **Updates.** The deployer's copy is a clone, not a fork. The repo ships a GitHub Action that pulls upstream releases into the clone on request, which triggers a Workers Build.
- **Two prerequisites for the button to work:**
  - This repository is currently private. Deploy buttons need a public repository.
  - The deploying account needs R2 enabled, which requires a payment method even though usage stays free.
- A docs page lists free-plan capacity and what the $5 Workers Paid plan changes (CPU time, subrequests, request volume).

---

## 10. Phases

Each phase ends with something usable and a deploy from a clean account.

| Phase | Scope | Exit criteria |
| --- | --- | --- |
| **0. Foundations and spikes** | Scaffold SvelteKit on Workers with D1, R2, Durable Objects and Workflows. Deploy button round trip on a free account. Mock Webflow server. The spikes in section 11. | A blank authenticated app deploys from the button on a free account. Spike results are written up and the plan is adjusted. |
| **1. Platform core** | Setup wizard, auth, invites, users and groups. Connect a site. Webflow client and `WebflowGate`. Permission engine, presets, role editor, view-as-user. Audit log. | An owner invites a client who logs in and sees only the sites and modules granted. |
| **2. CMS editor** | Mirror and sync with webhooks. Item table. Editor for every field type. Asset picker and upload. Draft, publish, unpublish, archive, delete. Field and item-level rules enforced. Revisions and restore. | A client with a restricted role edits and publishes blog posts on a real site; forbidden fields and items are provably unreachable. |
| **3. Approvals and publishing** | Change requests with diffs. Write modes per role. Site and page publish with domain permissions. Scheduled publish. | An approval-mode user's edit reaches Webflow only after approval. A scheduled item publishes on time. |
| **4. Review tool** | Proxy, agent, pins, threads, guests, share links, screenshots, device presets, realtime, inbox and board, rounds. CMS deep links and suggested edits. | A guest opens a share link on a phone, pins a comment with a screenshot, and you apply a suggested copy change to the CMS in one click. |
| **5. Pages, assets, forms** | SEO and Open Graph editor with bulk table, schema markup. Full asset manager. Forms inbox and export. Webflow comments sync. Notifications and optional email. | A client updates SEO for ten pages and exports form submissions without Designer access. |
| **6. Reach** | Embed mode. Image and PDF canvases. CSV import and export. Outbound webhooks and MCP server. Site settings screens. | A password-protected site is reviewed through the embed script. |
| **7. Long tail** | Localization, Ecommerce, analytics dashboards, Enterprise modules, optional OAuth app. | Every endpoint group in section 12 is covered or deliberately excluded. |
| **Release** | Documentation, security review, permission-engine fuzz tests, upgrade workflow, public repository. | A stranger deploys from the README and connects a site without help. |

Phases 2 and 4 are largely independent after phase 1 and can run in either order.

---

## 11. Risks and spikes

These are settled in phase 0, before feature work depends on them.

| Risk | Spike | Fallback |
| --- | --- | --- |
| Password hashing exceeds 10 ms CPU on the free plan | Benchmark PBKDF2 at several iteration counts on a deployed free Worker | Run hashing inside a Durable Object; or make passkeys the default and passwords opt-in |
| The sandboxed proxy breaks real Webflow sites (interactions, sliders, Lottie, third-party scripts) | Proxy five varied production Webflow sites and score rendering fidelity | Embed mode moves earlier; per-project script blocklist |
| SvelteKit adapter and Durable Object or Workflow exports | Build the wrapper entry and run all three under `wrangler dev` and in production | Move Durable Objects and Workflows to a second Worker reached by service binding (costs a second deploy step) |
| Deploy button does not provision everything in `wrangler.jsonc` | Full button run on a new free account | First-run wizard creates missing resources through documented manual steps |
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

Webhook events consumed: `collection_item_created`, `collection_item_changed`, `collection_item_deleted`, `collection_item_published`, `collection_item_unpublished`, `page_created`, `page_metadata_updated`, `page_deleted`, `site_publish`, `form_submission`, `comment_created`. Ecommerce events are added with that module.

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
