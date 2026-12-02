# Deploying Hitchflow

Hitchflow runs in your own Cloudflare account as one Worker. Your data stays in your account: the Webflow tokens, the people, the comments and the copy of your CMS.

## What you need

- **A Cloudflare account on the Workers Paid plan.**
  - Hitchflow uses Workers, D1 (database), R2 (files), Durable Objects, Workflows and a cron trigger.
  - Turn on R2 once in the dashboard (**R2 Object Storage**) before deploying. Cloudflare asks for a payment method even though small deployments stay in R2's free tier.
- **A GitHub or GitLab account.** The Deploy button puts your copy of the code there, and Cloudflare builds it from there.
- **A Webflow site,** and permission to create an API token for it in its site settings.

## Deploy with the button

1. Open the [README](../README.md) and click **Deploy to Cloudflare**.
2. Sign in to Cloudflare. Then connect GitHub or GitLab, and choose a name for the new repository.
3. Cloudflare lists the resources it creates:
   - a D1 database;
   - an R2 bucket;
   - the Durable Objects;
   - the Workflows.

   You can rename the database and bucket, or keep the names offered.

4. Fill in **`APP_SECRET`** with a long random string. On a Mac or Linux, `openssl rand -hex 32` makes one.
   - It encrypts your Webflow tokens and protects passwords.
   - Keep a copy somewhere safe.
   - Never change it: a new value makes stored tokens unreadable, and everyone's password stops working.
5. Click **Create and deploy**. The first build takes a few minutes. When it's done, Cloudflare shows your Worker's address, something like `https://hitchflow.<your-subdomain>.workers.dev`.

From now on, every push to the repository's main branch builds and deploys again. Before each deploy, the `deploy` script applies any new database changes.

## The first sign-in

Open your Worker's address straight away. The first account created becomes the **owner**, so do this before sharing the address with anyone.

1. On **Set up this deployment**, enter your name, email and a password of at least 12 characters.
2. You land on **Sites**. Continue with [Getting started](getting-started.md).

You can add a passkey afterwards under **Account**.

If the page says **APP_SECRET is missing**, add it under **Workers & Pages** → your Worker → **Settings** → **Variables and Secrets**, as a **Secret** of at least 16 characters. Then reload.

If it says **The database has not been set up yet**, the migrations didn't run. Run `pnpm db:migrate:remote` from a checkout of your repository, or retry the latest build.

## Your own domain

You can serve Hitchflow from your own address, like `portal.your-agency.com`. The domain must use Cloudflare for DNS.

1. In the Cloudflare dashboard, open **Workers & Pages** → your Worker → **Settings** → **Domains & Routes**.
2. Click **Add** → **Custom domain** and enter the address.

Do this early:

- **Passkeys belong to one address.** Passkeys registered on the `workers.dev` address don't work on your own domain. People sign in with their password and register a new passkey there.
- **Live updates use the address they were turned on from.** If you later turn off the `workers.dev` address, open **Sites** from your own domain, then turn each site's **Live updates** off and on again.
- **The optional Webflow app** (for custom code) has a redirect URI. Update it in Webflow to the one the Sites page shows on the new address.
- **Email digests** use `APP_URL` for their links. Set it to the new address (see [Configuration](configuration.md)).

Updates keep your domain settings (see [Updating](upgrading.md)).

## Deploying without the button

You can also deploy from your own computer with Wrangler. You need Node.js 22 and pnpm.

```bash
git clone https://github.com/zekehowey/webflow-editor.git hitchflow
```

```bash
cd hitchflow && pnpm install
```

Create the database and the bucket:

```bash
npx wrangler d1 create hitchflow
```

```bash
npx wrangler r2 bucket create hitchflow-files
```

Put the `database_id` that the first command printed into `wrangler.jsonc`, in place of the placeholder `00000000-0000-4000-8000-000000000000`. If you named the bucket differently, change `bucket_name` too. Then add the secret, build and deploy:

```bash
npx wrangler secret put APP_SECRET
```

```bash
pnpm build && pnpm run deploy
```

`pnpm run deploy` applies the database migrations, then deploys the Worker, along with its Durable Objects, Workflows and cron trigger.

To update a deployment made this way, follow [When the update can't merge by itself](upgrading.md#when-the-update-cant-merge-by-itself) in the update guide. Then run `pnpm build && pnpm run deploy` again.

## Costs

Hitchflow is built to keep Cloudflare usage low:

- CMS lists and searches read the copy in D1, not Webflow.
- Realtime updates use Durable Objects that sleep while nobody is connected.
- Background work runs in Workflows.

Small deployments usually stay within the usage the Workers Paid plan includes. Large files (review attachments, form uploads) count toward R2 storage. See Cloudflare's [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) for current numbers.

## Troubleshooting

- **The build fails while applying migrations.** The deploy script couldn't reach the database. Check that the `database_id` in `wrangler.jsonc` belongs to a D1 database in this Cloudflare account.
- **The deploy fails with an R2 error.** R2 isn't turned on for the account yet. Turn it on in the dashboard, then retry the build from **Workers & Pages** → your Worker → **Deployments**.
- **Someone else created the owner account.** Start the database again:
  1. Create a new D1 database (**Storage & Databases** → **D1** → **Create**).
  2. Put its id in `wrangler.jsonc` in your repository, in place of the old one, and push.
  3. The deploy sets up the new database, and the address shows **Set up this deployment** again.
  4. Delete the old database afterwards.
- **Lost `APP_SECRET`.** Without it, stored Webflow tokens can't be read and nobody's password works. Set a new secret, start the database again as described above, and connect your sites again.
