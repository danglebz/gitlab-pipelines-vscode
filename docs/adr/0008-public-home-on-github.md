# 0008. The public home is the GitHub copy

## Status

Accepted, 2026-12-02. Supersedes [0001](0001-no-repository-field.md), including the parts that stayed after the Marketplace listing was dropped. Its premise that GitLab stays the origin, with the GitHub repository as a copy synced by hand, is superseded by [0009](0009-move-to-github.md) on 2026-12-03: the GitHub repository is now the home and the only repository. The manifest fields, the README links, `LICENSE.md` and the package script it sets stand. The licence terms it kept, proprietary and all rights reserved, became MIT with [0013](0013-marketplace-with-trusted-publishing.md) on 2026-12-03.

## Context

ADR 0001 kept `repository`, `bugs` and `homepage` out of `package.json`, so that the internal GitLab hostname never appeared in anything public. It named the price: no Repository or Issues link, so users had no way to report a bug from the extension's page. It also said what to do if the project got a public home: add `repository` (and `bugs`), drop `--allow-missing-repository`, and update the README and the acceptance test.

That public home now exists. On 2026-12-02 a public copy of the repository was created on GitHub, `danglebz/gitlab-pipelines-vscode`, with Issues enabled. It holds `main` and its tags (`v0.2.5` so far). Its history is a rewritten copy: author and committer addresses are replaced by GitHub noreply addresses, and internal company and product names are replaced by neutral ones. A sync script produces it from GitLab's `main`. GitLab stays the origin, with CI and the release job.

A user of the installed extension still needs a way to find the source, report a bug and read the terms. The obvious place is the Resources block (Repository, Issues, License) on the extension's Details page, but VS Code fills that block from the Marketplace gallery entry of an extension, not from `package.json`. A side-loaded `.vsix` never shows it, whatever the manifest says, and this project has no Marketplace listing. The README is what the Details page does show for such an extension.

## Decision

The GitHub copy is the extension's public home. The package points to it and says nothing about GitLab.

- `package.json` gets `repository` (`https://github.com/danglebz/gitlab-pipelines-vscode.git`), `bugs` (`https://github.com/danglebz/gitlab-pipelines-vscode/issues`) and `homepage` (`https://github.com/danglebz/gitlab-pipelines-vscode#readme`). They don't make the Resources block appear. `bugs` still powers VS Code's "Report Issue" for the extension, and `repository` is what `vsce` reads when it packages.
- The README carries the links itself: one line under the affiliation notice, `Repository · Issues · License`, with absolute links to the GitHub copy.
- `LICENSE.md` joins the `.vscodeignore` allowlist, so the licence text travels with the `.vsix`. The terms don't change: proprietary, all rights reserved.
- The `package` script drops `--allow-missing-repository` and `--skip-license`. With `repository` set and `LICENSE.md` in the package, `vsce package` has nothing to ask.
- Distribution doesn't change: users still get the `.vsix` from the GitLab Release.

Alternatives considered:

- Keep 0001 as it was: no new fields, nothing to maintain. The public copy would then exist with no link to it from the extension, and users still couldn't report a bug.
- Point `repository` at the GitLab project: the link would put the internal hostname into a package that leaves the machine, and most readers couldn't open it. That is 0001's original reason, and it still holds.
- Make GitHub the origin and move CI and releases there: the GitHub history is a rewritten copy with different commit IDs, so it can't take pushes from the working repository, and the CI and release jobs are configured for GitLab. Moving them is a larger change than this decision needs.

## Consequences

- Issues land on GitHub, in public. The README's Issues link and "Report Issue" both open the public copy's Issues, and that is where maintainers now have to look. A security problem must not go there: `SECURITY.md` still says to report it privately.
- The code is publicly visible on GitHub, but `LICENSE.md` grants no licence: all rights are reserved. Being visible is not permission to copy, modify or share it, and the README's License link points at that file.
- The Resources links live in the README, so they are only as current as the README. If the GitHub repository moves or is renamed, the README's links, the three `package.json` fields and the link in `CONTRIBUTING.md` all change together. A Marketplace listing, if the project ever gets one, would show the real Resources block and make the README line redundant.
- GitHub has `main` and its tags only. It is synced by hand after each merge, and after the release commit has been pulled, so it lags between a merge and the sync. Feature branches are never on GitHub, and the `#readme` homepage link shows `main`.
- The sync lives in one maintainer's clone, in `.git/github-sync/` (the script, the author mapping and the word replacements). They are not in the repository. Nobody else can sync, and if that clone is lost the rules must be rewritten. The working repository must never be pushed to GitHub, because its history still has the internal names and addresses.
- Everything on `main` becomes public at the next sync, not only what ships in the `.vsix`: specs, ADRs, tests and CI configuration too. The rule that nothing mentions internal hostnames, home paths or company names now covers the whole tree. The sync script stops if it still finds internal company words after the rewrite, which is a safety net, not a substitute for writing clean.
- No internal hostname enters the package. The three new fields hold GitHub URLs, `LICENSE.md` has no hostname, and an acceptance test lets the packaged files name only an allowlist of public hosts (github.com, example hosts, a few well-known public sites); locally it also checks the hosts of any non-public git remote.
- The package script no longer has `--allow-missing-repository` or `--skip-license`. If someone removes `repository`, or the `!LICENSE.md` line from `.vscodeignore`, `vsce package` asks "Do you want to continue? [y/N]" in a terminal; in CI (no TTY) it only warns and still packages. So the acceptance tests for the manifest, the package script and the file list are what catch such a removal.
- The README still uses only absolute links and `#` anchors, and no images, and the tests still check it. Its old reason is gone: with a `repository`, `vsce` rewrites a relative link against the GitHub repository instead of failing. Relaxing the rule would be a separate decision.
- `LICENSE.md` ships with the `.vsix`, so the package now has seven files, and 0002's list and the test that checks it change with this. The text of `LICENSE.md` isn't changed here. It was written before the repository was public, and its wording about access to the source repository may need another look.
