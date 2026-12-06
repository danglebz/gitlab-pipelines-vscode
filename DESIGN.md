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
| Merge request overview tab | One tab per merge request; opening it again focuses the existing tab. Title `!<iid> <title>`. |
| Icon button in the merge request overview | Inline SVG (the webview has no codicon font), `aria-label` and `title` with the action's name, a 28 px target, the `focusBorder` outline, colours from theme variables only. Animation only when `prefers-reduced-motion` allows it. |
| Action buttons in the merge request overview | Text buttons in the Merge status section, under the status line: Approve or Revoke Approval, then Merge, the only primary one. Shown only when the action is available (`availableActions`), never shown disabled for lack of rights. While one runs, every action button is `aria-disabled` and the running one reads "Approving…", "Revoking…" or "Merging…". Under Merge, one muted line says the target branch and what happens to the source branch and the commits. Merge always asks in a modal; approve and revoke ask while `confirmActions` is on. Success is a status bar message ("$(check) Merged !29"); failure an error message "Could not merge !29: <reason>". |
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
