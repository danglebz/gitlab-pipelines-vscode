# GitLab Pipelines (Multi-Instance)

A VS Code extension that shows pipelines, jobs and merge requests from **several self-hosted GitLab instances and accounts in one place**.
It isn't tied to the repo you have open, unlike the official GitLab Workflow extension, which only shows the current repo's branch. The two can be used side by side.

Not affiliated with or endorsed by GitLab Inc.

## Features

- **One dashboard for every account**: account → project → pipeline → stage → job, with projects sorted by their latest pipeline and refreshed automatically.
- **Job logs in the editor**: ANSI codes, section markers and runner timestamps are stripped, so you can search a log like any file.
  - GitLab sections become folding regions and show up in Outline / breadcrumbs with their durations.
  - Logs of running jobs refresh every 3 seconds and follow the tail while you're scrolled to the bottom.
- **A Merge Requests view** below Pipelines. For each account it lists your open merge requests in three groups: Review requested, Assigned to me and Created by me.
  - Each group shows the 20 most recently updated. With more, the last node, "Showing the 20 most recent — see all in GitLab", opens the full list in your browser.
  - The view only loads while it is visible, and refreshes every `pollIntervalSeconds`. A window that isn't focused doesn't refresh it, and catches up when you come back.
- **A merge request overview in the editor**, one tab per merge request, titled `!<iid> <title>`. It shows:
  - the header: state (open, draft, merged or closed), author, and source → target branch
  - the merge status, as text: whether the merge request can be merged now, and if not, why
  - CI: the head pipeline and its jobs by stage. Click a job to open its log, as in the Pipelines view.
  - the description, the 20 most recent commits, and the number of comments with a link to them in GitLab
  - the reviewers (with ✓ once they approve), assignees, labels and milestone
  - While the tab is visible and the merge request is open, it refreshes every `pollIntervalSeconds`. A merged or closed merge request doesn't refresh on its own.
  - It is view only: you can't merge, comment or approve from VS Code.
- **Open Merge Request**: open the overview from a pipeline, a pasted URL, or a `vscode://` link. See [Opening a merge request](#opening-a-merge-request).
- **Retry / Cancel / Run manual job**, for jobs and whole pipelines. You're asked to confirm first; turn that off in settings.
- **Notifications when a pipeline finishes.** By default you're only told about your own pipelines that fail. With several VS Code windows open, only one window notifies.
- **Per-account read-only mode.** Accounts with a `read_api` token have no action buttons. You can also lock any account with "Toggle Read-only Mode".
- A status bar summary such as `CI ⟳2 ✖1`, plus a badge on the view icon with the number of failing branches.
- Filters: mine only, by status (running, failed). Hide projects you don't care about with right-click → Hide Project.

## Install

You need Node 24 (`nvm use` reads `.nvmrc`) and pnpm 10 (`corepack enable`).

```bash
pnpm install
make install   # builds gitlab-pipelines-multi-<version>.vsix and installs it into VS Code
```

Then reload VS Code (Developer: Reload Window). To update later, run `make update`: it pulls the latest code, then builds and installs it.

Without `make`:

```bash
pnpm package   # writes gitlab-pipelines-multi-<version>.vsix
code --install-extension gitlab-pipelines-multi-*.vsix
```

The glob matches every .vsix in this folder, so delete older ones first.

**Updating from `dabz.gitlab-pipelines-multi`.** The publisher was renamed, so the extension ID is now `danglebz.gitlab-pipelines-multi`. VS Code keeps accounts and tokens per extension ID, so the new extension starts with none, and installing it doesn't remove the old one. Both register the same commands, so uninstall the old one first, reload VS Code, then add your accounts again (see Adding an account below):

```bash
code --uninstall-extension dabz.gitlab-pipelines-multi
```

You only need to do this once.

## Adding an account

1. Open the **GitLab Pipelines** view in the Activity Bar and click **Add Account**, or run `GitLab Pipelines: Add Account` from the Command Palette.
2. Enter the instance URL, e.g. `https://gitlab.example.com`. Instances installed under a sub-path work too.
3. Choose to create a token, and GitLab opens with the token name and scope already filled in. Or paste a token you already have.

   | scope | what you get |
   |---|---|
   | `read_api` | View pipelines / jobs / logs and merge requests only |
   | `api` | View, plus retry / cancel / run manual jobs (you also need Developer or higher on the project) |

   A `read_api` token is enough to view merge requests: the extension only reads them, and has no merge, comment or approve actions.

4. Pick a display name, then repeat for your other instances. Adding the same user on the same instance again replaces the token.

Tokens are kept in VS Code's SecretStorage (the Keychain on macOS) and are never written to settings.json.

## Opening a merge request

Click a merge request in the Merge Requests view to open its overview. There are three other ways in.

**From a pipeline.** A pipeline that ran for a merge request is shown as `!510` (its merge request number). Click the **Open Merge Request** button on it, or right-click → Open Merge Request.

**From a pasted URL.** Run `GitLab Pipelines: Open Merge Request` from the Command Palette, or click its button in the Merge Requests view's title bar, and paste the merge request URL:

```text
https://gitlab.example.com/acme/api/-/merge_requests/510
```

- A URL that ends in `/diffs`, `/commits` or `#note_…`, or has a `?tab=…` query, opens the same overview.
- The account is chosen by the instance in the URL, including instances installed under a sub-path. If you have several accounts on that instance, you pick one.
- If no account matches, you're told so, with an **Add Account** button. That starts the normal Add Account flow with nothing filled in, and doesn't resume the open.
- The token is only sent to the instance of the account that matched.

**From a link.** The extension handles links in this format:

```text
vscode://danglebz.gitlab-pipelines-multi/mr?url=<encoded merge request URL>
```

The `url` value is the merge request URL with every reserved character percent-encoded. The merge request above becomes:

```text
vscode://danglebz.gitlab-pipelines-multi/mr?url=https%3A%2F%2Fgitlab.example.com%2Facme%2Fapi%2F-%2Fmerge_requests%2F510
```

Open it from a terminal (`open '<link>'` on macOS) or from any app that opens `vscode://` links, such as a browser page or a chat message. VS Code may ask you to confirm before it opens the link. It then behaves like a pasted URL, with two differences:

- A link for an instance that has no account only reports `No GitLab account for <host>`. It has no Add Account button, and a link can never start Add Account, so a link can't send you to a token prompt for a host of its choosing.
- A link whose path isn't `/mr`, or whose `url` is missing or isn't a merge request URL, shows "Could not open the link — not a merge request URL".

Opening the same merge request again, from any of these, shows the tab that is already open.

## Settings

| setting | default | |
|---|---|---|
| `gitlabPipelines.pollIntervalSeconds` | `30` | Refresh interval in seconds |
| `gitlabPipelines.maxProjectsPerAccount` | `15` | Projects shown per account |
| `gitlabPipelines.pipelinesPerProject` | `3` | Recent pipelines per project |
| `gitlabPipelines.onlyMine` | `false` | Only pipelines you triggered |
| `gitlabPipelines.statusFilter` | `all` | `all` / `active` / `failed` |
| `gitlabPipelines.excludeProjects` | `[]` | Paths or namespaces to hide; `*` wildcard supported |
| `gitlabPipelines.notifications` | `failed` | `failed` / `all` / `off` |
| `gitlabPipelines.notifyOnlyMine` | `true` | Only notify about your own pipelines |
| `gitlabPipelines.confirmActions` | `true` | Confirm before retry / cancel / run |
| `gitlabPipelines.log.timestamps` | `false` | Show the time in front of log lines |
| `gitlabPipelines.log.refreshSeconds` | `3` | Log refresh interval while a job runs |

## API usage

Each poll makes, per account, one call for the project list and one call per project that has pipelines (at most 30 projects with the default settings).
Projects without pipelines, or without CI access, are skipped for 10–30 minutes or until they show new activity.
Jobs are only fetched for pipelines you have expanded. Unfocused VS Code windows stop polling while another window is already doing it.

Merge requests add only GET requests, and only while you look at them:

- The Merge Requests view makes three list calls per account (20 merge requests each, one per group) when it becomes visible, then again every `pollIntervalSeconds` while it stays visible. It makes none while hidden.
- Each open overview makes these calls when it opens, on Refresh, and every `pollIntervalSeconds` while its tab is visible and the merge request is open: the merge request itself (asking GitLab to render the description as HTML), its 20 most recent commits, its approvals, and the jobs of its head pipeline (none when there is no pipeline).

## Limitations

- Downstream pipelines triggered through bridge jobs aren't shown yet. Child pipelines appear as their own entries, labelled `child`.
- Personal Access Tokens only (no OAuth). For instances behind SSO / Cloudflare Access, `/api/v4` must be reachable with a token alone.
- For self-signed TLS certificates, add the CA to the system Keychain; VS Code uses the system certificates.
- The extension doesn't follow a redirect to another host or port, or from `https` to `http`, for any request, because the token would be sent along. It follows at most 3 redirects, and only within the account's own instance or from `http` to `https` on the same host. An instance that redirects its API elsewhere shows "Redirected to `<host>` — the token is not sent there; SSO or Cloudflare Access may be in the way". Remove the account and add it again with the URL of that final host. A write action (retry, cancel, run-manual-job) follows only a 307 or 308 redirect. After a 301, 302 or 303 it stops with "GitLab answered with a redirect — the action was not sent again", so an action never runs twice.
- In a merge request description, images aren't loaded: each shows as an `Image: …` link that opens in your browser. A description over 256 KB, or with an extreme amount of markup, shows as plain text with a "see it in GitLab" link.
- A reviewer's ✓ comes from the approvals request. If an instance doesn't answer it, no ✓ is shown and there is no error.
- Merge requests are view only. Comments show as a count, with a link to read them in GitLab; there are no diffs.

## Development

Run `make` to list the shortcuts. The underlying commands:

```bash
pnpm install
pnpm watch        # then press F5 in VS Code to start an Extension Development Host
pnpm typecheck
pnpm lint         # Oxlint, including type-aware rules such as no-floating-promises (config in .oxlintrc.json)
pnpm test         # unit tests, plus acceptance tests for the package contents and docs
pnpm check        # typecheck, lint and test, in that order
GITLAB_URL=https://gitlab.example.com GITLAB_TOKEN=glpat-… pnpm smoke   # client check against a real instance (GET only)
```

Code layout:

- `src/gitlab.ts`: REST client (plain fetch, no `vscode` import), including the redirect policy
- `src/logFormat.ts`: turns a raw trace into text lines and sections
- `src/dashboard.ts`: polls every account, caches, detects pipelines that just finished
- `src/tree.ts`: the Pipelines view's TreeDataProvider
- `src/jobLog.ts`: `gitlab-job://` virtual documents with folding, outline and live refresh
- `src/accounts.ts`: account metadata in globalState; tokens in SecretStorage
- `src/notifier.ts`, `src/leader.ts`: notifications, and picking which window polls
- `src/mergeRequest.ts`: merge request URL matching, the `vscode://` link parser and the loader for one merge request's data (no `vscode` import)
- `src/pipelineStatus.ts`: pipeline status words and aggregation, shared by the trees and the overview (no `vscode` import)
- `src/mrPage.ts`: builds the overview's HTML as strings, including the description sanitizer (no `vscode` import)
- `src/mrTree.ts`: the Merge Requests view's TreeDataProvider
- `src/mrOverview.ts`: the overview tabs, one webview panel per merge request, with their refresh timers

### Commits and releases

Releases are automatic. Don't edit `version` in `package.json` or add `CHANGELOG.md` entries by hand.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/): `<type>[(<scope>)][!]: <summary>`, for example `fix(tree): keep the selection after a refresh`. The type decides the next version:

| Commit | Release |
|---|---|
| `fix: …` | patch (0.3.0 → 0.3.1) |
| `feat: …` | minor (0.3.1 → 0.4.0) |
| `feat!: …`, or a `BREAKING CHANGE:` footer | major (0.4.0 → 1.0.0) |
| `docs`, `build`, `ci`, `chore`, `refactor`, `test`, `style` | none |

When commits reach `main`, the `release` job runs semantic-release (`release.config.mjs`). If there is a `fix`, `feat` or breaking change since the last `vX.Y.Z` tag, it:

1. adds the entry to `CHANGELOG.md` and sets `version` in `package.json`
2. builds the `.vsix`
3. commits both files to `main` as `chore(release): X.Y.Z [skip ci]` and tags `vX.Y.Z`
4. creates a GitLab Release with the `.vsix` attached (kept in the project's Package Registry)

Pull `main` after a release before you start the next branch. To install a released version, download the `.vsix` from the GitLab Release, or check out its tag and run `make install`.

The `release` job needs the CI/CD variable `GITLAB_TOKEN`, masked and protected: a project access token with the Maintainer role and the `api` and `write_repository` scopes. Project access tokens expire after a year at most, so renew it before then.

### CI

`.gitlab-ci.yml` runs `typecheck`, `lint`, `test`, `commitlint` (branches only), SAST and secret detection in parallel, then `package`, which keeps the `.vsix` as an artifact for 30 days. On `main`, `release` runs last.

## License and security

Proprietary, all rights reserved. The terms are in `LICENSE.md` in the source repository.
To report a security problem privately, and to see how the extension stores tokens and which hosts it talks to, read `SECURITY.md` there.
