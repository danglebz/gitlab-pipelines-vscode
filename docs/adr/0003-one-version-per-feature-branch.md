# 0003. One version per feature branch

## Status

Accepted, 2026-11-23.

## Context

Before this branch the repository had no written versioning rule. One obvious scheme is to bump `version` in every commit and start each subject with the new version.

With a Marketplace listing, every version bump also needs a `CHANGELOG.md` entry, and the first changelog entry must match `package.json` `version`. Under a per-commit scheme, a feature built in several commits would produce several versions and several changelog entries. Readers of the listing care about what changed between releases, not between commits, and most of those intermediate versions would never be published.

## Decision

One version per feature branch:

- The branch's first commit bumps `version` in `package.json`.
- Every commit on the branch carries that same version.
- Commit subjects read `vX.Y.Z: <type>[(<scope>)]: <summary>`. The scope is optional, as in Conventional Commits.
- The version and its `CHANGELOG.md` entry must agree by the end of the branch, not in every commit.
- The `marketplace-publish` branch, the first to follow this rule, is version `0.2.0`.

`CLAUDE.md` is new on this branch. Its `## Team` section carries this rule under "Project rules".

## Consequences

- Each feature has one version and one changelog entry. In the middle of a branch the version can be ahead of the changelog. At the end of the branch the version in `package.json` matches the first changelog entry, and `test/marketplace.acceptance.test.ts` checks the match (AC-8, RF-4).
- Commits on one branch share a version. A `.vsix` built from a middle commit cannot be told apart from the final one by its version number.
- Two branches that start from the same base pick the same next version. Whoever merges second renumbers: bump `version`, fix the `CHANGELOG.md` heading and the commit subjects.
- The Marketplace does not accept a version that is already published. A fix after a release needs its own branch and its own new version.
