# Security

## Reporting a vulnerability

Please report security problems privately, not in a public issue:

- Use **Report a vulnerability** on this repository's **Security** tab (GitHub private vulnerability reporting).
- Include what you found, how to reproduce it, and what someone could do with it.

You'll get an answer within a few days. Once a fix is released, the advisory is published with credit to you, unless you'd rather not be named.

## Supported versions

Only the latest release gets security fixes. The app shows its version under **Settings → About** and tells owners and admins when a newer release is out. Updating takes a pull request in your deployment's repository: see [docs/upgrading.md](docs/upgrading.md).

## How Hitchflow is put together

Each deployment is self-hosted in its owner's Cloudflare account. Its data (D1, R2, Durable Objects) stays in that account, and nothing is sent to the authors of Hitchflow.

- The app talks to Webflow's API with the tokens you connect, and to the services you set up (Resend for email, Turnstile for uploads).
- It asks GitHub's public API for the latest release, at most every few hours, sending nothing about the deployment. Set `UPDATE_CHECK` to `off` to stop that.

### Secrets

- `APP_SECRET` is the one required secret. Every key is derived from it, each for a single purpose:
  - encrypting Webflow API tokens and Webflow app credentials at rest (AES-GCM);
  - the password pepper;
  - encrypting outbound webhook signing secrets;
  - signing review proxy addresses, review file links and form upload links.
- Changing `APP_SECRET` makes stored Webflow tokens, passwords and signed links unusable, so keep it safe and unchanged.
- Webflow API tokens are never sent to the browser.

### Signing in

- Passwords are hashed with PBKDF2-HMAC-SHA256: 100,000 iterations (the most Cloudflare Workers allow), a per-user salt and the pepper.
- Passkeys (WebAuthn) can replace passwords.
- Sessions:
  - a random token in an `HttpOnly`, `SameSite=Lax` cookie, `Secure` with the `__Host-` prefix on https;
  - only a hash of the token is stored;
  - they expire after 30 days idle and 90 days in all;
  - disabling or removing a person ends their sessions, and changing a password ends every other session.
- API and MCP tokens are stored as hashes. A disabled person's tokens stop working.
- Sign-in attempts are counted before they're checked:
  - per email and address together, per email, and per address;
  - also passkey sign-ins, password changes and share link passwords.
- The first owner can only be created while there are no people at all.
- An invite works only while the person who sent it could still grant what it offers.

### Permissions

- Every action is checked on the server. The app hides what a role can't do, but hiding is only a convenience.
- A person's roles on a site combine. Anything one of their roles allows is allowed, but a single action must be allowed in full by one role. That includes:
  - the item;
  - the fields;
  - the rich text formatting;
  - the language;
  - whether it needs approval.
- Rich text rules (embeds, images, headings) compare against the item as stored, never against what the browser says was there.
- The role engine is covered by randomized tests (`tests/unit/permission-fuzz.test.ts`).

### Content from other people

CMS content, form submissions, review comments and Webflow data are treated as untrusted when the app shows them:

- Rich text is sanitized with DOMPurify. Frames are kept only from known video players, sandboxed, and styles that could overlay the app are removed.
- Link, file and video fields link only http(s) addresses.
- Markup that goes onto the live site is checked as a browser would read it. This covers rich text, translated page text and JSON-LD.
- Review suggestions change only text a reader sees, never tags, attributes or code.
- Exports escape what people wrote: CSV cells can't become formulas, and Markdown can't load links or images.

### Public endpoints

These answer without a session:

- **Review proxy.** Serves the reviewed site from the app's origin.
  - The response is sandboxed by its Content-Security-Policy.
  - Only content headers pass through.
  - Private and local addresses are refused, also behind redirects.
- **Share links.** Stored as hashes, with an optional password, expiry and revocation. Guest actions are rate-limited per guest and per link.
- **Form uploads.**
  - Uploads must be signed first, from the site's own origins.
  - Size and type limits are checked on the bytes actually sent.
  - Downloads need a signed link and are served sandboxed, with `nosniff`.
- **Webflow deliveries.** Checked against the URL secret and, when the webhook has one, Webflow's signature with a five-minute freshness window. Unsigned deliveries only make the app re-read Webflow.
- **Embed script.** Navigates only within the site it runs on.

### Headers

Every app page sends:

- a Content-Security-Policy with `base-uri 'self'`, `object-src 'none'` and `frame-ancestors` (pages that can be embedded name the sites allowed to embed them);
- `X-Frame-Options: DENY` elsewhere;
- `X-Content-Type-Options: nosniff`;
- `Referrer-Policy: strict-origin-when-cross-origin`;
- HSTS on https.

## Accepted risks

These were weighed in the security review and left as they are:

- **Owners and admins are trusted.** They can add custom code to the live site, connect Webflow tokens, and change anyone's roles. Give those roles only to people you'd trust with the Webflow site itself.
- **Webflow tokens act with their own scopes.** Hitchflow checks roles before it calls Webflow. Someone with the token itself, in Webflow or in this Cloudflare account, isn't limited by roles.
- **Adding a passkey or an API token doesn't ask for the password again.** Anyone holding a signed-in session can add one. Sessions are `HttpOnly` and end when the password changes.
- **Passkeys prefer user verification but don't require it.** Security keys without a PIN still work.
- **People managers can tell whether an email already has an account** when adding it to a site.
- **Form uploads could host unwanted files.** Uploads are bounded:
  - per visitor and per site rate limits;
  - size and type limits;
  - the site's allowed origins.

  Files are served sandboxed, as downloads unless they're images or PDFs, and people with Forms access can delete them.

- **Guests choose their own display name.** Their comments are always marked "Guest".
- **Rate limits are per deployment and stored in D1.** They slow down guessing; they're not protection from floods. Use Cloudflare's WAF and rate limiting rules for that.
- **Webhooks added by hand in Webflow without a signing secret are hints only.** The app re-reads Webflow instead of trusting their contents.
