# 0016. Comments in the merge request overview, laid out like GitLab's page

## Status

Accepted, 2026-12-07.

- Changes [0015](0015-approve-and-merge-from-the-overview.md), which kept comments out of scope. Rebase, close, auto-merge and diff review stay out.
- Changes the section order and the description clamp of the merge request view spec (`docs/specs/merge-request-view.md`, §9.3).
- The description clamp came back in [0017](0017-show-more-on-a-long-description.md). The rest of this decision stands.

## Context

The overview showed only the number of comments, with a link to GitLab, so reading or answering a comment meant leaving VS Code. Users asked to type comments in the overview.

They also asked for the overview to look more like the merge request's page in GitLab:

- The description came third, after Merge status and CI, and was clamped at about 320 px behind Show More and Show Less.
- GitLab shows the whole description first, then the pipeline, then the merge widget, with the activity and the comment box at the bottom.

A comment is a different kind of write from approve and merge:

- It is the first message from the page that carries text the page supplies: what the user typed.
- GitLab runs quick actions in a comment (`/merge`, `/approve`, `/close`), so a comment can do what the Merge button does.

## Decision

### Layout

- **Main**, in GitLab's order: Description, CI, Merge status (with Approve and Merge), Commits, Comments, then the comment box.
- **Sidebar:** Assignees before Reviewers, as GitLab has them. Labels and Milestone follow.
- **Description:** always shown in full. The clamp, Show More and Show Less are gone from the HTML, the CSS and the page script.

### Showing comments

- The loader adds one GET: `…/notes?sort=desc&order_by=created_at&per_page=100`.
  - It keeps the notes that are not system notes ("merged", "added 2 commits") and whose `body` is a string.
  - It shows the 50 most recent, oldest first.
  - `moreNotes` is set when GitLab has another page, or when more than 50 comments came back.
  - A failure becomes `notesError`, and the rest of the page still loads.
- Each comment shows:
  - `@author`, with the name in `title`
  - the time, linked to `#note_<id>` on the merge request
  - an "internal" pill for an internal note
  - the file, for a comment on the diff
  - the text as typed
- The text is escaped and shown with its line breaks; markdown is not rendered.
  - The notes API gives only the markdown source. Rendering it would mean a markdown renderer in the extension, or one more request per comment.
  - Escaped text is the safe choice: a comment can't put markup on the page.
  - A comment over 20,000 characters is cut, with a link to the whole comment.

### Posting comments

- The comment box shows only with write access (`canComment`), on a merge request in any state. It stays after a failed refresh, so what was typed isn't lost.
- **The page** keeps the text in its script, not in the HTML:
  - The box is put back after every update.
  - The text is saved with `vscode.setState`, so it survives a hidden tab.
  - The box empties when its `data-posted` counter goes up. Because the counter is in the HTML, this works even for a page rebuilt while the comment was being posted.
- **The gate:** `acceptMessage` takes `{ type: 'comment', body }` only while the box is on the page and no comment is being posted, with a `body` that is a string, not blank, and at most 1,000,000 characters (GitLab's limit). The extension sends that body unchanged.
- **The request:** `createMergeRequestNote` sends a POST with the body as JSON, never in the URL. It follows the write redirect rule of ADR 0006: only a same-origin 307 or 308, which resends the same body.
- **No dialog** for a plain comment: typing it and clicking Comment is the decision, as on GitLab's page.
- **A comment with quick actions always asks first**, whatever `confirmActions` says, and names the actions. A line counts when it starts with `/word` outside fenced code; a false alarm such as `/etc/hosts` costs only one dialog. Without this, `/merge` in a comment would merge with no dialog, against ADR 0015.
- **After success:** a status bar message, an empty box and a reload. **After failure:** an error message, and the text stays in the box.

### Alternatives considered

- **Post only, and keep the comments in GitLab.** Smaller, but you would write without seeing what you are answering.
- **Replies in a thread, through the discussions API.** Closer to GitLab, but much more UI. It can come later on top of this.
- **Render comment markdown,** with the `/markdown` API or GraphQL's `bodyHtml`. That means one more request per comment, or a second API, and the description sanitizer applied to every comment. Text is enough for now.
- **Write the comment in a VS Code input box or an untitled editor.** An input box has only one line. An editor tab takes the user away from the page they are answering.
- **Keep Show More for long descriptions.** The user asked for the whole description, as GitLab shows it.

## Consequences

- An `api` token can now post comments, including quick actions, from VS Code. A `read_api` token still sees the comments, with no box.
- Every refresh of an open overview makes one more GET (the notes), every `pollIntervalSeconds` while the tab is visible.
- A long description pushes CI and Merge status down the page, as it does in GitLab.
- Comment markdown (code, lists, links) shows as source text.
