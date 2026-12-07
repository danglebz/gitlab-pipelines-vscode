# 0015. Approve and merge from the merge request overview

## Status

Accepted, 2026-12-07.

- Changes decision 2 of the merge request view spec (`docs/specs/merge-request-view.md`), which kept the overview view only. Comment, rebase, close and diff review stay out of scope.
- Comments came later, in [0016](0016-comments-and-gitlab-layout-in-the-overview.md). Rebase, close and diff review are still out of scope.

## Context

The merge request overview showed whether a merge request could be merged, but approving or merging it meant opening GitLab in a browser. Users asked for both buttons in the overview.

These are the first writes the overview makes. Before this, the page could only ask to refresh, to open a job log or to run Update Token, and a merge request opened from a `vscode://` link or a terminal URL could not change anything. Two things make a merge riskier than a retry: it can't be undone from VS Code, and the commits it merges may not be the ones the user looked at, if someone pushed while the tab was open.

## Decision

The overview gets **Approve**, **Revoke Approval** and **Merge** buttons in the Merge status section.

- **When they show.** `availableActions` (`src/mrPage.ts`) decides, and `acceptMessage` accepts an action only while its button is on the page. None show when the account can't write (a `read_api` token or Toggle Read-only Mode), when nothing is loaded, or when the last load failed.
  - Approve shows when the approvals API says `user_can_approve`, and Revoke Approval in its place when it says `user_has_approved`.
  - Merge shows only when the merge request is open, not a draft, not locked, and `detailed_merge_status` is `mergeable`. On an instance without `detailed_merge_status` it doesn't show.
- **Confirmation.** Merge always asks in a modal that names the branches, the project, the account, and what happens to the source branch and the commits. Approve and Revoke Approval ask only while `gitlabPipelines.confirmActions` is on, like retry and cancel.
- **The head SHA.** Approve and Merge send `sha` with the head commit the tab showed when the button was clicked. If the branch moved on, GitLab answers 409 and does nothing; the error says so and the tab refreshes.
- **Merge options.** Merge sends no `should_remove_source_branch` or `squash`, so the merge request's own settings apply, as they would in GitLab. The note under the button and the dialog show them (`force_remove_source_branch`, and `squash_on_merge`, falling back to `squash`). There are no checkboxes, and no auto-merge (`merge_when_pipeline_succeeds`).
- **Requests.** `GitLabClient` gets `approveMergeRequest` (POST `…/approve?sha=`), `unapproveMergeRequest` (POST `…/unapprove`) and `mergeMergeRequest` (PUT `…/merge?sha=`). They follow the write-action redirect rule of ADR 0006: only 307 and 308, never to another origin. The project and the merge request come from the loaded data, never from the page's message.
- **Checks at send time.** The extension reads the account again after the dialog: if it was removed, made read-only or lost its token meanwhile, nothing is sent. One action runs at a time per tab.

### Alternatives considered

- **Checkboxes for "Delete source branch" and "Squash commits", as GitLab's page has.** More to get wrong, and the project's own rules may override them anyway. The merge request's settings are already what its author chose.
- **Merge follows `confirmActions` like everything else.** A merge can't be undone from VS Code, so it always asks.
- **Show the buttons disabled when the user can't act.** It would put buttons on every read-only overview and need a reason for each. Hiding them matches the Pipelines view, where read-only accounts show no action buttons.
- **Send the merge without `sha`.** Simpler, but a push during the dialog would merge commits nobody in VS Code had seen.

## Consequences

- An `api` token can now change merge requests from the overview. A `read_api` token still can't, and the README and SECURITY.md say which scope does what.
- A link or a terminal URL still only opens the tab: an action needs a click, and a merge also needs the dialog.
- Merge requests that GitLab reports with any status other than `mergeable` (a running pipeline, missing approvals, a needed rebase) can't be merged from VS Code. The merge status line says why.
- `pnpm smoke` stays GET-only, so the new requests are covered by unit tests against a local server only.
