# Contributing

Developer notes for GitLab Pipelines (Multi-Instance). This file is not part of the extension package; the user guide is `README.md`.
The rules about tokens and about which requests the extension may make are in `SECURITY.md`, under "Rules for contributors".

## Development

You need Node 24 (`nvm use` reads `.nvmrc`) and pnpm 10 (`corepack enable`).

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

To try a change in your own VS Code, run `make install`: it builds the `.vsix` and installs it. Reload VS Code afterwards.

## Code layout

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

## Commits and releases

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

## CI

`.gitlab-ci.yml` runs `typecheck`, `lint`, `test`, `commitlint` (branches only), SAST and secret detection in parallel, then `package`, which keeps the `.vsix` as an artifact for 30 days. On `main`, `release` runs last.

## Public copy on GitHub

The extension's public home is the GitHub copy [danglebz/gitlab-pipelines-vscode](https://github.com/danglebz/gitlab-pipelines-vscode) (ADR 0008 in `docs/adr/`). Development, CI and releases stay on GitLab. The copy has `main` and its tags only, with a rewritten history, so never push the working repository to GitHub and don't add a GitHub remote to push to by hand.

After a merge, once the release commit is pulled, the maintainer syncs it from their clone with `.git/github-sync/sync.sh`. The script rewrites a copy of `main`, stops if the copy still contains internal names, and pushes `main` and the tags. `--dry-run` rewrites and verifies without pushing; `--check` also runs `pnpm check` in the rewritten copy.

Everything on `main` is public after a sync, not only the files in the `.vsix`. Keep internal hostnames, home paths and company names out of every file, not just the package.
