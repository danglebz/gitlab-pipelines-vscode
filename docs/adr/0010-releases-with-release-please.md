# 0010. Releases with Release Please

## Status

Accepted, 2026-12-03. Supersedes the release tool and flow of [0004](0004-automatic-versions-with-semantic-release.md) (semantic-release, `release.config.mjs`, the release commit pushed straight to `main`, the `## <semver> - <YYYY-MM-DD>` heading) and the choice in [0009](0009-move-to-github.md) to keep semantic-release. These parts stand: Conventional Commits, the `commitlint` job, the bump rules, the `vX.Y.Z` tags, and a GitHub Release with the `.vsix` attached. Extended by [0013](0013-marketplace-with-trusted-publishing.md): after a release, the `publish` job sends the same `.vsix` to the VS Code Marketplace.

## Context

Since 0004, semantic-release has released on every push to `main` that carries a `fix`, `feat` or breaking change. It writes the changelog entry, sets the version, pushes a `chore(release): X.Y.Z [skip ci]` commit to `main` and publishes the GitHub Release in one step. Nobody sees the version or the notes before they are public, and the job has to push to `main` itself, so `main` cannot get a branch protection rule unless GitHub Actions may bypass it.

0009 moved the project to GitHub. It passed over Release Please at the time because the changelog format that the tests check would change. Now that the project lives on GitHub for good, the owner wants the release flow that is usual for GitHub projects: a release pull request to review, then a release when it is merged.

## Decision

Release Please (`googleapis/release-please-action`, pinned to a commit SHA) runs in the `release` job of `.github/workflows/ci.yml` on every push to `main`, after `typecheck`, `lint`, `test` and `package` pass. It reads `release-please-config.json` and `.release-please-manifest.json`.

- A `feat`, `fix`, `perf`, `revert` or breaking change since the last tag opens or updates one release pull request, `chore(main): release X.Y.Z`. It sets `version` in `package.json` and in the manifest, and adds the `CHANGELOG.md` entry. `docs`, `build`, `ci`, `chore`, `refactor`, `test` and `style` release nothing, as before.
- Merging the release pull request is the release. On that push, the job tags `vX.Y.Z`, creates the GitHub Release with the same notes, and attaches the `.vsix` that the `package` job built from the release commit in the same run. The job fails if that `.vsix` is not named after the new version.
- The bump rules don't change: from 1.0.0 on, `fix` (and `perf`, `revert`) makes a patch, `feat` a minor, `!` or `BREAKING CHANGE:` a major.
- Section names stay Keep a Changelog's: Added (`feat`), Fixed (`fix`), Changed (`perf`, `revert`), plus Release Please's "⚠ BREAKING CHANGES".
- The job uses the built-in `GITHUB_TOKEN` with `contents`, `pull-requests` and `issues` write. There is still no secret to store.
- The manifest starts at `1.0.0`, the last version semantic-release released, and Release Please finds the `v1.0.0` GitHub Release as its starting point.
- `test/release.acceptance.test.ts` checks the configuration and the release job. The AC-8 test in `test/package.acceptance.test.ts` accepts both heading formats.

Alternatives considered:

- Keep semantic-release: no change, but no review step before a release, and `main` stays open to pushes from Actions.
- Release Please with a personal access token or a GitHub App token: CI would run on the release pull request, but there would be a secret to store and renew. Not worth it while nothing but the version and the changelog changes in that pull request.
- Changesets: needs a changeset file in every pull request, on top of the Conventional Commits that are already checked.

## Consequences

- A release is no longer immediate. Changes wait in the release pull request until someone merges it, so merge it when you want users to get them. You can edit the changelog text in that pull request before merging.
- The changelog heading changes for new entries: `## [X.Y.Z](https://github.com/danglebz/gitlab-pipelines-vscode/compare/vA.B.C...vX.Y.Z) (YYYY-MM-DD)`, with links to the commits. The links name only github.com, which the package's host allowlist already accepts, so the CHANGELOG in the `.vsix` stays clean. Entries up to 1.0.0 keep their old format. Release Please writes the date of the release pull request, not the local date the old job used.
- The repository setting "Allow GitHub Actions to create and approve pull requests" (Settings → Actions → General) must be on. Without it, the job fails when it tries to open the release pull request.
- A pull request opened with `GITHUB_TOKEN` starts no workflow run, so the release pull request shows no checks. It only changes `package.json`, the manifest and `CHANGELOG.md`, and merging it runs the full CI on `main` before anything is released. A ruleset that requires checks on `main` would have to allow for this.
- Actions no longer pushes to `main`. Release Please commits to its own branch, `release-please--branches--main`, through the GitHub API, so those commits are authored by `github-actions[bot]`, not by `DABz`. Neither identity is a personal or company address.
- semantic-release, its plugins and `release.config.mjs` are gone, with about 250 packages from the lockfile.
