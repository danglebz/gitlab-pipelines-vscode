# GitLab Pipelines for Multiple Instances

Watch the CI pipelines, job logs and merge requests of every self-hosted GitLab instance and account you use, from one sidebar in VS Code.

Not affiliated with or endorsed by GitLab Inc.

[Changelog](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/CHANGELOG.md) · [Releases](https://github.com/danglebz/gitlab-pipelines-vscode/releases) · [Report an issue](https://github.com/danglebz/gitlab-pipelines-vscode/issues) · [Source](https://github.com/danglebz/gitlab-pipelines-vscode) · [License](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/LICENSE.md)

- **Every instance in one place.** Add accounts on as many GitLab instances as you need and watch them side by side.
- **Independent of the folder you have open.** You see the projects you work on, whatever you have open. The official GitLab Workflow extension follows the open repository's branch, and the two work side by side.
- **Safe by default.** A `read_api` token is enough to watch. Retry, cancel, manual jobs, approve, merge and comments need an `api` token, and actions ask before they run.
- **Your tokens stay with you.** Tokens are kept in your operating system's credential store and sent only to their own instance. There is no telemetry.

## Contents

- [Features](#features)
- [Requirements](#requirements)
- [Install](#install)
- [Getting started](#getting-started)
- [Opening a merge request](#opening-a-merge-request)
- [Commands](#commands)
- [Settings](#settings)
- [Privacy and security](#privacy-and-security)
- [API usage](#api-usage)
- [Troubleshooting](#troubleshooting)
- [Known limitations](#known-limitations)
- [Support](#support)
- [Development](#development)
- [License](#license)

## Features

### Pipelines and jobs

- Browse account → project → pipeline → stage → job in the **Pipelines** view. Projects are sorted by their latest pipeline and refresh on their own, every 30 seconds by default.
- A merge request pipeline shows its merge request as `!<iid> <title>`, then the author, the pipeline number and its age, as in the Merge Requests view. Until the title has loaded, or when you can't see the project's merge requests, it shows `!<iid>`.
- Show only your own pipelines, or filter them by status: running or pending, or failed. Hide a project you don't need with right-click → **Hide Project**.
- See at a glance: a status bar summary such as `CI ⟳2 ✖1`, and a badge on the view icon with the number of failing branches.
- An account shows `token expires in <n>d` two weeks before its token expires.

### Job logs

- Open a job's log as an editor tab. ANSI codes, section markers and runner timestamps are stripped, so you can search a log like any file.
- GitLab sections become folding regions, and show up in Outline and breadcrumbs with their durations.
- The log of a running job refreshes every 3 seconds and follows the tail while you're scrolled to the bottom.

### Merge requests

- The **Merge Requests** view, below Pipelines, lists your open merge requests for each account in three groups: Review requested, Assigned to me and Created by me.
  - A row shows `!<iid> <title>`, then the author (except in Created by me), the project and when it was last updated.
  - Each group shows the 20 most recently updated. With more, the last node, "Showing the 20 most recent — see all in GitLab", opens the full list in your browser.
  - The view refreshes every `pollIntervalSeconds` while it is visible, and not while it is hidden or its window isn't focused.
- **A merge request overview in the editor**, one tab per merge request, titled `!<iid> <title>`. It is laid out like the merge request's page in GitLab:
  - the state (open, draft, merged or closed), the author, and source → target branch
  - the description. A long one is cut at about 320 px, with Show More and Show Less.
  - CI: the head pipeline and its jobs by stage. Click a job to open its log, as in the Pipelines view.
  - the merge status, as text: whether the merge request can be merged now, and if not, why
  - the 20 most recent commits
  - the 50 most recent comments, oldest first, and a box to add one
  - beside them: the assignees, the reviewers (with ✓ once they approve), labels and milestone

  While the tab is visible and the merge request is open, it refreshes every `pollIntervalSeconds`. A merged or closed merge request doesn't refresh on its own. With an `api` token the overview can also approve, merge and comment; see [Actions](#actions).
- **Open Merge Request** from a pipeline, a pasted URL, a URL in the terminal, or a `vscode://` link. See [Opening a merge request](#opening-a-merge-request).

### Actions

- **Retry Job**, **Cancel Job** and **Run Manual Job** on a job; **Retry Failed Jobs** and **Cancel Pipeline** on a pipeline.
- **Approve** (or **Revoke Approval**) and **Merge** in a merge request overview, under the merge status.
  - Approve shows when GitLab says you can approve the merge request, and Revoke Approval once you have.
  - Merge shows only when the merge status is "Ready to merge", and never on a draft. It uses the merge request's own settings for deleting the source branch and squashing the commits; the line under the button says which.
  - Both send the head commit the tab shows. If the source branch gets new commits after that, GitLab refuses and nothing is approved or merged. Check the new commits, then try again.
- **Comment** in a merge request overview: type in the box under the comments and click **Comment**, or press `Ctrl+Enter` (`Cmd+Enter` on macOS). GitLab treats it like a comment typed on its own page: markdown, mentions and quick actions such as `/merge` all work. What you type stays in the box while the tab refreshes or is hidden, and the box empties once the comment is posted.
- Every action asks you to confirm first. You can turn that off with `gitlabPipelines.confirmActions`, except for Merge, which always asks. A comment is posted when you click Comment, without a dialog; a comment with quick actions always asks first, because GitLab runs them.
- Actions need a token with the `api` scope and the Developer role or higher on the project. To approve, merge or comment, GitLab must also let you approve, merge into the target branch, or comment (a locked discussion allows only members). Accounts with a `read_api` token show no action buttons, and you can lock any account with **Toggle Read-only Mode**.

### Notifications

- A notification when a pipeline finishes. By default you're only told about your own pipelines that fail.
- With several VS Code windows open, only one window polls GitLab and notifies.

## Requirements

- VS Code 1.90 or later.
- A GitLab instance whose REST API (`/api/v4`) your machine can reach with a token alone. An instance behind a sign-in gateway that redirects API calls won't work; see [Troubleshooting](#troubleshooting).
- A personal access token for each account: `read_api` to watch, `api` to also retry, cancel and run jobs, and approve, merge and comment on merge requests.

## Install

Install it from the Visual Studio Marketplace. In VS Code, open the Extensions view (`Ctrl+Shift+X`, or `Cmd+Shift+X` on macOS), search for `danglebz.gitlab-pipelines-multi-instance` and click **Install**. Or, from a terminal:

```bash
code --install-extension danglebz.gitlab-pipelines-multi-instance
```

Then [add an account](#getting-started).

### Install from a .vsix

Every version is also attached as a `.vsix` file to its GitHub Release, for a machine that can't reach the Marketplace or to install an exact version.

1. Open the [latest release](https://github.com/danglebz/gitlab-pipelines-vscode/releases/latest), or another one on the [Releases page](https://github.com/danglebz/gitlab-pipelines-vscode/releases), and download `gitlab-pipelines-multi-instance-<version>.vsix` under Assets.
2. Install it, with the version number of the file you downloaded:

   ```bash
   code --install-extension gitlab-pipelines-multi-instance-<version>.vsix
   ```

   Or, in the Extensions view, open the **…** menu and choose **Install from VSIX…**.
3. Reload VS Code (**Developer: Reload Window**).

### Update

Installed from the Marketplace, the extension updates like your other extensions, unless you have turned off `extensions.autoUpdate`. A `.vsix` you installed by hand may not update on its own: install the newer `.vsix` the same way and reload. Your accounts stay either way. What changed in each version is in the changelog.

**Updating from an older ID.** Up to version 1.1.0 the extension was `danglebz.gitlab-pipelines-multi`, and before that `dabz.gitlab-pipelines-multi`. Its name was taken on the Marketplace, so from version 2.0.0 the extension ID is `danglebz.gitlab-pipelines-multi-instance`. VS Code keeps accounts and tokens per extension ID, so the new extension starts with none, and installing it doesn't remove the old one. Both register the same commands, so uninstall the old one first, reload VS Code, then add your accounts again (see Getting started below):

```bash
code --uninstall-extension danglebz.gitlab-pipelines-multi
code --uninstall-extension dabz.gitlab-pipelines-multi
```

You only need to do this once.

### Build from source

You need Node 24 (`nvm use` reads `.nvmrc`) and pnpm 10 (`corepack enable`). In a clone of the [source repository](https://github.com/danglebz/gitlab-pipelines-vscode):

```bash
pnpm install
pnpm package   # writes gitlab-pipelines-multi-instance-<version>.vsix
code --install-extension gitlab-pipelines-multi-instance-*.vsix
```

The glob matches every `.vsix` in the folder, so delete older ones first. `make install` does all three steps, and `make update` pulls the latest code, then builds and installs it. Reload VS Code afterwards.

## Getting started

1. Open the **GitLab Pipelines** view in the Activity Bar and click **Add Account**, or run **GitLab Pipelines: Add Account** from the Command Palette.
2. Enter the instance URL, for example `https://gitlab.example.com`. Instances installed under a sub-path work too.
3. Choose to create a token, and GitLab opens with the token name and scope already filled in. Or paste a token you already have.

   | Scope | What you can do |
   |---|---|
   | `read_api` | View pipelines, jobs, logs and merge requests |
   | `api` | View, retry, cancel and run manual jobs, and approve, merge and comment on merge requests (you also need the Developer role or higher on the project) |

   A `read_api` token is enough to view merge requests and their comments. Approve, merge and comment need `api`.

4. Pick a display name. Repeat for your other instances and accounts. Adding the same user on the same instance again replaces the token.

Your projects appear in the Pipelines view, and your merge requests in the Merge Requests view. Tokens are kept in VS Code's SecretStorage (the Keychain on macOS) and are never written to `settings.json`.

## Opening a merge request

Click a merge request in the Merge Requests view to open its overview. There are four other ways in.

**From a pipeline.** A pipeline that ran for a merge request is shown as `!510` (its merge request number). Click the **Open Merge Request** button on it, or right-click → **Open Merge Request**.

**From a pasted URL.** Run **GitLab Pipelines: Open Merge Request** from the Command Palette, or click its button in the Merge Requests view's title bar, and paste the merge request URL:

```text
https://gitlab.example.com/acme/api/-/merge_requests/510
```

- A URL that ends in `/diffs`, `/commits` or `#note_…`, or has a `?tab=…` query, opens the same overview.
- The account is chosen by the instance in the URL, including instances installed under a sub-path. If you have several accounts on that instance, you pick one.
- If no account matches, you're told so, with an **Add Account** button. That starts the normal Add Account flow with nothing filled in, and doesn't resume the open.
- The token is only sent to the instance of the account that matched.

**From the terminal.** A merge request URL in a terminal, such as the one `glab mr create` prints, opens its overview when you Ctrl+click it (Cmd+click on macOS). This works only for URLs of an instance you have an account on. Any other URL opens in the browser as usual. Like a link (below), it never offers Add Account. A link whose text differs from its URL, such as `!510` linking to the merge request, still opens in the browser, because the extension only sees the text.

**From a link.** The extension handles links in this format:

```text
vscode://danglebz.gitlab-pipelines-multi-instance/mr?url=<encoded merge request URL>
```

The `url` value is the merge request URL with every reserved character percent-encoded. The merge request above becomes:

```text
vscode://danglebz.gitlab-pipelines-multi-instance/mr?url=https%3A%2F%2Fgitlab.example.com%2Facme%2Fapi%2F-%2Fmerge_requests%2F510
```

Open it from a terminal (`open '<link>'` on macOS) or from any app that opens `vscode://` links, such as a browser page or a chat message. VS Code may ask you to confirm before it opens the link. It then behaves like a pasted URL, with two differences:

- A link for an instance that has no account only reports `No GitLab account for <host>`. It has no Add Account button, and a link can never start Add Account, so a link can't send you to a token prompt for a host of its choosing.
- A link whose path isn't `/mr`, or whose `url` is missing or isn't a merge request URL, shows "Could not open the link — not a merge request URL".

Opening the same merge request again, from any of these, shows the tab that is already open.

## Commands

Run these from the Command Palette. They are all under the category **GitLab Pipelines**.

| Command | What it does |
|---|---|
| Add Account | Adds an account: instance URL, token and display name |
| Remove Account | Removes an account and deletes its token from VS Code. It doesn't revoke the token in GitLab |
| Update Token | Replaces an account's token, for example after it expires |
| Toggle Read-only Mode | Locks an account so it shows no action buttons, or unlocks it |
| Refresh | Refreshes the Pipelines view now |
| Filter by Status | Shows all pipelines, only running and pending ones, or only failed ones |
| Show Only My Pipelines / Show Everyone's Pipelines | Switches between your pipelines and everyone's |
| Open Merge Request | Opens the overview of a merge request from its URL |
| Refresh Merge Requests | Refreshes the Merge Requests view now |
| Settings | Opens this extension's settings |
| Reload Log / Open Job in GitLab | In a job log: fetches it again, or opens the job in your browser |

Right-click an item in the views for the rest: **Open in GitLab**, **Open Job Log**, **Retry Job**, **Cancel Job**, **Run Manual Job**, **Retry Failed Jobs**, **Cancel Pipeline** and **Hide Project**.

## Settings

| Setting | Default | Description |
|---|---|---|
| `gitlabPipelines.pollIntervalSeconds` | `30` | How often to refresh pipelines and merge requests, in seconds (minimum 10) |
| `gitlabPipelines.maxProjectsPerAccount` | `15` | Projects shown per account, sorted by latest pipeline |
| `gitlabPipelines.pipelinesPerProject` | `3` | Recent pipelines shown per project |
| `gitlabPipelines.onlyMine` | `false` | Show only pipelines you triggered |
| `gitlabPipelines.statusFilter` | `all` | `all`, `active` (running or pending) or `failed` |
| `gitlabPipelines.excludeProjects` | `[]` | Project or namespace paths to hide; `*` is a wildcard |
| `gitlabPipelines.notifications` | `failed` | Notify when a pipeline finishes: `failed`, `all` or `off` |
| `gitlabPipelines.notifyOnlyMine` | `true` | Only notify about pipelines you triggered |
| `gitlabPipelines.confirmActions` | `true` | Ask before retry, cancel, running a manual job, approve or revoking an approval. Merge always asks |
| `gitlabPipelines.log.timestamps` | `false` | Show the time in front of log lines, when the runner provides it |
| `gitlabPipelines.log.refreshSeconds` | `3` | How often to fetch the log of a running job, in seconds |

For example, in `settings.json`:

```jsonc
{
  "gitlabPipelines.pollIntervalSeconds": 60,
  "gitlabPipelines.excludeProjects": ["acme/sandbox", "product/*-legacy"],
  "gitlabPipelines.notifications": "all"
}
```

`acme/sandbox` also hides every project in the `acme/sandbox` namespace.

## Privacy and security

- **Tokens** are kept in VS Code's SecretStorage, which is your operating system's credential store. They are never written to `settings.json` or to logs.
- **Network.** The extension talks only to the GitLab instances you add, through their REST API. There is no telemetry, and no other host is contacted.
- **Redirects.** A token is never sent to another host. The extension doesn't follow a redirect to another host or port, or from `https` to `http`, for any request.
- **Content from GitLab.** Job logs open as plain text, so nothing in a log runs. The merge request overview removes scripts, forms and images from descriptions, and loads nothing from outside the page.

How tokens, links and the overview are protected, and how to report a vulnerability privately, is in the [security policy](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/SECURITY.md).

## API usage

Each poll makes, per account, one call for the project list and one call per project that has pipelines (the list holds up to twice `maxProjectsPerAccount` projects, so at most 30 with the default settings).
Projects without pipelines, or without CI access, are skipped for 10–30 minutes or until they show new activity.
A shown project with merge request pipelines adds one call for the titles and authors of those merge requests, and only for the ones not asked about in the last 5 minutes.
Jobs are only fetched for pipelines you have expanded. Unfocused VS Code windows stop polling while another window is already doing it.

Merge requests add only GET requests, and only while you look at them:

- The Merge Requests view makes three list calls per account (20 merge requests each, one per group) when it becomes visible, then again every `pollIntervalSeconds` while it stays visible. It makes none while hidden.
- Each open overview makes these calls when it opens, on Refresh, and every `pollIntervalSeconds` while its tab is visible and the merge request is open: the merge request itself (asking GitLab to render the description as HTML), its 20 most recent commits, its approvals, and the jobs of its head pipeline (none when there is no pipeline).

## Troubleshooting

**`Token is invalid or expired (HTTP 401)`.** The token was revoked or has expired. Click the error, or run **GitLab Pipelines: Update Token**, and paste a new token.

**`Redirected to <host> — the token is not sent there; SSO or Cloudflare Access may be in the way`.** The instance redirects API calls to another host, usually a sign-in gateway. The extension won't follow, so your token isn't sent there. Ask for `/api/v4` to be reachable with a token alone, or, if the instance has moved, remove the account and add it again with the URL of the new host.

**`GitLab answered with a redirect — the action was not sent again`.** A retry, cancel, run, approve or merge got a 301, 302 or 303 redirect. Write actions follow only 307 and 308 redirects, so an action never runs twice. Check the account's instance URL.

**`TLS certificate of <host> was rejected`.** The instance uses a certificate your system doesn't trust, such as a self-signed one or one from a private CA. Add the CA to your system's trust store (Keychain Access on macOS). VS Code uses the system certificates, and there is no setting to skip the check.

**`Cannot resolve host <host> (DNS)`, `<host> refused the connection` or `<host> did not respond (timeout)`.** VS Code can't reach the instance. Check the URL, and your VPN if the instance is on a private network. Requests time out after 20 seconds.

**`Rate limited (HTTP 429)`.** The instance limits how many API calls you can make. Raise `gitlabPipelines.pollIntervalSeconds`, or lower `gitlabPipelines.maxProjectsPerAccount`.

**No action buttons on a job or pipeline.** The account's token has only the `read_api` scope, or the account is read-only. Run **Update Token** with an `api` token, or **Toggle Read-only Mode**. You also need the Developer role or higher on the project.

**No Approve or Merge button on a merge request.** The buttons need an `api` token on an account that isn't read-only, and a merge request that is open. Approve shows only when GitLab says you can approve: for example, the project may not let authors approve their own merge requests. Merge shows only when the merge status reads "Ready to merge". After a refresh fails, the overview shows no buttons until the next refresh works.

**No comment box on a merge request.** The box needs an `api` token on an account that isn't read-only. Run **Update Token** with an `api` token, or **Toggle Read-only Mode**.

**`Could not merge !<iid>: … the source branch has new commits since this tab loaded`.** GitLab answered 409: the source branch moved on after the tab loaded, so nothing was merged or approved. The tab refreshes; check the new commits, then try again.

**A project is missing.** Only the `maxProjectsPerAccount` projects with the most recent pipelines are shown. Check `excludeProjects`, **Show Only My Pipelines** and **Filter by Status** too. A project without pipelines, or without CI access, is skipped for 10–30 minutes, or until it shows new activity.

**No notification when a pipeline finishes.** By default you're only told about your own pipelines that fail. Set `gitlabPipelines.notifications` to `all`, or `gitlabPipelines.notifyOnlyMine` to `false`.

## Known limitations

- Downstream pipelines triggered through bridge jobs aren't shown yet. Child pipelines appear as their own entries, labelled `child`.
- Personal access tokens only, no OAuth. For instances behind SSO or Cloudflare Access, `/api/v4` must be reachable with a token alone.
- From a merge request overview you can approve, merge and comment, but not reply in a thread, rebase, close or set auto-merge, and there are no diffs.
- Comments show as the text that was typed: markdown isn't rendered. Only the 50 most recent show, with a link to the rest in GitLab, and GitLab's own notes ("merged", "added 2 commits") don't show.
- In a merge request description, images aren't loaded: each shows as an `Image: …` link that opens in your browser. A description over 256 KB, or with an extreme amount of markup, shows as plain text with a "see it in GitLab" link.
- A reviewer's ✓ comes from GitLab's approvals API. If an instance doesn't answer it, no ✓ is shown and there is no error.

## Support

- **Bugs and feature requests:** open an [issue on GitHub](https://github.com/danglebz/gitlab-pipelines-vscode/issues). Include the extension version, the VS Code version, your GitLab version and the steps to reproduce. Never include a token or a job log that contains secrets.
- **Security problems:** report them privately, as the [security policy](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/SECURITY.md) explains, never in a public issue.
- **What's new:** every version's changes are in the changelog, the Changelog tab of this page in VS Code.

## Development

The source code is on GitHub, at [danglebz/gitlab-pipelines-vscode](https://github.com/danglebz/gitlab-pipelines-vscode). How to build, test and release it, and a map of the code, are in the [contributing guide](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/CONTRIBUTING.md).

## License

[MIT](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/LICENSE.md). The license text also ships with the extension.

GitLab is a trademark of GitLab Inc. This extension is not affiliated with or endorsed by GitLab Inc.
