# Contributing

Developer notes for GitLab Pipelines for Multiple Instances. This file is not part of the extension package.
The rules about tokens and about which requests the extension may make are in `SECURITY.md`, under "Rules for contributors".

## The two READMEs

The project has two READMEs for two different readers (ADR 0011):

- `README.md` is the user guide. It ships in the `.vsix` and is the extension's Details page in VS Code and its page on the Marketplace. It is for someone who uses the extension, and the acceptance tests guard it: no relative links or images, no hosts other than github.com and example hosts, the affiliation notice above the first section, and the sections the specs require.
- `.github/README.md` is the repository's front page on GitHub, which shows it instead of `README.md`. It is for someone who finds the project on GitHub: what it is, how to install it, and how to contribute. It doesn't ship, so it may link to files in the repository.

A change users will notice goes in `README.md`. If it changes the overview, the install steps or the development steps, update `.github/README.md` too.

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

## Branches and pull requests

The project lives on GitHub, at [danglebz/gitlab-pipelines-vscode](https://github.com/danglebz/gitlab-pipelines-vscode) (ADR 0009 in `docs/adr/`). Work on a branch, push it, and open a pull request into `main`. CI runs on the pull request; merge it once the checks pass.

`main` is protected by a ruleset named `main` (Settings → Rules → Rulesets, ADR 0012):

- Changes reach `main` only through a pull request. Nobody pushes to it directly, and it can't be force-pushed or deleted.
- The `typecheck`, `lint`, `test`, `commitlint` and `package` checks must pass before a pull request can be merged. No approval is required, because the project has one maintainer.
- The release pull request from Release Please has no checks (see Commits and releases). A repository admin merges it with the ruleset bypass: tick **Merge without waiting for requirements to be met** on GitHub, or add `--admin` to the merge command below.

Commits are authored as `DABz <3079508+danglebz@users.noreply.github.com>`, a GitHub noreply address, so no personal address enters the history. Set it in your clone with `git config user.name` and `git config user.email`.

Merge a pull request with a merge commit, from the command line:

```bash
gh pr merge <number> --merge -A 3079508+danglebz@users.noreply.github.com -b ''
```

Add `--admin` for the release pull request. Both flags matter:

- `-A` makes the noreply address the author of the merge commit. Without it, GitHub uses the account's primary email, which then becomes public. Keep **Keep my email addresses private** on in the account's email settings; GitHub accepts the noreply address only while it is on.
- `-b ''` leaves the merge commit's body empty. GitHub's default body is the pull request title, and Release Please reads a `feat: …` or `fix: …` title there as a second change, so the changelog lists it twice (this happened in 1.1.0). The repository can't be set to leave it empty: every merge commit setting GitHub allows puts the title in the commit.

On GitHub's page, pick the noreply address under the merge button and clear the message box instead.

The repository is public, so everything on `main` is, not only the files in the `.vsix`. Keep internal hostnames, home paths and company names out of every file, not just the package.

## Commits and releases

Releases are made by [Release Please](https://github.com/googleapis/release-please) (ADR 0010). Don't edit `version` in `package.json` or `.release-please-manifest.json`, and don't add `CHANGELOG.md` entries by hand.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/): `<type>[(<scope>)][!]: <summary>`, for example `fix(tree): keep the selection after a refresh`. The type decides the next version and the changelog section:

| Commit | Release | Changelog section |
|---|---|---|
| `fix: …` | patch (1.0.0 → 1.0.1) | Fixed |
| `perf: …`, `revert: …` | patch | Changed |
| `feat: …` | minor (1.0.1 → 1.1.0) | Added |
| `feat!: …`, or a `BREAKING CHANGE:` footer | major (1.1.0 → 2.0.0) | ⚠ BREAKING CHANGES |
| `docs`, `build`, `ci`, `chore`, `refactor`, `test`, `style` | none | not listed |

The summary becomes a line in the changelog, so write it for the person who reads the changelog.

A release takes two steps:

1. When a commit that releases reaches `main`, the `release` job opens or updates the release pull request, `chore(main): release X.Y.Z`. It sets `version` in `package.json` and `.release-please-manifest.json` and adds the `CHANGELOG.md` entry. Each later commit that releases updates the same pull request. You can edit the changelog text in it before you merge.
2. Merge the release pull request when you want to ship. On that push the `release` job tags `vX.Y.Z`, creates the GitHub Release with the same notes, and attaches the `.vsix` built from that commit. Then the `publish` job sends the same `.vsix` to the VS Code Marketplace (ADR 0013).

The release pull request shows no checks: GitHub starts no workflow run for a pull request opened with `GITHUB_TOKEN`. Merging it runs the full CI on `main` before anything is released.

Pull `main` after a release before you start the next branch. To install a released version, download the `.vsix` from its entry on the [Releases page](https://github.com/danglebz/gitlab-pipelines-vscode/releases), or check out its tag and run `make install`.

## CI

GitHub Actions runs three workflows. `.github/workflows/ci.yml` builds, tests, releases and publishes; the steps its jobs share (pnpm, Node from `.nvmrc`, the dependency install) are in `.github/actions/setup/`. Two more look for security problems, and put what they find under Security → Code scanning:

- `codeql.yml` runs CodeQL on the TypeScript sources and on the workflows, on every pull request, on pushes to `main` and weekly. A pull request shows new alerts on its diff.
- `scorecard.yml` runs OpenSSF Scorecard on pushes to `main`, weekly and when branch protection changes. It publishes the score that the front page's badge shows, so the job must follow Scorecard's [workflow restrictions](https://github.com/ossf/scorecard-action#workflow-restrictions): no `run` steps and no other actions in it.

The jobs of `ci.yml`:

- `typecheck`, `lint` and `test` run on every push to a branch and on every pull request.
- `commitlint` runs on pull requests only and checks every commit of the pull request.
- `package` runs after those three pass. It builds the `.vsix` and keeps it as a workflow artifact for 30 days.
- `release` runs on pushes to `main`, after `typecheck`, `lint`, `test` and `package`. It runs Release Please (`release-please-config.json`), which opens or updates the release pull request, or, when that pull request has just been merged, tags the release, creates the GitHub Release and attaches the `.vsix` from the `package` job.
- `publish` runs only when `release` has just created a release. It publishes that `.vsix` to the VS Code Marketplace (see Publishing to the Marketplace).

The `release` job uses the built-in `GITHUB_TOKEN` with `contents`, `pull-requests` and `issues` write, so there is no secret to store or renew. Two things follow from that:

- The repository setting **Allow GitHub Actions to create and approve pull requests** (Settings → Actions → General → Workflow permissions) must be on, or Release Please can't open the release pull request.
- Actions never pushes to `main`, so the ruleset on `main` needs no exception for it. The release pull request has no checks, so an admin merges it with the ruleset bypass (see Branches and pull requests).

Third-party actions are pinned to a commit SHA, with the version in a comment. Update the SHA and the comment together.

### Publishing to the Marketplace

The extension is on the VS Code Marketplace as `danglebz.gitlab-pipelines-multi-instance` (ADR 0013). Only the `publish` job publishes it. Nobody runs `vsce login` or `vsce publish` by hand, and there is no `VSCE_PAT`.

The job uses Trusted Publishing. It runs `vsce publish --oidc`, which swaps the job's GitHub OIDC token for a Marketplace credential that lasts 15 minutes. The Marketplace accepts the token only from a job that matches the Trusted Publishing policy on the `danglebz` publisher:

| Field | Value |
|---|---|
| Repository owner | `danglebz` |
| Repository | `gitlab-pipelines-vscode` |
| Workflow | `ci.yml` |
| Environment | `marketplace` |

The `marketplace` environment (Settings → Environments) accepts deployments from `main` only. If you rename the repository, `ci.yml` or the environment, change the policy on the Marketplace's publisher management page at the same time.

If the `publish` job fails, the tag and the GitHub Release are already there. Fix the cause, then use **Re-run failed jobs** on the run. `--skip-duplicate` makes a re-run harmless once the version is up. The `.vsix` is a workflow artifact for 30 days. After that, the job can't be re-run, and the next release carries the change.

## Dependencies

Dependabot (`.github/dependabot.yml`) opens pull requests every Monday:

- one for the minor and patch updates of the npm dependencies, and one for each major update
- one for the GitHub Actions, in the workflows and in `.github/actions/setup/`, with each SHA and its version comment updated together

It only proposes versions that have been out for 14 days, the same rule as for pinning an action by hand. Security updates don't wait. CI runs on these pull requests like on any other; merge them once the checks pass.

Its commits are `build(deps)`, `build(deps-dev)` or `ci(deps)`, so they release nothing. That is right for build tools, but `sanitize-html` and its dependencies are bundled into `dist/extension.js` and reach users. When a Dependabot pull request updates one of them, squash-merge it with a title such as `fix(deps): update sanitize-html to 2.19.0`, so that Release Please releases it.

Dependabot never updates two dependencies:

- `@types/vscode` stays at the lowest VS Code version that `engines.vscode` accepts (1.90.0). vsce refuses a newer one, and it would let the code use APIs that VS Code 1.90 doesn't have. Raise both together, by hand.
- `@types/node` gets no major updates, because `engines.node` still accepts Node 22.

`package.json` has one `pnpm.overrides` entry. It moves the `minimatch` that `@vscode/vsce` uses to `^11.0.8`, because vsce 4.1.1 still asks for a minimatch 10 with two advisories (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4). Remove it once vsce depends on minimatch 11 itself.
