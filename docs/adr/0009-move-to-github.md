# 0009. GitHub is the project's home

## Status

Accepted, 2026-12-03. Supersedes the hosting parts of [0004](0004-automatic-versions-with-semantic-release.md) (the `release` job on GitLab CI, the `GITLAB_TOKEN` variable, the GitLab Release and Package Registry) and the premise of [0008](0008-public-home-on-github.md) that GitLab stays the origin and the GitHub repository is a copy synced by hand. The rest of both stands. Its choice to keep semantic-release is superseded by [0010](0010-releases-with-release-please.md) on 2026-12-03.

## Context

ADR 0008 (2026-12-02) made a public GitHub copy the extension's public home, and pointed `repository`, `bugs` and `homepage` in `package.json` at it. GitLab stayed the origin, with CI and the release job. The copy had a rewritten history (noreply addresses, neutral names), so it could not take pushes from the working repository, and a script in one maintainer's clone synced it after each merge.

That setup broke the first time it ran. When the branch that carried ADR 0008 reached GitLab's `main`, the `release` job failed. `release.config.mjs` sets no `repositoryUrl`, so semantic-release took the repository from `repository` in `package.json`, which now named GitHub, and tried to push the release commit there with the GitLab project's token.

Setting `repositoryUrl` would have fixed that one failure. It would not have fixed the shape of the setup: two repositories with different commit IDs, a hand-run sync that only one clone can do, issues on one side and CI on the other.

On 2026-12-03 the project owner decided to stop using GitLab for this project and to delete the GitLab project. The latest GitLab `main` was synced to the GitHub repository once more, and the local clone's `origin` now points there. The cleaned history, 59 commits all authored as `DABz <3079508+danglebz@users.noreply.github.com>`, is the only history there is.

## Decision

The GitHub repository `danglebz/gitlab-pipelines-vscode` is the project's home: source, issues, CI and releases.

- Work goes through branches and pull requests on GitHub, into `main`.
- CI is GitHub Actions, with the workflows in `.github/workflows/`. The jobs are `typecheck`, `lint`, `test` and `commitlint` (on pull requests), `package` (keeps the `.vsix` as an artifact) and `release` (on `main`). `.gitlab-ci.yml` is removed.
- Versions stay automatic as in 0004: semantic-release, Conventional Commits, the same bump rules and the same changelog format. Only where the result is published changes: `@semantic-release/github` replaces `@semantic-release/gitlab`, so a release is a GitHub Release with the `.vsix` attached.
- Commits, including the release commit, are authored as `DABz <3079508+danglebz@users.noreply.github.com>`, the identity of the cleaned history.
- The sync script, and the rule never to push the working repository to GitHub, are retired. `origin` is the GitHub repository and pushes are ordinary.
- Users download the `.vsix` from the [Releases page](https://github.com/danglebz/gitlab-pipelines-vscode/releases).
- The tag `v0.2.5` is kept as the starting point. A `feat!:` commit lies between it and `main` (the extension ID change, ADR 0007), so the first release on GitHub is `1.0.0`.

Alternatives considered:

- Keep GitLab as the origin and set `repositoryUrl` in `release.config.mjs`: repairs the failed job and leaves the two-repository setup, the manual sync and the rewritten-history problem of 0008 as they were.
- Keep the GitLab project, read-only: its history still has the internal names and addresses that the rewrite removed, so it would stay a place where they can be found.
- Move to GitHub and replace semantic-release with release-please, which is built around GitHub pull requests (0004 passed over it for that reason): the release rules and the changelog format that the tests check would change for no gain. Only the publishing plugin needs to.

## Consequences

- What lived only in the GitLab project goes when it is deleted: pipeline artifacts, the Package Registry, GitLab Releases, issues, merge request discussions and CI/CD variables such as `GITLAB_TOKEN`. Only the repository's history moves. `v0.2.5` is the only tag, so older versions have no tag to rebuild from, and a `v0.2.5` `.vsix` is rebuilt from its tag with `pnpm package`.
- Commit IDs on GitHub are not the ones GitLab had. A reference to a GitLab commit, merge request or pipeline no longer resolves. `docs/postmortems/2026-11-23-auto-devops-code-quality.md` has such references (`MR !1`, commit IDs, a pipeline number). They are left as a record of what happened at the time.
- "Pull request" now names a change to this repository. "Merge request" stays the domain term for what the extension shows, as in `GLOSSARY.md`.
- GitHub is public, so everything on `main` is public. ADR 0008's rule stands: no internal hostnames, home paths or company names in any file. The sync script that stopped when it found internal words is gone, so only the writers and the tests catch a slip. The acceptance tests used to look for the origin remote's host in the package, which only means something while `origin` is the internal host. They now check an allowlist instead: every host a packaged file names must be `github.com`, a host reserved for examples, or one listed with its reason in `test/package.acceptance.test.ts`.
- The `GITLAB_TOKEN` access token, which had to be renewed every year, is no longer needed. The `release` job uses the workflow's built-in `GITHUB_TOKEN` with `contents: write`, so there is no secret to store. In return, `main` must accept pushes from GitHub Actions: a branch protection rule or ruleset on `main` has to let Actions bypass it, or the release commit and the tag can't be pushed. `main` has neither today.
- The GitLab SAST and secret detection jobs have no counterpart in the workflow. GitHub secret scanning and push protection are on for the repository and cover secrets. Nothing runs static analysis of the code in CI now.
- The Security page of the GitHub repository is the only place to report a vulnerability privately. `SECURITY.md` no longer offers a GitLab confidential issue.
- Instances of GitLab that the extension talks to are not affected. Only where this project lives changes.
