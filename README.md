# Hitchflow

A white-label client portal for Webflow that you host on your own Cloudflare account.
Keep building in Webflow; give clients a branded place to edit exactly the content you allow,
send edits for approval, and leave comments on the live site.

> **Status: early development (phase 0 of the [build plan](PLAN.md)).** Sign-in, connecting
> Webflow sites, the site switcher and white-label branding work. CMS editing, approvals and
> the review tool are next.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/zekehowey/webflow-editor)

## What you get

- **Many Webflow sites in one portal**, with a site switcher and people managed per site.
- **Granular permissions** (in progress): per collection, field, item, locale and action.
- **Approvals and history** (planned): client edits can wait for your approval; every change can be restored.
- **Website review** (planned): clients pin comments on the real site from a share link, no install.
- **Your brand**: product name, logos, and every design dial from
  [shadcn-svelte's theme builder](https://www.shadcn-svelte.com/create), changed live from the admin.

## Deploy

Requirements: a Cloudflare account on the **Workers Paid** plan with **R2** enabled.

1. Click **Deploy to Cloudflare** above. Cloudflare copies this repository into your GitHub or
   GitLab account, creates the D1 database, R2 bucket, Durable Objects and Workflow, and builds it.
2. When asked for **`APP_SECRET`**, paste a long random string (`openssl rand -hex 32`). Keep it:
   it encrypts your Webflow tokens. Never change it.
3. Open your Worker's URL straight away and create the owner account. The first account created becomes the owner, so do this before sharing the URL.
4. Go to **Sites**, paste a Webflow site API token (Site settings → Apps & integrations → API
   access), and connect the sites it covers. The page lists which scopes unlock which features.
5. Go to **Branding** to make the portal yours.

Deploying manually instead:

```bash
pnpm install
```

```bash
npx wrangler d1 create hitchflow
```

Put the returned `database_id` in `wrangler.jsonc`, then:

```bash
npx wrangler secret put APP_SECRET
```

```bash
pnpm build && pnpm run deploy
```

`pnpm run deploy` applies D1 migrations, then deploys the Worker.

## Develop

```bash
pnpm install
```

```bash
pnpm dev
```

`pnpm dev` creates `.dev.vars` with a random `APP_SECRET` on first run (printed in the
terminal), applies migrations to a local D1, and starts two processes:
Vite for the app, and a small Wrangler Worker that hosts the Durable Objects and Workflow
(see `scripts/dev.mjs` for why).

To work without a real Webflow token, run the mock API and point the app at it:

```bash
pnpm mock:webflow
```

Add `WEBFLOW_API_BASE=http://localhost:8791/v2` to `.dev.vars`, restart `pnpm dev`, and connect
a site with the token `mock-token-full-access-0000000000`. The mock has two sites: Acme Marketing
Site (Authors, Categories and 120 Blog Posts using every common field type) and Globex Blog (Team
Members, Case Studies). Its CMS keeps changes in memory until you restart it.

| Command            | What it does                                                                          |
| ------------------ | ------------------------------------------------------------------------------------- |
| `pnpm test`        | Unit tests (rate limiter, Webflow client and CMS sync against the mock, API contract) |
| `pnpm check`       | Type-check                                                                            |
| `pnpm lint`        | Prettier and ESLint                                                                   |
| `pnpm build`       | Production build (icons, types, Vite, then the Worker entry wrapper)                  |
| `pnpm db:generate` | New migration from `src/lib/server/db/schema.ts`                                      |
| `pnpm sync:shadcn` | Re-vendor shadcn-svelte components and styles from the pinned commit                  |

## How it fits together

- **SvelteKit 3** on **Cloudflare Workers**, with **D1** (data), **R2** (files), **Durable Objects**
  (Webflow rate limiting, realtime review rooms, webhook debouncing), **Workflows** (sync and
  bulk jobs) and a **cron trigger**, all in one Worker (`scripts/postbuild.mjs`).
- **shadcn-svelte** components are vendored in their style-neutral form so the style is a
  runtime setting; see `src/lib/components/ui/UPSTREAM.md`.
- The **Webflow Data API** is called through `src/lib/server/webflow/client.ts`, paced per token
  by the `WebflowGate` Durable Object. Tokens are stored encrypted with a key derived from `APP_SECRET`.
- **CMS reads come from a copy in D1**, so screens are fast and never spend Webflow's rate limit.
  The `SiteSyncWorkflow` fills it when a site is connected, every three hours, and on "Sync now".
- **Realtime:** a `RealtimeHub` Durable Object per site tells open tabs which data changed (they
  re-fetch it with SvelteKit remote functions) and who else is on each page.

See [PLAN.md](PLAN.md) for the full design and roadmap, and [spikes/README.md](spikes/README.md)
for what the phase 0 experiments found.

## A note on Webflow's terms

Hitchflow is free, self-hosted software: each deployment uses its owner's own Webflow tokens,
which stay encrypted in the owner's Cloudflare account and are never shown to clients. Read
Webflow's [Developer Terms](https://developers.webflow.com/data/docs/developer-terms-of-service)
yourself before deploying.

Licensed components: shadcn-svelte (MIT), see `src/lib/components/ui/LICENSE-shadcn-svelte.md`.
