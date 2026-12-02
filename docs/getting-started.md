# Getting started

You've deployed Hitchflow and created the owner account ([Deploying](deploying.md)). This guide covers:

- connecting a Webflow site;
- inviting a client;
- running a first review.

## 1. Connect a Webflow site

Hitchflow talks to Webflow with a **site API token**. The token stays encrypted in your Cloudflare account, and clients never see it.

1. In Hitchflow, open **Sites**. Keep the page open: under **Tick exactly these scopes** it lists the scopes to choose, and what each one unlocks.
2. In Webflow, open the site's **Site settings** → **Apps & integrations** → **API access**, and click **Generate API token**.
3. Name it (for example "Hitchflow") and set each scope as the Sites page shows. Generate it and copy the token.
4. Back in Hitchflow, paste it into **Site API token** and click **Check token**. Under **Sites this token can reach**, tick the site and click **Connect selected**.

Hitchflow then copies the site's CMS into its database. A large site takes a minute or two, and the site's **CMS** page shows the progress. After that, the copy refreshes:

- every three hours;
- on **Sync now**;
- live, once live updates are on (next step).

A token without some scopes still works. The features those scopes unlock stay hidden, and the Sites page says which scopes to add. To change scopes, generate a new token in Webflow and connect the site with it again. The new token replaces the old one, and nothing else changes.

Features that need something from Webflow appear only for sites that have it:

- Translations need Webflow Localization.
- Products and Orders need Ecommerce.
- Analytics, AI search and Optimize need those Webflow products.
- SEO settings, the Webflow team and Branches need Enterprise.

## 2. Turn on live updates

With live updates, changes made in Webflow appear in Hitchflow within seconds, and open pages refresh by themselves.

On **Sites**, click **Live updates** next to the site, then **Turn on**. Hitchflow registers webhooks with Webflow.

Webflow lets some tokens register only some webhooks. When that happens, the dialog shows an address and the triggers to add by hand: in Webflow, go to **Site settings** → **Apps & integrations** → **Webhooks** → **Add webhook**. The address contains a secret, so keep it private.

## 3. Make it yours

Open **Branding** to set:

- the product name;
- logos for light and dark backgrounds, and the square icon used as the favicon;
- the full theme: colours, radius, font, icon set, and every dial of [shadcn-svelte's theme builder](https://www.shadcn-svelte.com/create).

Changes preview across the whole app as you make them, and **Save** keeps them. The theme is also one preset code, which you can paste into another deployment.

## 4. Invite people

Hitchflow has three kinds of account:

| Account type | What it can do                                                        |
| ------------ | --------------------------------------------------------------------- |
| **Owner**    | Everything, including managing other owners                           |
| **Admin**    | Manages all sites, people, branding and settings                      |
| **Member**   | Sees only the sites they're added to, with the role they have on each |

Clients are members. To invite one:

1. Open the site's **People** page and click **Add person**. Or open **Users** → **Invite** to add someone to several sites at once.
2. Enter their email and choose a role. The [roles guide](permissions.md#site-roles) describes each one.
3. Hitchflow shows an invite link. Send it to them yourself, by email or chat.
   - The link works once and expires in 14 days.
   - It isn't shown again, but you can make a new one from **Pending invites**.
4. They open it, choose a password or register a passkey, and land on their site.

Someone who already has an account gets access straight away, with no new link.

To check what someone sees, open **Users** and choose **View as** on their row. You see the portal as they do, read-only, until you leave.

## 5. Shape a role

The presets suit most clients. For anything else, open the site's **Roles** page and click **New role**. A new role starts from a preset, and you can narrow it down to:

- which collections, fields and items someone can see and change;
- what they can do: create, publish, archive or delete;
- whether changes go live, wait as drafts, or need someone to approve them;
- which rich text features they can use (headings, images, embeds);
- which languages, and which other parts of the site (pages, assets, forms, the shop, analytics…).

Then give people the role on the **People** page. [People and permissions](permissions.md) explains roles, groups, and what happens when someone has more than one role.

## 6. Run a first review

Reviews let clients comment on a website, or on images and PDFs, by pinning comments where they mean.

1. Open the site's **Review** page and click **New review**.
2. Choose **Website** and enter the page address, or **Images or PDFs** and add the files.
3. In the review, click **Share** and create a link.
   - The link can be view-only or allow comments.
   - It can have a password and an expiry date.
   - It's shown once, so copy it then.
4. Send the link. Guests don't need an account: they enter a name, and optionally an email.

Guests comment in the app's review view. For password-protected sites, or pages behind a login, use **Review on the live site** instead:

1. Add the script the share dialog shows to the site's **head code** once: in Webflow, go to **Site settings** → **Custom code**, then publish.
2. Send the live-site link. The comments panel then opens on the real site.

Comments land in the site's review inbox. From there the team:

- replies and assigns comments;
- moves them across the board;
- applies suggested text changes to the CMS.

## What's next

- **Notifications.** Each person picks theirs under **Account** → **Notifications**. Email needs Resend: see [Configuration](configuration.md).
- **Webhooks for review events.** Send them to Slack, Discord or your own endpoint from the site's **Integrations** page.
- **Coding agents.** They can read and answer review comments through the MCP server, with a token from **Account** → **API tokens**.
- **Custom code.** Needs the optional Webflow app: see [Configuration](configuration.md#the-optional-webflow-app-for-custom-code).
- **Updating.** Owners and admins see when a new release is out under **Settings** → **About**: see [Updating](upgrading.md).
