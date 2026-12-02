# Configuration

Hitchflow needs one secret, `APP_SECRET`. Everything else is optional, and turns on a feature when you set it.

## Where settings go

In the Cloudflare dashboard, open **Workers & Pages** → your Worker → **Settings** → **Variables and Secrets**, and click **Add**.

- Choose **Secret** for keys and passwords. Nobody can read a secret back once it's saved.
- Choose **Text** for everything else.

Saving deploys the change at once.

Settings saved in the dashboard live in Cloudflare, not in your repository, so pushes and updates keep them. Hitchflow's `wrangler.jsonc` sets `keep_vars`, which stops deploys from deleting dashboard variables.

You can also put text variables in `vars` in your repository's `wrangler.jsonc`. Updates keep those too (see [Updating](upgrading.md#what-an-update-keeps)), and a value there wins over the dashboard's.

For local development, put the same names in `.dev.vars`. `.dev.vars.example` lists them.

## All settings

| Name                   | Kind   | What it does                                                                                                                                                                   |
| ---------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `APP_SECRET`           | Secret | **Required.** At least 16 characters; `openssl rand -hex 32` makes a good one. Encrypts Webflow tokens and signing secrets, and protects passwords and links. Never change it. |
| `RESEND_API_KEY`       | Secret | Email notifications through [Resend](https://resend.com). Set it together with `EMAIL_FROM`.                                                                                   |
| `EMAIL_FROM`           | Text   | The sender of notification emails, like `Portal <notifications@your-agency.com>`. Its domain must be verified in Resend.                                                       |
| `APP_URL`              | Text   | Your portal's address, like `https://portal.your-agency.com`. Daily digest emails use it for their links.                                                                      |
| `TURNSTILE_SITE_KEY`   | Text   | Cloudflare Turnstile for form file uploads. Set it together with the secret key.                                                                                               |
| `TURNSTILE_SECRET_KEY` | Secret | The Turnstile widget's secret key.                                                                                                                                             |
| `UPDATE_CHECK`         | Text   | `off` stops the app checking GitHub for new Hitchflow releases.                                                                                                                |

Two more are for development only. Don't set them on a deployment:

| Name                   | What it does                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------- |
| `WEBFLOW_API_BASE`     | Sends Webflow API calls elsewhere, such as the mock server (`http://localhost:8791/v2`). |
| `REVIEW_ALLOW_PRIVATE` | `true` lets reviews open local addresses, such as the mock server's sample site.         |

## Email

Without email, people get notifications in the app: the bell shows mentions, assignments, changes to approve, decisions on their requests, form submissions and failed syncs.

With email, each person chooses under **Account** → **Notifications** to get each kind:

- only in the app;
- by email right away;
- in a daily digest at an hour they pick.

To turn email on:

1. Create a [Resend](https://resend.com) account and verify the domain you'll send from.
2. Create an API key with sending access.
3. Add `RESEND_API_KEY` (as a secret) and `EMAIL_FROM` to your Worker.
4. Add `APP_URL` too, so digest links point at your portal.

Invite links aren't emailed. You send them yourself, so you control what new people receive.

## Turnstile for form uploads

Sites can accept file uploads in their Webflow forms through Hitchflow (the site's **Forms** page → **File uploads**). Uploads are already limited per visitor and per site. Turnstile adds a check that the visitor is a person.

1. In the Cloudflare dashboard, open **Turnstile** and add a widget for your sites' domains.
2. Add its site key as `TURNSTILE_SITE_KEY` and its secret key as `TURNSTILE_SECRET_KEY`.

The upload script then runs the check before each upload.

## The optional Webflow app (for custom code)

Webflow only lets an app change a site's custom code, never a site token. To manage scripts from the **Custom code** page, register an app for your deployment once:

1. In Hitchflow, open **Sites** and find the **Webflow app** card. It shows the redirect URI and the scopes you need.
2. In Webflow, open **Workspace settings** → **Apps & integrations** → **Develop**, and create an app with the **Data client (REST API)** building block.
3. Set the app's redirect URI to the one Hitchflow shows, and tick the four scopes it lists.
4. Paste the app's **Client ID** and **Client secret** into the card. The secret is encrypted before it's stored.
5. Click **Approve for sites in Webflow**, and choose the sites or the workspace on Webflow's screen.

Sites that the app reaches get a **Custom code** page, for roles with the Custom code right. Webflow keeps EU workspaces apart, so an EU workspace needs its own app, registered under **EU (eu.webflow.com)**.

If you move the portal to another address, update the redirect URI in Webflow.

## Branding

The product name, logos, favicon and theme are set in the app, under **Branding**, not in variables. They're stored in the database and the file bucket, so updates keep them.
