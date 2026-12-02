# 0011. Two READMEs: the GitHub front page and the extension's Details page

## Status

Accepted, 2026-12-03.

## Context

`README.md` did two jobs. It ships in the `.vsix`, so VS Code shows it as the extension's Details page, and GitHub showed the same file as the repository's front page. The two pages have different readers:

- On the Details page, the reader has the extension, or is about to install it. They want to know what it does, how to set it up and use it, and what to do when something goes wrong.
- On GitHub, the reader has found the project and wants to know what it is, whether it is maintained, how to install it, and how to build it and contribute.

One file can't serve both well. The Details page also has rules that a GitHub front page doesn't need: vsce rejects relative links and images, and the acceptance tests allow no host but github.com and the example hosts in a packaged file. A front page without a logo or status badges looks unfinished next to other projects on GitHub.

## Decision

The project has two READMEs.

- `README.md` at the root stays the user guide and the Details page. It ships in the `.vsix`, and every rule the tests check for it still applies.
- `.github/README.md` is the repository's front page. When a repository has a README in `.github/`, GitHub shows that one instead of the one at the root. It has a logo, status badges, an overview, install and quick start steps, a map of the documentation, development steps, the release flow, the security contact and the license. It links to the user guide for everything about using the extension.
- `.github/README.md` uses absolute URLs, so its links and images work wherever GitHub renders it. Its badges come from shields.io, in two rows: health first (CI and CodeQL workflow status, the OpenSSF Scorecard score), then facts about the project (latest release, the VS Code version from `engines.vscode` in `package.json`, Conventional Commits, the license). It isn't in the `.vscodeignore` allowlist, so it never ships.

Alternatives considered:

- One README for both, as before: the compromise this decision ends.
- Ship a different file with `vsce package --readme-path`: `README.md` would become the GitHub page, but the package script, the shipped-file tests and every README test would have to change, and opening `README.md` in a clone would no longer show the user guide.

## Consequences

- A change that users will notice goes into `README.md`. When it changes the overview, the install steps or the development steps, `.github/README.md` changes with it. `CONTRIBUTING.md` says so.
- In the repository's file list, `README.md` still opens the user guide. The front page and the Details page differ on purpose.
- The badges load images from shields.io whenever someone opens the GitHub page. Nothing in the extension does: the package still names only github.com and example hosts.
