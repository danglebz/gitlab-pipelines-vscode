# GitLab Pipelines (Multi-Instance)

A VS Code extension that shows pipelines and jobs from **several self-hosted GitLab instances and accounts in one view**.
It isn't tied to the repo you have open, unlike the official GitLab Workflow extension, which only shows the current repo's branch. The two can be used side by side.

Not affiliated with or endorsed by GitLab Inc.

Questions and feedback: use the Q & A tab on this Marketplace page.

## Features

- **One dashboard for every account**: account → project → pipeline → stage → job, with projects sorted by their latest pipeline and refreshed automatically.
- **Job logs in the editor**: ANSI codes, section markers and runner timestamps are stripped, so you can search a log like any file.
  - GitLab sections become folding regions and show up in Outline / breadcrumbs with their durations.
  - Logs of running jobs refresh every 3 seconds and follow the tail while you're scrolled to the bottom.
- **Retry / Cancel / Run manual job**, for jobs and whole pipelines. You're asked to confirm first; turn that off in settings.
- **Notifications when a pipeline finishes.** By default you're only told about your own pipelines that fail. With several VS Code windows open, only one window notifies.
- **Per-account read-only mode.** Accounts with a `read_api` token have no action buttons. You can also lock any account with "Toggle Read-only Mode".
- A status bar summary such as `CI ⟳2 ✖1`, plus a badge on the view icon with the number of failing branches.
- Filters: mine only, by status (running, failed). Hide projects you don't care about with right-click → Hide Project.

## Install

### From the Marketplace

In VS Code, open the Extensions view, search for "GitLab Pipelines (Multi-Instance)" and click **Install**. Or install it from a terminal:

```bash
code --install-extension dabz.gitlab-pipelines-multi
```

### From a local build (.vsix)

Use this if you built the extension yourself.

```bash
pnpm install
pnpm package   # writes gitlab-pipelines-multi-<version>.vsix
code --install-extension gitlab-pipelines-multi-*.vsix
```

The glob matches every .vsix in this folder, so delete older ones first.

## Adding an account

1. Open the **GitLab Pipelines** view in the Activity Bar and click **Add Account**, or run `GitLab Pipelines: Add Account` from the Command Palette.
2. Enter the instance URL, e.g. `https://gitlab.example.com`. Instances installed under a sub-path work too.
3. Choose to create a token, and GitLab opens with the token name and scope already filled in. Or paste a token you already have.

   | scope | what you get |
   |---|---|
   | `read_api` | View pipelines / jobs / logs only |
   | `api` | View, plus retry / cancel / run manual jobs (you also need Developer or higher on the project) |

4. Pick a display name, then repeat for your other instances. Adding the same user on the same instance again replaces the token.

Tokens are kept in VS Code's SecretStorage (the Keychain on macOS) and are never written to settings.json.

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

## Limitations

- Downstream pipelines triggered through bridge jobs aren't shown yet. Child pipelines appear as their own entries, labelled `child`.
- Personal Access Tokens only (no OAuth). For instances behind SSO / Cloudflare Access, `/api/v4` must be reachable with a token alone.
- For self-signed TLS certificates, add the CA to the system Keychain; VS Code uses the system certificates.

## Development (maintainers)

```bash
pnpm install
pnpm watch        # then press F5 in VS Code to start an Extension Development Host
pnpm typecheck
pnpm test         # unit tests, plus Marketplace acceptance tests (package contents, manifest, docs)
GITLAB_URL=https://gitlab.example.com GITLAB_TOKEN=glpat-… pnpm smoke   # client check against a real instance (GET only)
```

Code layout:

- `src/gitlab.ts`: REST client (plain fetch, no `vscode` import)
- `src/logFormat.ts`: turns a raw trace into text lines and sections
- `src/dashboard.ts`: polls every account, caches, detects pipelines that just finished
- `src/tree.ts`: the view's TreeDataProvider
- `src/jobLog.ts`: `gitlab-job://` virtual documents with folding, outline and live refresh
- `src/accounts.ts`: account metadata in globalState; tokens in SecretStorage
- `src/notifier.ts`, `src/leader.ts`: notifications, and picking which window polls

### Publishing

Before the first release:

1. Create the publisher `dabz` on the [Visual Studio Marketplace publisher management page](https://marketplace.visualstudio.com/manage).
2. Create an Azure DevOps Personal Access Token (organization: all accessible organizations) at [dev.azure.com](https://dev.azure.com): User settings › Personal access tokens › New Token › Show all scopes › Marketplace › Manage. When you create it, choose the shortest expiry. Skip this step if you publish with Microsoft Entra ID (see below).

For each release:

If you revoked your PAT, create a new one as in step 2 above.

1. Bump `version` in `package.json` and add a matching entry at the top of `CHANGELOG.md`.
2. Run the publish script. Paste the token when the shell waits for input (nothing is shown as you type), then press Enter. If you use `vsce login`, skip the `read` command and run `pnpm run marketplace:publish` on its own, because the command below waits for input.

   ```bash
   (read -rs VSCE_PAT && [ -n "$VSCE_PAT" ] && export VSCE_PAT && pnpm run marketplace:publish)
   ```

   `read -rs` reads the token without echoing it, so it stays out of your shell history. The parentheses run the command in a subshell, so the token is gone when it ends, even after Ctrl-C. An empty input stops it before vsce can ask for a token and store it. Never put `VSCE_PAT` in a shell startup file. Revoke the PAT after publishing.

The script first runs `pnpm run package`, which makes a production build and writes `gitlab-pipelines-multi-<version>.vsix`. It then publishes exactly that file, so a leftover `.vsix` from an older version is never uploaded. It takes the token from `VSCE_PAT` (or from the store that `vsce login` manages). Never write the token into a file, and never pass it with `--pat`.

If the PAT route has stopped working:

Sign in with `az login` as the account that owns the publisher, and make sure `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and `AZURE_CLIENT_SECRET` are not set, so vsce uses that sign-in. Then publish with Microsoft Entra ID instead of a PAT:

```bash
pnpm run package && env -u VSCE_PAT pnpm exec vsce publish --azure-credential --packagePath "gitlab-pipelines-multi-$(node -p 'require("./package.json").version').vsix"
```

Note, checked on 2026-11-23: publishing with a PAT needs a *global* Azure DevOps PAT. That is the "All accessible organizations" setting in step 2 of "Before the first release". Azure DevOps is retiring global PATs. The [VS Code publishing docs](https://code.visualstudio.com/api/working-with-extensions/publishing-extension) give December 1, 2026. The Azure DevOps blog says the retirement was postponed to January 27, 2027.
