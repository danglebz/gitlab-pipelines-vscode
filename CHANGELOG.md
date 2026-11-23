# Changelog

All notable changes to this extension are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## 0.2.0 - 2026-11-23

First release on the VS Code Marketplace.

### Added

- Released under the MIT license.
- An extension icon and a dark banner on the Marketplace page.
- The Marketplace page marks the extension as a Preview while it is on 0.x.
- A "Not affiliated with or endorsed by GitLab Inc." notice on the Marketplace page.

### Changed

- The example namespace in the `gitlabPipelines.excludeProjects` setting description is now `acme/sandbox`.

## 0.1.2 - 2026-11-23

Maintenance release with no changes to the extension.

## 0.1.1 - 2026-11-23

Initial release, before the Marketplace listing.

### Added

- One dashboard for pipelines and jobs across several self-hosted GitLab accounts (account, project, pipeline, stage, job).
- Job logs in the editor, with ANSI codes and runner timestamps stripped, GitLab sections as folding regions and outline entries, and live refresh for running jobs.
- Retry, cancel and run-manual-job actions for jobs and whole pipelines, with a confirmation step you can turn off.
- Notifications when a pipeline finishes. By default, only for your own failed pipelines.
- Per-account read-only mode.
- A status bar summary and a badge with the number of failing branches.
- Filters: only my pipelines, by status, and per-project hiding.
