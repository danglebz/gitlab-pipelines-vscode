# GitLab Pipelines (Multi-Instance)

A VS Code extension that shows pipelines, jobs and merge requests from **several self-hosted GitLab instances and accounts in one place**.
It isn't tied to the repo you have open, unlike the official GitLab Workflow extension, which only shows the current repo's branch. The two can be used side by side.

Not affiliated with or endorsed by GitLab Inc.

[Repository](https://github.com/danglebz/gitlab-pipelines-vscode) · [Issues](https://github.com/danglebz/gitlab-pipelines-vscode/issues) · [License](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/LICENSE.md)

## Features

- **One dashboard for every account.** Browse account → project → pipeline → stage → job. Projects are sorted by their latest pipeline and refresh automatically.
- **Job logs in the editor.** ANSI codes, section markers and runner timestamps are stripped, so you can search a log like any file.
  - GitLab sections become folding regions and show up in Outline and breadcrumbs with their durations.
  - The log of a running job refreshes every 3 seconds and follows the tail while you're scrolled to the bottom.
- **Merge requests.** A Merge Requests view below Pipelines lists, for each account, your open merge requests in three groups: Review requested, Assigned to me and Created by me.
  - Each group shows the 20 most recently updated. With more, the last node, "Showing the 20 most recent — see all in GitLab", opens the full list in your browser.
  - The view refreshes every `pollIntervalSeconds` while it is visible, and not while it is hidden or its window isn't focused.
- **A merge request overview in the editor**, one tab per merge request, titled `!<iid> <title>`. It shows:
  - the header: state (open, draft, merged or closed), author, and source → target branch
  - the merge status, as text: whether the merge request can be merged now, and if not, why
  - CI: the head pipeline and its jobs by stage. Click a job to open its log, as in the Pipelines view.
  - the description, the 20 most recent commits, and the number of comments with a link to them in GitLab
  - the reviewers (with ✓ once they approve), assignees, labels and milestone

  While the tab is visible and the merge request is open, it refreshes every `pollIntervalSeconds`. A merged or closed merge request doesn't refresh on its own. For now it is view only: you can't merge, comment or approve from VS Code.
- **Open Merge Request** from a pipeline, a pasted URL, or a `vscode://` link. See [Opening a merge request](#opening-a-merge-request).
- **Retry / Cancel / Run manual job**, for jobs and whole pipelines. You're asked to confirm first; turn that off in settings.
- **Notifications when a pipeline finishes.** By default you're only told about your own pipelines that fail. With several VS Code windows open, only one window notifies.
- **Per-account read-only mode.** Accounts with a `read_api` token have no action buttons. You can also lock any account with "Toggle Read-only Mode".
- **At a glance.** A status bar summary such as `CI ⟳2 ✖1`, and a badge on the view icon with the number of failing branches.
- **Filters.** Mine only, or by status (running, failed). Hide projects you don't care about with right-click → Hide Project.

## Install

1. Download `gitlab-pipelines-multi-<version>.vsix` from the [Releases page](https://github.com/danglebz/gitlab-pipelines-vscode/releases) on GitHub: open the latest release and download the `.vsix` under Assets.
2. Install it, with the version number of the file you downloaded:

   ```bash
   code --install-extension gitlab-pipelines-multi-<version>.vsix
   ```

   Or use the Extensions view: the **…** menu, then **Install from VSIX…**.
3. Reload VS Code (Developer: Reload Window), then add an account (see [Adding an account](#adding-an-account)).

To update, install the newer `.vsix` the same way and reload. Your accounts stay.

**Updating from `dabz.gitlab-pipelines-multi`.** The publisher was renamed, so the extension ID is now `danglebz.gitlab-pipelines-multi`. VS Code keeps accounts and tokens per extension ID, so the new extension starts with none, and installing it doesn't remove the old one. Both register the same commands, so uninstall the old one first, reload VS Code, then add your accounts again (see Adding an account below):

```bash
code --uninstall-extension dabz.gitlab-pipelines-multi
```

You only need to do this once.

**Building from source.** You need Node 24 (`nvm use` reads `.nvmrc`) and pnpm 10 (`corepack enable`). In a clone of the source repository:

```bash
pnpm install
make install   # builds gitlab-pipelines-multi-<version>.vsix and installs it into VS Code
```

Without `make`:

```bash
pnpm package   # writes gitlab-pipelines-multi-<version>.vsix
code --install-extension gitlab-pipelines-multi-*.vsix
```

The glob matches every .vsix in that folder, so delete older ones first. Reload VS Code afterwards. To update a source install later, run `make update`: it pulls the latest code, then builds and installs it.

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
- **Redirects.** The extension doesn't follow a redirect to another host or port, or from `https` to `http`, for any request, because the token would be sent along. It follows at most 3 redirects, and only within the account's own instance or from `http` to `https` on the same host.
  - An instance that redirects its API elsewhere shows "Redirected to `<host>` — the token is not sent there; SSO or Cloudflare Access may be in the way". Remove the account and add it again with the URL of that final host.
  - A write action (retry, cancel, run-manual-job) follows only a 307 or 308 redirect. After a 301, 302 or 303 it stops with "GitLab answered with a redirect — the action was not sent again", so an action never runs twice.
- In a merge request description, images aren't loaded: each shows as an `Image: …` link that opens in your browser. A description over 256 KB, or with an extreme amount of markup, shows as plain text with a "see it in GitLab" link.
- A reviewer's ✓ comes from the approvals request. If an instance doesn't answer it, no ✓ is shown and there is no error.
- Merge requests are view only. Comments show as a count, with a link to read them in GitLab; there are no diffs.

## Development

The build steps, test commands, commit and release rules, CI jobs and a map of the code are in `CONTRIBUTING.md` in the source repository.
Bugs and feature requests go to the [Issues](https://github.com/danglebz/gitlab-pipelines-vscode/issues) of the project on GitHub, [danglebz/gitlab-pipelines-vscode](https://github.com/danglebz/gitlab-pipelines-vscode).

## License and security

Proprietary, all rights reserved. The terms are in `LICENSE.md`, which comes with this extension and is in the source repository.
To report a security problem privately instead of in a public issue, and to see how the extension stores tokens and which hosts it talks to, read `SECURITY.md` in the source repository.
