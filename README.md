# Hitchflow

A white-label client portal for Webflow that you host on your own Cloudflare account.
Keep building in Webflow. Give clients a branded place where they:

- edit exactly the content you allow;
- send changes for approval;
- comment on the live site.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/zekehowey/webflow-editor)

## What you get

- **Many Webflow sites in one portal.** A site switcher, people per site, and groups for teams that work on several sites.
- **Granular permissions.** Roles per site, from presets (site manager, editor, author, reviewer, viewer) or your own. You can control:
  - which collections a role can see, and which fields;
  - which items, such as only a person's own posts;
  - which rich text features;
  - which languages;
  - whether changes go live, wait as drafts, or need approval.
  - "View as" shows the portal exactly as someone else sees it.
- **A CMS editor that won't lose work.** Reads come from a copy in Cloudflare D1, so lists open instantly and never use up Webflow's rate limit.
  - Changes from Webflow and from other people arrive live.
  - Someone else's save shows their version, with **Use theirs** / **Keep mine**.
  - Every change has history and can be restored.
  - CSV import and export.
- **Approvals and publishing.** Changes can wait for approval. Publish now, publish later, or publish one item.
- **Website review.** Clients pin comments on the real site from a share link, with nothing to install. They get screenshots, attachments, suggested text changes and review rounds.
  - Works on password-protected sites through one embed script.
  - Also reviews images and PDFs.
  - Inbox and board views, Slack, Discord and JSON webhooks, and an MCP server for coding agents.
- **The rest of the site.**
  - Pages and SEO (with a bulk table and schema markup); assets; forms with an inbox and file uploads.
  - Notifications, with optional email.
  - Translations (Webflow Localization).
  - The shop's products, stock and orders (Webflow Ecommerce).
  - Analytics, AI search and Optimize dashboards.
  - Enterprise settings such as redirects, robots.txt, the sitemap, page branches and the Webflow team.
  - Custom code.
  - Each feature appears only for sites that have it.
- **Your brand.** Product name, logos, and every design dial from [shadcn-svelte's theme builder](https://www.shadcn-svelte.com/create), changed live.
- **Yours to run.** One Cloudflare Worker with D1, R2, Durable Objects and Workflows. Your Webflow tokens stay encrypted in your own account. Updates arrive as a pull request in your repository.

## Deploy

You need:

- a Cloudflare account on the **Workers Paid** plan, with **R2** turned on;
- a GitHub (or GitLab) account;
- a Webflow site, and permission to create API tokens for it.

1. Click **Deploy to Cloudflare** above. Cloudflare copies this repository into your GitHub or GitLab account, creates the database, file bucket, Durable Objects and Workflows, then builds and deploys.
2. When asked for **`APP_SECRET`**, paste a long random string, for example from `openssl rand -hex 32`.
   - It encrypts your Webflow tokens and protects passwords.
   - Keep a copy, and never change it.
3. Open your Worker's address straight away and create the owner account. The first account becomes the owner, so do this before you share the address.
4. In **Sites**, paste a Webflow site API token and connect its site.
   - Create the token in Webflow under Site settings → Apps & integrations → API access.
   - The page lists the scopes to tick, and what each one unlocks.
5. In **Branding**, make the portal yours. Then invite people from **Users**, or from a site's **People** page.

Step by step, including custom domains and deploying without the button: [docs/deploying.md](docs/deploying.md).

## Guides

| Guide                                         | What's in it                                                                       |
| --------------------------------------------- | ---------------------------------------------------------------------------------- |
| [Deploying](docs/deploying.md)                | Requirements, the Deploy button, the first sign-in, custom domains, manual deploys |
| [Getting started](docs/getting-started.md)    | Connecting sites, live updates, inviting people, roles, branding, the first review |
| [People and permissions](docs/permissions.md) | Owners and admins, site roles, custom roles, groups, how roles combine             |
| [Configuration](docs/configuration.md)        | Secrets and variables: email, Turnstile, update checks; the optional Webflow app   |
| [Updating](docs/upgrading.md)                 | Bringing a new release into your deployment, and rolling back                      |
| [Security](SECURITY.md)                       | Reporting a vulnerability, and how Hitchflow protects your data                    |

What changed in each release is in [CHANGELOG.md](CHANGELOG.md).

## Develop

```bash
pnpm install
```

```bash
pnpm dev
```

`pnpm dev` does three things:

1. creates `.dev.vars` with a random `APP_SECRET` on first run (printed in the terminal);
2. applies migrations to a local D1;
3. starts two processes: Vite for the app, and a small Wrangler Worker that hosts the Durable Objects and Workflows (see `scripts/dev.mjs` for why).

To work without a real Webflow token, run the mock API and point the app at it:

```bash
pnpm mock:webflow
```

Add `WEBFLOW_API_BASE=http://localhost:8791/v2` to `.dev.vars`, restart `pnpm dev`, and connect a site with the token `mock-token-full-access-0000000000`. The mock has two sites:

- **Acme Marketing Site:** Authors, Categories and 120 Blog Posts, using every common field type.
- **Globex Blog:** Team Members and Case Studies.

Its CMS keeps changes in memory until you restart it.

| Command            | What it does                                                                 |
| ------------------ | ---------------------------------------------------------------------------- |
| `pnpm test`        | Unit tests, including the permission fuzz tests and the Webflow API contract |
| `pnpm check`       | Type-check                                                                   |
| `pnpm lint`        | Prettier and ESLint                                                          |
| `pnpm build`       | Production build (icons, types, Vite, then the Worker entry wrapper)         |
| `pnpm db:generate` | New migration from `src/lib/server/db/schema.ts`                             |
| `pnpm sync:shadcn` | Re-vendor shadcn-svelte components and styles from the pinned commit         |

## How it fits together

- **SvelteKit 3** on **Cloudflare Workers**, all in one Worker (`scripts/postbuild.mjs`), with:
  - **D1** for data;
  - **R2** for files;
  - **Durable Objects** for Webflow rate limiting, realtime updates and presence, review rooms, and webhook debouncing;
  - **Workflows** for sync, publishing and webhook deliveries;
  - a **cron trigger**.
- **shadcn-svelte** components are vendored in their style-neutral form, so the style is a runtime setting. See `src/lib/components/ui/UPSTREAM.md`.
- **The Webflow Data API** is called through `src/lib/server/webflow/client.ts`, paced per token by the `WebflowGate` Durable Object. Tokens are encrypted with a key derived from `APP_SECRET`.
- **CMS reads come from a copy in D1.** The `SiteSyncWorkflow` fills it:
  - when a site is connected;
  - every three hours;
  - on "Sync now";
  - from Webflow's webhooks.
- **Realtime.** A `RealtimeHub` Durable Object per site tells open tabs which data changed, and who else is on each page. Tabs re-fetch the changed data with SvelteKit remote functions.
- **Permissions** are one policy per role (`src/lib/permissions/policy.ts`), checked on the server for every read and write, and fuzz-tested.

[PLAN.md](PLAN.md) has the full design and how it was built. [spikes/README.md](spikes/README.md) has what the early experiments found.

## A note on Webflow's terms

Hitchflow is free, self-hosted software. Each deployment uses its owner's own Webflow tokens, which stay encrypted in the owner's Cloudflare account and are never shown to clients. Read Webflow's [Developer Terms](https://developers.webflow.com/data/docs/developer-terms-of-service) yourself before deploying.

Licensed components: shadcn-svelte (MIT), see `src/lib/components/ui/LICENSE-shadcn-svelte.md`.
