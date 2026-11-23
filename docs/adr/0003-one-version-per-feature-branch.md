# 0003. One version per feature branch

## Status

Accepted, 2026-11-23.

## Context

`CLAUDE.md` had the project rule "Every commit bumps `version` in `package.json` ... and the subject starts with the new version", for example `v0.1.2: Use English test data`.

With a Marketplace listing, every version bump also needs a `CHANGELOG.md` entry, and the first changelog entry must match `package.json` `version`. Under the old rule, a feature built in several commits would produce several versions and several changelog entries. Readers of the listing care about what changed between releases, not between commits, and most of those intermediate versions would never be published.

## Decision

One version per feature branch:

- The branch's first commit bumps `version` in `package.json` and adds the `CHANGELOG.md` entry for it.
- Every commit on the branch carries that same version.
- Commit subjects read `vX.Y.Z: <type>(<scope>): <summary>`.
- The `marketplace-publish` branch, the first to follow this rule, is version `0.2.0`.

This retires the `CLAUDE.md` rule "Every commit bumps `version`". Updating that rule is the lead's job, because it sits in the `## Team` section.

## Consequences

- Each feature has one version and one changelog entry, and the version in `package.json` always matches the first changelog entry. `test/marketplace.acceptance.test.ts` checks the match (AC-8, RF-4).
- Commits on one branch share a version. A `.vsix` built from a middle commit cannot be told apart from the final one by its version number.
- Two branches that start from the same base pick the same next version. Whoever merges second renumbers: bump `version`, fix the `CHANGELOG.md` heading and the commit subjects.
- The Marketplace does not accept a version that is already published. A fix after a release needs its own branch and its own new version.
