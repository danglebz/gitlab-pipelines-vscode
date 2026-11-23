# Post-mortem: Auto DevOps `code_quality` job failed on every pipeline

- **Date:** 2026-11-23
- **Status:** resolved, merged to `main` in MR !1 (`a75b742`, v0.1.2)
- **Severity:** low. The job is `allow_failure: true`, so no pipeline turned red and nothing was blocked.

## Summary

From the very first push, the `code_quality` job in this project's Auto DevOps pipeline failed with `ImagePullFailure`. The job pulls CodeClimate engine images (`codeclimate/*`) from Docker Hub, and those repositories no longer exist. The job could never pass, whatever the code. We kept Auto DevOps and switched off only that job with `CODE_QUALITY_DISABLED`, which the GitLab 19.6 Auto DevOps template supports.

## Impact

- Both pipelines on `main` before the fix (#8989, #9006) showed an orange warning on `code_quality`. Every other job passed.
- The Code Quality report was never produced, so merge requests had no code-quality widget. This project has no linter, so no real signal was lost.
- **Blast radius:** any project on the same GitLab instance that runs Auto DevOps with Code Quality fails the same way.

## Timeline

| UTC | UTC+7 | Event |
|---|---|---|
| 08:39:16 | 15:39 | Pipeline #8989 starts on `b7c458c`, the first push |
| 08:52:41 | 15:52 | `code_quality` (job 42303) fails: `pull access denied for codeclimate/codeclimate-structure` |
| 10:39:45 | 17:39 | Pipeline #9006 starts on `1a8d7b0` |
| 10:49:59 | 17:49 | `code_quality` (job 42428) fails with the same error |
| ~11:13 | ~18:13 | The orange job is reported; investigation starts from the job log |
| 11:22:45 | 18:22 | MR !1 opens with the fix (`e1307d7`); pipeline #9011 runs without `code_quality` |
| 11:29:11 | 18:29 | Pipeline #9011 passes: build, test, container_scanning, semgrep-sast, secret_detection |
| 11:31:55 | 18:31 | MR !1 merges into `main` (`a75b742`) |
| 11:36:14 | 18:36 | Pipeline #9012 on `main` passes every job |

## Root cause

- The repository has no `.gitlab-ci.yml` of its own, and the project has Auto DevOps turned on. So every pipeline ran the GitLab 19.6.1 Auto DevOps template, which includes `Jobs/Code-Quality.gitlab-ci.yml`.
- That job runs `registry.gitlab.com/gitlab-org/ci-cd/codequality:0.96.0-gitlab.5`, which in turn pulls CodeClimate engine images from Docker Hub.
- `codeclimate/codeclimate-structure`, `codeclimate/codeclimate-duplication` and `codeclimate/codeclimate` all return HTTP 404 on Docker Hub. The engine install fails, the job exits 1, and no report is written.

Evidence, from the job 42428 log:

```
10:49:42Z  registry.gitlab.com/gitlab-org/ci-cd/codequality:0.96.0-gitlab.5
10:49:59Z  Error response from daemon: pull access denied for codeclimate/codeclimate-structure, repository does not exist …
10:49:59Z  error: (CC::CLI::Engines::Install::ImagePullFailure) unable to pull image codeclimate/codeclimate-structure
```

## Contributing factors

- Auto DevOps turns on many jobs implicitly. Nobody chose Code Quality for this project, so nobody owned it.
- The CodeClimate-based Code Quality scanner is deprecated upstream, but the instance template still includes it.

## Why it wasn't caught sooner

- The job is `allow_failure: true`, so the pipeline status stays `success`. GitLab sends no failure notification for it.
- This project's own extension notifies only on pipeline status, so it stayed quiet too.
- The orange icon was visible in the GitLab UI from the first pipeline, but nothing pushed it to anyone.

## Resolution

`.gitlab-ci.yml` now includes the Auto DevOps template and sets `CODE_QUALITY_DISABLED: "true"`. Before merging, a dry-run CI lint on `main` showed the jobs `build`, `container_scanning`, `secret_detection`, `semgrep-sast` and `test`. Rollback: `git revert -m 1 a75b742`.

## What went well

- The job log named the cause directly, so the investigation took minutes and needed no guessing.
- The fix was verified twice before it touched `main`: by a dry-run lint, then by a full pipeline on the MR branch.

## Action items

| # | Action | Owner | Status |
|---|---|---|---|
| 1 | Disable the Auto DevOps Code Quality job in this project | maintainer | done (MR !1) |
| 2 | Ask the GitLab admin to set `CODE_QUALITY_DISABLED=true` as an instance-wide CI variable, so every Auto DevOps project stops failing the same way | GitLab admin | done (instance CI variable, 2026-11-23) |
| 3 | Replace Auto DevOps with a CI file built for this extension: typecheck, test and package jobs (keeping the `.vsix` as an artifact), plus the SAST and Secret Detection templates; drop the container `build` and `container_scanning` jobs, which do nothing for an extension | maintainer | done (v0.2.1, `feat/extension-ci`) |
| 4 | Consider a feature for this extension: notify when an allowed-to-fail job fails, not only when the pipeline fails | maintainer | idea |
