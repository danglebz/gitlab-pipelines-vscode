<!--
  This is the repository's front page on GitHub (GitHub shows .github/README.md instead of README.md).
  The extension's user guide, which ships in the .vsix as its Details page, is README.md at the root. See ADR 0011.
-->

<div align="center">

<img src="https://raw.githubusercontent.com/danglebz/gitlab-pipelines-vscode/main/media/icon.png" alt="" width="112" height="112">

# GitLab Pipelines for Multiple Instances

**A VS Code extension that puts the CI pipelines, job logs and merge requests of all your self-hosted GitLab instances in one sidebar.**

[![CI](https://img.shields.io/github/actions/workflow/status/danglebz/gitlab-pipelines-vscode/ci.yml?branch=main&label=CI&logo=github)](https://github.com/danglebz/gitlab-pipelines-vscode/actions/workflows/ci.yml)
[![CodeQL](https://img.shields.io/github/actions/workflow/status/danglebz/gitlab-pipelines-vscode/codeql.yml?branch=main&label=CodeQL&logo=github)](https://github.com/danglebz/gitlab-pipelines-vscode/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://img.shields.io/ossf-scorecard/github.com/danglebz/gitlab-pipelines-vscode?label=openssf%20scorecard)](https://scorecard.dev/viewer/?uri=github.com/danglebz/gitlab-pipelines-vscode)

[![Latest release](https://img.shields.io/github/v/release/danglebz/gitlab-pipelines-vscode?sort=semver&label=release)](https://github.com/danglebz/gitlab-pipelines-vscode/releases/latest)
[![VS Code](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fdanglebz%2Fgitlab-pipelines-vscode%2Fmain%2Fpackage.json&query=%24.engines.vscode&label=VS%20Code&color=007ACC)](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/README.md#requirements)
[![Conventional Commits](https://img.shields.io/badge/Conventional%20Commits-1.0.0-FE5196?logo=conventionalcommits&logoColor=white)](https://www.conventionalcommits.org/en/v1.0.0/)
[![License](https://img.shields.io/github/license/danglebz/gitlab-pipelines-vscode)](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/LICENSE.md)

[Install](#install) · [User guide](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/README.md) · [Changelog](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/CHANGELOG.md) · [Report a bug](https://github.com/danglebz/gitlab-pipelines-vscode/issues/new) · [Security](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/SECURITY.md)

<sub>Not affiliated with or endorsed by GitLab Inc.</sub>

</div>

## Why

If you work with more than one GitLab instance, say your company's, a client's and your own, you usually keep a browser tab open for each and check them one by one. This extension watches all of them from VS Code:

- **Pipelines across every account.** Browse account → project → pipeline → stage → job. Projects are sorted by their latest pipeline and refresh on their own.
- **Job logs as editor tabs.** Logs are cleaned up so you can search them, GitLab sections fold and show up in Outline, and a running job's log follows the tail.
- **Merge requests.** Review requested, Assigned to me and Created by me, for every account, plus an overview tab laid out like GitLab's page, with the description, CI, merge status, commits, comments, reviewers and approvals, where you can approve, merge and comment.
- **Retry, cancel and run manual jobs, approve, merge and comment.** Only with an `api` token, and only after you confirm, unless you turn confirmation off. Merge always asks; a comment is posted when you send it.
- **Notifications and a status bar summary.** You're told when your pipelines fail, and `CI ⟳2 ✖1` shows the state at a glance.
- **Secure by design.** Tokens live in the operating system's credential store and are sent only to their own instance. No telemetry.

**How it differs from GitLab Workflow.** The official GitLab Workflow extension is built around the repository you have open: its branch, its merge request, its pipeline. This extension is built around you: every project you work on, on every instance you add, whatever you have open. The two don't conflict, and you can use both.

## Install

You need VS Code 1.90 or later, and a GitLab instance whose REST API your machine can reach with a personal access token.

Install it from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=danglebz.gitlab-pipelines-multi-instance): search for `danglebz.gitlab-pipelines-multi-instance` in VS Code's Extensions view, or run

```bash
code --install-extension danglebz.gitlab-pipelines-multi-instance
```

Every version is also attached to its [GitHub Release](https://github.com/danglebz/gitlab-pipelines-vscode/releases) as a `.vsix`, for a machine that can't reach the Marketplace. Download `gitlab-pipelines-multi-instance-<version>.vsix`, then run `code --install-extension gitlab-pipelines-multi-instance-<version>.vsix`, or choose **Install from VSIX…** in the **…** menu of the Extensions view.

If you used it under an older ID, `danglebz.gitlab-pipelines-multi` (up to 1.1.0) or `dabz.gitlab-pipelines-multi`, read [Updating from an older ID](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/README.md#update) first.

To build it from source instead, see [Development](#development).

## Quick start

1. Open the **GitLab Pipelines** view in the Activity Bar and click **Add Account**.
2. Enter your instance URL, for example `https://gitlab.example.com`.
3. Let the extension open GitLab's token page with the name and scope filled in, or paste a token you have. `read_api` is enough to watch; `api` also lets you retry, cancel and run jobs, and approve, merge and comment on merge requests.

Your projects appear in the Pipelines view and your merge requests in the Merge Requests view. Add as many instances and accounts as you need.

## Documentation

| Topic | Where |
|---|---|
| Features, commands, settings, troubleshooting and limitations | [User guide](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/README.md), the same page VS Code shows as the extension's Details page |
| How tokens, links and content from GitLab are protected | [Security policy](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/SECURITY.md) |
| What changed in each version | [Changelog](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/CHANGELOG.md) and [Releases](https://github.com/danglebz/gitlab-pipelines-vscode/releases) |
| Building, testing, commits and releases | [Contributing guide](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/CONTRIBUTING.md) |
| Why things are the way they are | [Architecture decision records](https://github.com/danglebz/gitlab-pipelines-vscode/tree/main/docs/adr) |
| Feature specifications | [Specs](https://github.com/danglebz/gitlab-pipelines-vscode/tree/main/docs/specs) |

## Development

The extension is written in strict TypeScript, bundled with esbuild and tested with Node's built-in test runner. You need Node 24 and pnpm 10.

```bash
git clone https://github.com/danglebz/gitlab-pipelines-vscode.git
cd gitlab-pipelines-vscode
nvm use && corepack enable   # Node 24 from .nvmrc, pnpm from package.json
pnpm install
pnpm watch                   # then press F5 in VS Code to start an Extension Development Host
pnpm check                   # typecheck, lint and test
make install                 # build the .vsix and install it into your VS Code
```

```text
src/          extension code; the entry point is src/extension.ts
test/         unit and acceptance tests (node:test)
scripts/      smoke.ts, a GET-only check against a real GitLab instance
media/        icons
docs/adr/     architecture decision records
docs/specs/   feature specifications
```

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/), and CI checks every commit of a pull request. Read the [contributing guide](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/CONTRIBUTING.md) before you open one: it covers the code layout, the rules about tokens and network requests, and how releases work.

## Releases

Versions follow [Semantic Versioning](https://semver.org/). [Release Please](https://github.com/googleapis/release-please) reads the Conventional Commits on `main` and keeps a release pull request open with the next version and its changelog. Merging that pull request tags `vX.Y.Z`, publishes a [GitHub Release](https://github.com/danglebz/gitlab-pipelines-vscode/releases) with the `.vsix` attached, and publishes the same `.vsix` to the Visual Studio Marketplace through [Trusted Publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension), so no access token is stored anywhere.

## Security

Please don't report a vulnerability in a public issue. Use **Report a vulnerability** on the [Security tab](https://github.com/danglebz/gitlab-pipelines-vscode/security) instead, which only the maintainers can see. What is in scope, and how the extension handles tokens and data, is in the [security policy](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/SECURITY.md).

## License

[MIT](https://github.com/danglebz/gitlab-pipelines-vscode/blob/main/LICENSE.md).

GitLab is a trademark of GitLab Inc. This project is not affiliated with or endorsed by GitLab Inc.
