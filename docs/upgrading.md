# Updating Hitchflow

The **Deploy to Cloudflare** button copies Hitchflow into a new GitHub repository in your account and connects it to Cloudflare. Cloudflare deploys that repository whenever its main branch changes. Updating means bringing a new Hitchflow release into that repository.

A workflow in your repository does this for you. It opens a pull request with the release, and merging that pull request deploys it.

## The short version

1. In your repository on GitHub, open **Actions** → **Update Hitchflow** → **Run workflow**.
2. Open the pull request it creates, **Update Hitchflow to …**, and read the release notes it links to.
3. Merge it. Cloudflare builds the new version, updates the database and switches over. People using the app don't need to do anything.

The workflow also runs every Monday. When there's a new release, the pull request is waiting for you.

Owners and admins see when a new release is out under **Settings → About** in the app.

## Before the first update

Three settings in your repository on GitHub:

- **Actions are on.** Under **Settings → Actions → General**, "Allow all actions" (or at least actions created by GitHub) must be selected.
- **Actions can open pull requests.** On the same page, under "Workflow permissions", tick **Allow GitHub Actions to create and approve pull requests**.
  - If you'd rather not, the workflow still prepares the update in a `hitchflow-update/<version>` branch and tells you so. Open the pull request from that branch yourself.
- **Optional: a token for workflow files.** GitHub's built-in token may not change files in `.github/workflows`. When a release changes one, the update leaves it as it is and says so in the pull request. To have those updated too:
  1. Create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new) for this repository only, with **Contents**, **Pull requests** and **Workflows** set to "Read and write".
  2. Add it to the repository under **Settings → Secrets and variables → Actions** as `HITCHFLOW_UPDATE_TOKEN`.

## What an update keeps

`wrangler.jsonc` describes your deployment's Cloudflare resources. The update takes the release's version of the file, for new features and settings, and puts back your deployment's own values:

- the Worker's `name`, `account_id`, `routes` (custom domains), `workers_dev` and `preview_urls`;
- the database's name and id;
- bucket names;
- workflow names;
- KV, Hyperdrive and Vectorize ids, if you've added any;
- your values for `vars`, including variables of your own.

Comments in the file stay where they are.

Secrets (like `APP_SECRET`) and variables set in the Cloudflare dashboard live in Cloudflare, not in the repository, so updates never touch them. Neither do your data, files and settings in the app.

If a release needs a new Cloudflare resource, the pull request says so, and the release notes explain how to set it up.

## The database

Cloudflare runs `pnpm run deploy` for your main branch. That applies the release's database changes (`migrations/`) before the new version goes live. Each change runs once, and only changes your deployment hasn't had yet.

## Choosing a version, or skipping the pull request

**Run workflow** has two options:

- **Release to update to**: a version like `v1.2.0`. Leave it empty for the latest release. Releases are listed on [GitHub](https://github.com/zekehowey/webflow-editor/releases).
- **Deploy right away**: pushes the update to the main branch instead of opening a pull request, so Cloudflare deploys it at once.

The update only ever moves forward. To go back, see [Rolling back](#rolling-back).

## The first update

The Deploy button copies Hitchflow's files without their history. So the first update can't tell your changes from the release's, and it replaces the files with the release's. Your `wrangler.jsonc` values are put back as described above, and the pull request says that this happened.

If you changed Hitchflow's code in your copy, make those changes again after the first update. From then on, updates are ordinary merges and keep your changes.

## When the update can't merge by itself

If you've changed a file that the release also changes, the workflow stops. It lists the files and changes nothing. Merge the release by hand on your computer:

```bash
git clone https://github.com/<you>/<your-repository>.git
cd <your-repository>
git fetch https://github.com/zekehowey/webflow-editor.git refs/tags/v1.2.0
git merge --no-ff FETCH_HEAD
```

Resolve the conflicts git reports. In `wrangler.jsonc`, keep your own database id, bucket names and Worker name. Then:

```bash
git commit
git push
```

Pushing to the main branch deploys it.

## Rolling back

Cloudflare keeps your previous versions. In the Cloudflare dashboard, open **Workers & Pages**, choose your Worker, then **Deployments**, and roll back to the version before the update.

Database changes aren't undone by a rollback. Hitchflow's database changes add tables and columns, so the previous version keeps working with the updated database. A release whose changes wouldn't allow that says so in its notes.

To keep the code in line, revert the update's merge commit in GitHub as well. Otherwise the next push deploys the update again.

## Deployments made before the update workflow

Copies made before the update workflow existed don't have it yet. Add it once by hand, using [When the update can't merge by itself](#when-the-update-cant-merge-by-itself) with the latest release. Every update after that can use the workflow.

## Turning things off

- **The weekly check**: in **Actions**, open **Update Hitchflow** and choose **Disable workflow**. You can still update by hand, as above.
- **The notice in the app**: set the `UPDATE_CHECK` variable to `off` for your Worker, under **Settings → Variables and Secrets** in the Cloudflare dashboard. The app then never contacts GitHub.

## For maintainers: publishing a release

1. Set `version` in `package.json` to the new version, and describe the release in `CHANGELOG.md`.
   - Call out new Cloudflare resources.
   - Call out database changes that the previous version can't run with.
2. Merge to `main`.
3. Tag the merge commit `vX.Y.Z` and publish a GitHub release for the tag. Don't mark it as a pre-release: deployments only see published, full releases.
4. Deployments see it under Settings → About within six hours. Their weekly update opens the pull request.

The repository must be public: deployments fetch releases without credentials.
