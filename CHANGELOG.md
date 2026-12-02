# Changelog

Hitchflow follows [semantic versioning](https://semver.org). [docs/upgrading.md](docs/upgrading.md) says how to bring a release into your deployment.

Each release notes:

- new Cloudflare resources a deployment needs to create;
- database changes that the previous version can't run with.

## 1.0.0 — 2026-12-02

The first release.

### Portal

- One Cloudflare Worker, made up of:
  - D1 for data and R2 for files;
  - Durable Objects for Webflow rate limiting, realtime updates and review rooms;
  - Workflows for sync, publishing and webhook deliveries;
  - a cron trigger.
- Deploy to Cloudflare button. The first account becomes the owner.
- Connect many Webflow sites with site API tokens, encrypted with a key derived from `APP_SECRET`. The Sites page lists which scopes unlock which features.
- White-label branding:
  - product name, logos and favicon;
  - every dial of shadcn-svelte's theme builder;
  - preset codes.
- Sign-in with passwords or passkeys, through single-use invite links.
- Account types (owner, admin, member), site roles and groups. **View as** shows the portal as someone else sees it, read-only.
- Live updates and presence across tabs and people. Notifications in the app, with optional email (Resend), sent right away or as a daily digest.
- Audit log.

### Permissions

- Role presets: site manager, editor, author, reviewer and viewer. Custom roles can narrow:
  - collections, fields and items (all, their own, or matching a field);
  - actions;
  - how changes are saved (directly, for approval, or as drafts);
  - rich text features;
  - languages;
  - the shop, Enterprise settings and custom code.
- Several roles never add up to more than one of them allows. Fuzz tests check this against random role combinations.

### Content

- CMS: a copy of each site's CMS in D1, kept current by Webflow webhooks, a sync every three hours and **Sync now**. The editor:
  - handles collisions, with **Use theirs** / **Keep mine**;
  - keeps every item's history, with restore;
  - supports CSV export and import.
- Approvals with diffs. Publishing the site to chosen domains, scheduled publishes, and publishing single items.
- Pages & SEO:
  - page editor and bulk SEO table;
  - social cards;
  - schema markup.
- Asset manager.
- Forms inbox with CSV export. File uploads on any Webflow plan, with optional Turnstile.
- Translations (Webflow Localization): CMS items, static pages and components, with per-language permissions.
- Ecommerce: products, variants, stock and orders, including fulfilment and refunds.
- Read-only dashboards: Analytics (Webflow Analyze), AI search (AEO) and Optimize.
- Enterprise:
  - redirects, robots.txt and llms.txt;
  - the sitemap and well-known files;
  - the site's activity log, Webflow members and the workspace audit log;
  - page branches.
- Site settings: fonts, Google tags and Webflow webhooks. Custom code through an optional Webflow app.

### Review

- Comment on a website through the review canvas, or on the live site through one embed script. This also works on password-protected sites.
- Review images and PDFs.
- Pinned comments, with:
  - screenshots and attachments;
  - mentions, assignees, priorities, due dates and labels;
  - review rounds.
- Share links for guests, with optional password and expiry.
- Inbox and board views, with CSV and Markdown export.
- Suggested text changes, applied to the CMS through the normal permission checks. Webflow's own comments are answered from the app.
- Outbound webhooks (signed JSON, Slack, Discord). An MCP server lets coding agents read and answer threads with personal API tokens.

### Running it

- Settings → About shows the version and whether a newer release is out. `UPDATE_CHECK=off` turns the check off.
- The **Update Hitchflow** workflow brings new releases into a deployment's repository as a pull request. It keeps the deployment's Cloudflare settings in `wrangler.jsonc`.
- `keep_vars` in `wrangler.jsonc` keeps variables set in the Cloudflare dashboard when a push deploys.
- Guides in `docs/`, and `SECURITY.md`.
