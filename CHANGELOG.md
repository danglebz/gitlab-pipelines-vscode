# Changelog

All notable changes to this extension are documented in this file. Versions follow semantic versioning, and the section names (Added, Fixed, Changed) follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Release Please writes each entry from the Conventional Commits released in that version.

## [2.6.0](https://github.com/danglebz/gitlab-pipelines-vscode/compare/v2.5.0...v2.6.0) (2026-12-08)


### Added

* **tree:** show the merge request title and author on pipeline and merge request rows ([8d86c24](https://github.com/danglebz/gitlab-pipelines-vscode/commit/8d86c246a492ea95266c21101fcd6bdee02da9be))

## [2.5.0](https://github.com/danglebz/gitlab-pipelines-vscode/compare/v2.4.0...v2.5.0) (2026-12-07)


### Added

* **mr:** bring back Show More and Show Less on a long description ([ab881cd](https://github.com/danglebz/gitlab-pipelines-vscode/commit/ab881cd57aad07c91eaf5c60d7900c18738779e9))
* **mr:** show Approve as a primary button, and outline secondary buttons ([98131fe](https://github.com/danglebz/gitlab-pipelines-vscode/commit/98131fe6ec4213e3b8996fb45d972f5cc26b2050))

## [2.4.0](https://github.com/danglebz/gitlab-pipelines-vscode/compare/v2.3.0...v2.4.0) (2026-12-07)


### Added

* **mr:** draw a line between the overview's sections, as GitLab does ([6ada0c6](https://github.com/danglebz/gitlab-pipelines-vscode/commit/6ada0c6e40ddc272787b859052a9d75fc0233c99))

## [2.3.0](https://github.com/danglebz/gitlab-pipelines-vscode/compare/v2.2.0...v2.3.0) (2026-12-07)


### Added

* **mr:** comments in the overview, laid out like GitLab's page ([40aac5e](https://github.com/danglebz/gitlab-pipelines-vscode/commit/40aac5e72f015cd17b446a0de8102685eeb3d68a))


### Fixed

* **mr:** reload the Merge Requests view after an approve or merge ([fc0f379](https://github.com/danglebz/gitlab-pipelines-vscode/commit/fc0f379118736d0348db4f3d303ee96d698ba112))
* say that an api token can also approve and merge ([9a333fe](https://github.com/danglebz/gitlab-pipelines-vscode/commit/9a333fea532ecd9ba11b01c92f761cfe10f23463))

## [2.2.0](https://github.com/danglebz/gitlab-pipelines-vscode/compare/v2.1.0...v2.2.0) (2026-12-06)


### Added

* **mr:** approve and merge from the merge request overview ([c1f2512](https://github.com/danglebz/gitlab-pipelines-vscode/commit/c1f2512d2c673750dd61dca868840aa29f634292))


### Fixed

* **mr:** show that a pasted merge request URL is opening ([dd9ffd6](https://github.com/danglebz/gitlab-pipelines-vscode/commit/dd9ffd68900cd42614fb0085e37db1dbf5b27261))

## [2.1.0](https://github.com/danglebz/gitlab-pipelines-vscode/compare/v2.0.1...v2.1.0) (2026-12-06)


### Added

* **terminal:** open merge request URLs from the terminal ([a596282](https://github.com/danglebz/gitlab-pipelines-vscode/commit/a5962822e8131279a4fbe00183674cd5d2b0ad7c))

## [2.0.1](https://github.com/danglebz/gitlab-pipelines-vscode/compare/v2.0.0...v2.0.1) (2026-12-06)


### Fixed

* show the extension as GitLab Pipelines for Multiple Instances ([8dcd8d1](https://github.com/danglebz/gitlab-pipelines-vscode/commit/8dcd8d1e05c20a2047cd177589c84cad70e4bdba))

## [2.0.0](https://github.com/danglebz/gitlab-pipelines-vscode/compare/v1.1.0...v2.0.0) (2026-12-06)


### ⚠ BREAKING CHANGES

* the extension ID is now danglebz.gitlab-pipelines-multi-instance. Uninstall danglebz.gitlab-pipelines-multi, reload VS Code and add your accounts again.

### Added

* rename the extension to gitlab-pipelines-multi-instance ([468247a](https://github.com/danglebz/gitlab-pipelines-vscode/commit/468247aff15e4515b8dae88db6071af693ccc34f))

## [1.1.0](https://github.com/danglebz/gitlab-pipelines-vscode/compare/v1.0.0...v1.1.0) (2026-12-03)


### Added

* license the extension under MIT ([06c4734](https://github.com/danglebz/gitlab-pipelines-vscode/commit/06c4734367ea1d228efd16cc48da07b9e2f425aa))
* publish to the VS Code Marketplace ([db69337](https://github.com/danglebz/gitlab-pipelines-vscode/commit/db69337fd9327ac7a5f38573a04d80a94083969f))

## 1.0.0 - 2026-12-03

### ⚠ BREAKING CHANGES

* the extension ID changes from dabz.gitlab-pipelines-multi to
danglebz.gitlab-pipelines-multi. Uninstall the old extension first
(code --uninstall-extension dabz.gitlab-pipelines-multi), then add your GitLab accounts
again: VS Code keeps accounts and tokens per extension ID.

### Added

- **mr:** icon buttons in the overview header
- publish the extension as danglebz.gitlab-pipelines-multi
- show merge requests and a merge request overview tab

### Fixed

- **gitlab:** never send the token on a redirect to another host
- **mr:** drop malformed list entries and keep page links on the account's host
- **mr:** show the real merge status within seconds
- **notifications:** keep GitLab text unclickable and open only the account's links

## 0.2.5 - 2026-11-25

- Correct the README: development needs Node 24. Early Node 22 releases such as 22.14 can't run the tests. No changes to the extension.

## 0.2.4 - 2026-11-25

- Make Node 24 the primary version: .nvmrc and the CI image move from 22 to 24, and package.json still accepts Node 22 or newer. make install, package, build, test and the other targets now run pnpm install first when node_modules is missing. .pnpm-store is git-ignored. No changes to the extension.

## 0.2.3 - 2026-11-24

- Add Oxlint: pnpm lint (and make lint) runs type-aware rules such as no-floating-promises, and enforces the .ts import extension and the no-vscode rule for the plain-Node modules. CI gets a lint job, and pnpm check runs typecheck, lint and test. No changes to the extension's behaviour.

## 0.2.2 - 2026-11-24

- Add a Makefile: make install builds and installs the .vsix, make update pulls and reinstalls, make bump-patch|minor|major bumps the version and adds a changelog entry. No changes to the extension.
- Add LICENSE.md (proprietary, all rights reserved) and SECURITY.md (how to report a vulnerability, and how the extension handles tokens).

## 0.2.1 - 2026-11-23

Maintenance release with no changes to the extension. CI now builds the `.vsix` and keeps it as a pipeline artifact.

## 0.2.0 - 2026-11-23

### Added

- An extension icon.
- A "Not affiliated with or endorsed by GitLab Inc." notice in the README.

### Changed

- The package now contains only the files the extension needs at runtime.
- The example namespace in the `gitlabPipelines.excludeProjects` setting description is now `acme/sandbox`.

## 0.1.2 - 2026-11-23

Maintenance release with no changes to the extension.

## 0.1.1 - 2026-11-23

Initial release.

### Added

- One dashboard for pipelines and jobs across several self-hosted GitLab accounts (account, project, pipeline, stage, job).
- Job logs in the editor, with ANSI codes and runner timestamps stripped, GitLab sections as folding regions and outline entries, and live refresh for running jobs.
- Retry, cancel and run-manual-job actions for jobs and whole pipelines, with a confirmation step you can turn off.
- Notifications when a pipeline finishes. By default, only for your own failed pipelines.
- Per-account read-only mode.
- A status bar summary and a badge with the number of failing branches.
- Filters: only my pipelines, by status, and per-project hiding.
