# 0012. Dependabot and a protected `main`

## Status

Accepted, 2026-12-03.

## Context

The first OpenSSF Scorecard run (ADR 0010 added the workflow) scored the repository 5 out of 10 and pointed at three gaps:

- **Vulnerabilities.** `minimatch` 10.2.6 had two moderate advisories (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4). `@vscode/vsce` pulls it in, and the fix is only in minimatch 11.0.8, while vsce 4.1.1, the latest, still asks for `^10.2.6`.
- **Dependency-Update-Tool.** Nothing proposed updates. Dependencies and pinned actions moved only when someone remembered.
- **Branch-Protection.** Anyone with write access could push to `main`, force-push it or delete it, and a pull request could be merged with failing checks.

The project has one maintainer, and its releases come from a Release Please pull request that GitHub runs no checks on, because `GITHUB_TOKEN` opens it.

## Decision

**minimatch.** `package.json` gets a pnpm override, `"@vscode/vsce>minimatch": "^11.0.8"`, which moves only vsce's copy. vsce calls just `minimatch(path, pattern, { dot: true })`, which 11.x keeps, and the packaged file list is unchanged. minimatch is a build tool here: it is not in the `.vsix`.

**Dependabot** (`.github/dependabot.yml`) opens pull requests every Monday for the npm dependencies and for the pinned actions, including the shared setup action:

- Minor and patch npm updates come grouped, and each major update comes on its own. All actions come in one group.
- A 14-day cooldown, the same rule `CONTRIBUTING.md` sets for pinning an action by hand. Security updates ignore it.
- Commits are `build(deps)`, `build(deps-dev)` or `ci(deps)`, so they release nothing. commitlint skips Dependabot's commits, since Dependabot writes their bodies itself.
- `@types/vscode` is never updated, because it must match `engines.vscode`. `@types/node` gets no major updates while `engines.node` accepts Node 22.
- Dependabot alerts and Dependabot security updates are turned on in the repository settings.

**A ruleset named `main`** on the default branch:

| Rule | Setting |
|---|---|
| Restrict deletions | on |
| Block force pushes | on |
| Require a pull request before merging | on, 0 approvals, all merge methods |
| Require status checks to pass | `typecheck`, `lint`, `test`, `commitlint`, `package`, from GitHub Actions; the branch need not be up to date |
| Bypass list | Repository admin, for pull requests only |

Alternatives considered:

- Renovate instead of Dependabot: more options, but it is another app to install and configure, and Dependabot is built into GitHub and already does what this project needs.
- Require one approval: with one maintainer, every pull request would need the bypass, so the rule would protect nothing.
- No required checks, to keep the release pull request simple: then a pull request with failing checks could be merged by accident, which is what the ruleset is for.
- Wait for vsce to move to minimatch 11: the advisories would stay open for an unknown time.

## Consequences

- Expect a few Dependabot pull requests a week. CI runs on them as on any other pull request.
- `sanitize-html` and its dependencies are bundled into `dist/extension.js`, so an update to them reaches users. Dependabot's `build(deps-dev)` commit wouldn't release it. Squash-merge such a pull request with a `fix(deps): …` title, so that Release Please does.
- The release pull request has no checks, so a repository admin merges it with the bypass (`gh pr merge <number> --merge --admin`). Merging still runs the full CI on `main` before anything is released.
- Nobody can push straight to `main` any more, not even an admin. Every change, including a one-line fix, goes through a pull request.
- The ruleset lives in the repository settings, not in a file. If it is ever lost, recreate it from the table above.
- Remove the minimatch override once vsce depends on minimatch 11 itself.
