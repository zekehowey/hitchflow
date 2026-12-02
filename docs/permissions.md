# People and permissions

Hitchflow decides what each person sees and does in two layers:

- their **account type**, for the whole deployment;
- their **roles**, one site at a time.

The server checks every read and every change against these. The app also hides what someone can't use, but hiding is only a courtesy: the server check is what protects your content.

## Account types

| Account type | What it can do                                                                                                    |
| ------------ | ----------------------------------------------------------------------------------------------------------------- |
| **Owner**    | Everything, on every site. Manages other owners. There's always at least one.                                     |
| **Admin**    | Everything on every site, plus connecting sites, people, groups, branding and the audit log. Can't change owners. |
| **Member**   | Only the sites they've been added to, with the roles they have there.                                             |

Owners and admins manage people under **Users**. From there they can also:

- disable an account, which signs it out everywhere;
- change someone's account type;
- **View as** someone, to see the portal exactly as they do. View as is read-only, and it ends when you leave it.

Nobody can change their own account type or disable themselves.

## Site roles

On each site, a member has one or more roles. Five presets cover most needs:

| Preset           | What it allows                                                                                                               |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **Site manager** | Everything on the site, including its people, roles, settings and custom code.                                               |
| **Editor**       | Edits and publishes all content, pages and SEO, assets, forms and products. Can't delete items, manage people or see orders. |
| **Author**       | Creates items and edits their own, as drafts for someone else to publish. CMS, assets and review only.                       |
| **Reviewer**     | Reads the CMS and comments in reviews.                                                                                       |
| **Viewer**       | Reads the site's content, pages, analytics and products without changing anything, and comments in reviews.                  |

Give someone a role on the site's **People** page. You can also give it in the invite (see [Getting started](getting-started.md#4-invite-people)).

## Custom roles

Open the site's **Roles** page and click **New role**. A new role starts from a preset. Change what you need.

**Parts of the site.** Turn each part on or off:

- CMS, assets, pages and SEO, forms, review and analytics;
- the shop, the Enterprise settings and custom code, each with its own rights described below.

**Site-wide rights:**

- managing the site's people;
- editing its roles;
- running a full sync;
- publishing the whole site, and to which domains (all, or only the webflow.io staging address);
- changing site settings;
- changing pages (titles, addresses, SEO and page translations).

**Collections.** The rule for all collections, and a rule of its own for any collection:

- **Access:** hidden, view or edit.
- **Actions:** create, publish, archive and delete.
- **How changes are saved:**
  - **Directly:** saved and published as allowed.
  - **For approval:** changes wait until someone who could make them directly approves them.
  - **As drafts:** someone else publishes them.
- **Items:** all items, the items the person created in Hitchflow, or items whose field matches a value. For example, "Author is Jane", or "Category is News".
- **Fields:** hidden, read-only or editable, one by one.
- **Most items they may create,** if you want a limit.
- **Rich text:** whether headings, images and embeds are allowed. Scripts are never allowed.

**Languages** (sites with Webflow Localization): all of them, or chosen ones. A translator can change French without touching the original. Reading isn't limited.

**The shop** (Webflow Ecommerce):

- products: hidden, view or edit;
- changing stock;
- orders: hidden, view or edit;
- refunds.

**Enterprise:**

- redirects: hidden, view or edit;
- indexing files (robots.txt, llms.txt, the sitemap and well-known files): hidden, view or edit;
- the activity log;
- Webflow members: hidden, view or edit;
- branches: hidden, view or edit;
- merging branches.

**Custom code:** hidden, view or edit. Scripts run for every visitor, so only site managers have it by default.

When Hitchflow gains a right in an update, roles saved before it take their preset's value for it. Nobody suddenly gains or loses access.

## Groups

A group is a team of people, such as a client's staff. Owners and admins create groups under **Groups**.

On a site's **People** page, give the group a role, and everyone in the group has that role on that site. People joining or leaving the group gain or lose it straight away.

## More than one role

Someone can have several roles on a site: directly, and through groups. Hitchflow never adds roles up into more than any one of them allows:

- **What they can see** is everything any of their roles can see.
- **A change is allowed only when one role allows all of it:**
  - the action;
  - the item;
  - every field touched;
  - the rich text added;
  - the language;
  - how it's saved (directly, for approval, or as a draft).

So someone who is a **Viewer** and an **Author** on the same site sees every item but changes only their own, as drafts. The Viewer role lets them see, and only the Author role lets them change.

The same holds for approving, scheduling, CSV import and applying review suggestions to the CMS. Fuzz tests check this against thousands of random role combinations (`tests/unit/permission-fuzz.test.ts`).

## Guests and tokens

- **Review guests** open a share link without an account. They see only that review, with nothing else in the site, and can comment if the link allows it.
- **API tokens** (Account → API tokens) let a coding agent read and answer review comments through the MCP server, as their person:
  - narrowed to read only, or read and reply;
  - limited to chosen sites, or all of them;
  - with an expiry.

  A token stops working when it's revoked, or when its person is disabled.

## The audit log

Owners and admins see changes to people, roles, groups, sites and settings under **Audit log**: who did it, when, and what changed. It also covers publishing, imports and exports, and changes to pages, redirects, products, orders and scripts.

Each CMS item also has its own **History**, with every saved version. You can restore any of them.
