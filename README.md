# GitLab Pipelines (Multi-Instance)

A VS Code extension that shows pipelines and jobs from **several self-hosted GitLab instances and accounts in one view**.
It isn't tied to the repo you have open, unlike the official GitLab Workflow extension, which only shows the current repo's branch. The two can be used side by side.

Not affiliated with or endorsed by GitLab Inc.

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

- `src/gitlab.ts`: REST client (plain fetch, no `vscode` import)
- `src/logFormat.ts`: turns a raw trace into text lines and sections
- `src/dashboard.ts`: polls every account, caches, detects pipelines that just finished
- `src/tree.ts`: the view's TreeDataProvider
- `src/jobLog.ts`: `gitlab-job://` virtual documents with folding, outline and live refresh
- `src/accounts.ts`: account metadata in globalState; tokens in SecretStorage
- `src/notifier.ts`, `src/leader.ts`: notifications, and picking which window polls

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
