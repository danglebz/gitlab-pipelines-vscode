# Design

## Components

| Component | Rule |
|---|---|
| Extension icon (`media/icon.png`) | 256×256 PNG. The pipeline graph from `media/pipeline.svg`, white strokes on a `#24292f` rounded square. No GitLab orange and no tanuki. Source: `media/icon.svg` (not shipped): the graph scaled ×9, stroke 1.8 (heavier than the view icon's 1.6 so it reads at 32 px), corner radius 56. Regenerate `icon.png` from it with an SVG renderer that draws strokes (`rsvg-convert`); ImageMagick's built-in renderer drops them. |
| Tree error node | `warning` icon in `list.warningForeground`. The error message is both the label and the tooltip. A click action when one exists (as the account error node, `src/tree.ts`). |
| Tree empty node | `info` icon. A short sentence with no period, e.g. "No merge requests". |
| Status glyphs in the merge request overview | The webview can't use codicons, so `src/mrPage.ts` maps statuses to Unicode glyphs (spec §9.3). The map mirrors `statusIcon`: a status added or changed there is added or changed in the glyph map too. |
| Status of a pipeline or job | Through `statusIcon` and `statusText` (`src/status.ts`) only. No new colours: only existing `ThemeColor`s. A merge request's CI status is its head pipeline's status. |
| Merge request state | A codicon plus the lowercase state word: open `git-pull-request`, merged `git-merge`, closed `git-pull-request-closed`, draft `git-pull-request-draft`. The word always appears next to the icon or in the tooltip; colour alone never carries the state. |
| Merge request overview tab | One tab per merge request; opening it again focuses the existing tab. Title `!<iid> <title>`. Laid out like GitLab's merge request page: main holds Description (cut at about 320 px, with Show More and Show Less, when it is taller), CI, Merge status, Commits, Comments and the comment box; the sidebar holds Assignees, Reviewers, Labels and Milestone. In main, a 1 px line in `panel.border` sits above every section after the description (CI, Merge status, Commits, Comments); the comment box has none, as it belongs to Comments. The sidebar has no lines. |
| Comment box in the merge request overview | Its own section after Comments, with a visually hidden h2 "Add a comment", shown only with write access (`canComment`). A textarea labelled "Comment" with the placeholder "Write a comment", then the primary button **Comment** and a muted hint. The button is disabled while the box is blank; while posting the box is read-only and the button reads "Commenting…". Ctrl+Enter or Cmd+Enter posts. The page script keeps the text across updates and a hidden tab, and empties it once posted. Success is a status bar message ("$(check) Commented on !29"); failure an error message "Could not comment on !29: <reason>" with the text kept. |
| Comments in the merge request overview | Oldest first, the 50 most recent, as GitLab's Activity with "Show comments only": `@author` (name in `title`) · the time, linked to the comment in GitLab, a pill "internal" for an internal comment, "on `<file>`" for a comment on the diff, then the text as typed (escaped, line breaks kept, markdown not rendered). More than shown gives "Showing the 50 most recent comments — see all in GitLab" above the list. |
| Icon button in the merge request overview | Inline SVG (the webview has no codicon font), `aria-label` and `title` with the action's name, a 28 px target, the `focusBorder` outline, colours from theme variables only. Animation only when `prefers-reduced-motion` allows it. |
| Action buttons in the merge request overview | Text buttons in the Merge status section, under the status line: Approve or Revoke Approval, then Merge. Approve and Merge are primary, as on GitLab's page; Revoke Approval undoes something, so it is secondary. Every secondary button in the overview has a 1 px outline in its own foreground colour at 35 % (`contrastBorder` in high contrast), because its fill is close to the page in dark themes such as Dark Modern. Shown only when the action is available (`availableActions`), never shown disabled for lack of rights. While one runs, every action button is `aria-disabled` and the running one reads "Approving…", "Revoking…" or "Merging…". Under Merge, one muted line says the target branch and what happens to the source branch and the commits. Merge always asks in a modal; approve and revoke ask while `confirmActions` is on. Success is a status bar message ("$(check) Merged !29"); failure an error message "Could not merge !29: <reason>". |
| Merge request in a tree row | `!<iid> <title>` as the label, in the Merge Requests view and on a merge request pipeline in the Pipelines view, so a row never names a merge request by its number alone once the title is known. The description starts with the author's display name (`@username` when GitLab has none; `By Name (@username)` in the tooltip), except in Created by me. On a pipeline row the description is then `#<pipeline iid> · <age>`, without the source word "MR". |
| Terminal link | Only on a merge request URL that an account can open (`src/terminalLinks.ts`); every other URL keeps the terminal's own link. The tooltip is the command title, "Open Merge Request", and VS Code adds the click hint. |
| Command title | Title Case, under the category "GitLab Pipelines", no trailing "…" even when the command prompts for input. Commands that need a tree node are hidden from the Command Palette. |
| Input prompt | `prompt` is a noun label ("Merge request URL"). `placeHolder` is an example value. Validation is one short phrase with no period, and nothing while the field is empty. Esc closes silently. |

## Vocabulary

**Affiliation notice**: The exact sentence "Not affiliated with or endorsed by GitLab Inc.", shown near the top of `README.md`.
_Avoid_: "unofficial", "community", "third-party" as a substitute for the notice

**Merge request**: "merge request" in prose, titles and commands; "MR" only in compact text such as tree descriptions. A merge request is referred to as `!<iid>`.
_Avoid_: "PR", "pull request"

**Merge request state words**: open, merged, closed, draft (lowercase in running text).
_Avoid_: "opened", "locked" (GitLab API values), "Open" as a state label
