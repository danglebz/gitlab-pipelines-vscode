# 0004. Automatic versions with semantic-release

## Status

Accepted, 2026-11-25. Supersedes [0003](0003-one-version-per-feature-branch.md). The release mechanics are superseded by [0009](0009-move-to-github.md) on 2026-12-03: the `release` job now runs on GitHub Actions, authenticates with GitHub instead of the `GITLAB_TOKEN` variable, and publishes a GitHub Release with the `.vsix` attached, not a GitLab Release with the Package Registry. The rest stands: semantic-release, Conventional Commits, the bump rules and the changelog format. On 2026-12-03 [0010](0010-releases-with-release-please.md) replaces semantic-release with Release Please: a release pull request instead of a release commit pushed to `main`, and a new changelog heading. Conventional Commits, `commitlint` and the bump rules stand.

## Context

Under ADR 0003 each feature branch picked its own version by hand: the first commit ran `make bump-*`, and every subject started with `vX.Y.Z:`. That had three costs:

- Two branches from the same base picked the same version, and whoever merged second had to renumber the version, the changelog heading and every commit subject.
- Nothing was tagged. The repository had no `vX.Y.Z` tags, and the only built `.vsix` files were CI artifacts that expire after 30 days.
- The version was decided before review, by the author, not by what actually reached `main`.

The team wants the version number to come out automatically when work reaches `main`.

## Decision

semantic-release runs in a `release` CI job on every push to `main`, after the other jobs pass. Configuration is in `release.config.mjs`.

- Commit messages follow Conventional Commits, with no version prefix. `fix` makes a patch, `feat` a minor, `!` or a `BREAKING CHANGE:` footer a major. Other types release nothing.
- A `commitlint` job checks every commit on a branch before it can reach `main` (`commitlint.config.mjs`, based on `@commitlint/config-conventional`, with `subject-case` off so a summary can start with a proper noun).
- When there is something to release, semantic-release writes the `CHANGELOG.md` entry, sets `version` in `package.json`, builds the `.vsix`, commits both files to `main` as `chore(release): X.Y.Z [skip ci]`, tags `vX.Y.Z`, and creates a GitLab Release with the `.vsix` stored in the Package Registry.
- The changelog keeps the format `test/package.acceptance.test.ts` checks: `## <semver> - <YYYY-MM-DD>` headings in local time (the job sets `TZ`), sections named after Keep a Changelog (Added, Fixed, Changed), and no links, because the CHANGELOG ships in the `.vsix` and must not name the GitLab host.
- The version is written with `npm pkg set` through `@semantic-release/exec`, not `@semantic-release/npm`, because the package is private and never goes to a registry.
- `v0.2.5` is tagged by hand as the starting point. Without it, the first release would be `1.0.0`.
- `semantic-release` 25 is used, because 26 needs Node 26 and CI runs Node 24.

Alternatives considered:

- GitLab's `release:` keyword with the manual bump kept: tags and Releases, but the version is still picked by hand.
- release-it: interactive, run by a person rather than by CI.
- Changesets: needs a changeset file in every merge request.
- release-please: built around GitHub pull requests.

## Consequences

- Nobody edits `version` or the changelog by hand. `make bump-*` and `scripts/bump.ts` are gone.
- The release job pushes to the protected `main` branch, so it needs a project access token with the Maintainer role and the `api` and `write_repository` scopes, kept in the masked, protected CI/CD variable `GITLAB_TOKEN`. The token expires after a year at most and has to be renewed.
- `main` gets a `chore(release)` commit after each release, so developers pull before starting the next branch.
- A merge that only contains `docs`, `ci`, `build` or similar commits produces no release. A change that users should see has to be typed `fix` or `feat`.
- Changelog entries are only as good as the commit summaries. Write them for the person reading the changelog.
