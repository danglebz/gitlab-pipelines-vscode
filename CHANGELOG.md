# Changelog

All notable changes to this extension are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## 0.2.0 - 2026-11-23

Marketplace readiness.

### Added

- MIT license.
- An extension icon and a matching dark Marketplace banner.
- A preview flag, shown on the Marketplace page while the version is 0.x.
- This changelog.
- A "Not affiliated with or endorsed by GitLab Inc." notice at the top of the README.

### Changed

- A much smaller package: only the files needed at runtime are shipped.
- The example namespace in the `gitlabPipelines.excludeProjects` setting description is now `acme/sandbox`.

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
