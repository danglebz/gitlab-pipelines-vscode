# 0017. Show More and Show Less on a long description

## Status

Accepted, 2026-12-07.

- Changes the description part of [0016](0016-comments-and-gitlab-layout-in-the-overview.md), which showed every description in full. The rest of 0016 stands: the section order, the comments and the comment box.
- The clamp of the merge request view spec (`docs/specs/merge-request-view.md`, §9.3) applies again.

## Context

2.3.0 showed the whole description, as GitLab's page does (ADR 0016). The description comes first in the overview, so a long one pushes CI, Merge status and the Approve and Merge buttons far down the tab. After using it, the user asked for Show Less back.

## Decision

The description is clamped again, as it was before 2.3.0:

- When it is taller than about 320 px, the page script cuts the box and fades out its last lines. A **Show More** button under it shows the rest and then reads **Show Less**. The button has `aria-expanded` and `aria-controls`.
- A description only a few pixels over the limit is not cut (24 px of slack).
- Expanded or not is kept across refreshes, and across a hidden tab through `vscode.setState`.
- When focus lands in the part that is cut off, for example a link reached with Tab, the box expands, so the focused element is never hidden.
- The HTML holds the whole description. Only the page script cuts it, so nothing is lost if the script doesn't run.
- The order stays as in 0016: Description first, as on GitLab's page.

### Alternatives considered

- **Keep the whole description (0016).** This is what the user moved away from.
- **Move the description below Merge status.** It would bring the buttons up, but the order would no longer match GitLab's page, which 0016 chose on purpose.
- **Remember Show More per merge request, across tabs.** More state to keep for little gain: a tab already keeps it while it is open.

## Consequences

- Until it is expanded, a long description takes about 320 px, so CI and Merge status are close to the top.
- The page script handles the clamp again: measuring on every update of the description and on resize, and expanding when focus reaches the hidden part.
