# Merge request view (phase 1: view only)

Branch `feat/merge-request-view` · base `60bea38` · status: draft for approval

## 1. Summary

The extension gets a second view, **Merge Requests**, and a **merge request overview** tab. The view lists, for each account, the open merge requests waiting for the user's review, assigned to them, or created by them. The overview tab shows one merge request: its header, merge status, CI (head pipeline and jobs), description, commits, comment count and sidebar. A merge request opens from the view, from a pipeline whose ref is a merge request, from a pasted URL, or from a `vscode://` link.

Phase 1 is view only. Every request it adds is a GET, so a `read_api` token is enough.

> **Later changes:** 2.2.0 added Approve, Revoke Approval and Merge, with an `api` token (ADR 0015 in `docs/adr/`). 2.3.0 shows the comments with a box to add one, lays the overview out like GitLab's page (Description, CI, Merge status, Commits, Comments; Assignees before Reviewers) and shows the whole description, with no Show More (ADR 0016). Show More and Show Less came back after that, for a long description (ADR 0017). Where this spec says otherwise, those ADRs take over; the rest of the spec stands. A merge request row also names its author, except in Created by me, and a merge request pipeline in the Pipelines view shows its merge request's title and author (`DESIGN.md`, "Merge request in a tree row"); §9.1 and §9.2 show that.

Terms follow `GLOSSARY.md`; UI rules follow `DESIGN.md`.

## 2. Decisions (settled with the user, 2026-12-02)

1. **(ADR)** Built inside this extension, not as a separate one. `name` stays `gitlab-pipelines-multi`. The publisher was renamed once, from `dabz` to `danglebz`, on 2026-12-02 (ADR 0007), so the extension ID is `danglebz.gitlab-pipelines-multi`; accounts (globalState) and tokens (SecretStorage) are scoped to that ID, so users add their accounts again once after the rename, and the ID must not change again. Merge request code lives in its own modules.
2. Scope is phase 1, view only. Write actions (comment, merge, rebase, close) and diff review are out of scope.
3. A new view, "Merge Requests", sits below "Pipelines" in the same container. Under each account are three merge request groups: Review requested, Assigned to me and Created by me.
   - Only open merge requests are listed, at most 20 per group.
   - The view loads only while it is visible, and re-polls every `pollIntervalSeconds` while visible.
4. A pipeline whose ref is a merge request (shown as `!510`) gets an "Open Merge Request" inline button and context-menu item.
5. **Open Merge Request** is a palette command and also a URI handler, `vscode://danglebz.gitlab-pipelines-multi/mr?url=<encoded MR URL>`. The account is chosen by matching its base URL. If several accounts match, the account picker opens. If none matches, an error appears with an "Add Account" button. The token is sent only to the matched account's instance.
6. The merge request overview contains:
   - a header and toolbar (Refresh, Open in GitLab)
   - the merge status, as text only
   - CI: the head pipeline and its jobs by stage; clicking a job opens the existing job log
   - the description and commits
   - a sidebar: Reviewers (✓ when approved), Assignees, Labels and Milestone
7. Comments show as a count only, with a link to GitLab.
8. The description is GitLab-rendered HTML (`render_html=true`), sanitized. Images and attachments are not loaded; each becomes a link.
9. The overview opens one tab per merge request, titled `!<iid> <title>`.
   - While the tab is visible and the merge request is open, it refreshes every `pollIntervalSeconds`.
   - A merged or closed merge request does not refresh on its own.
10. The UI rules in `DESIGN.md` apply: wording, state words and icons, error and empty nodes.
11. `displayName` and the container title are unchanged. The package `description` gains "merge request overviews".

## 3. Rulings by the lead (please check)

| # | Ruling | Why | Cost if wrong |
|---|---|---|---|
| R1 | In the overview, Merge status and CI come before Description (ux deviation). | They answer "can I merge, is it green", which shouldn't sit below a long description. | One reorder in `mrPage.ts`. |
| R2 | Commits show the 20 most recent. With more, the heading is "Commits (20+)" and a "see all in GitLab" link follows. No total is shown, because GitLab may omit `x-total`. | One request, no counting. | Users can't see the total in VS Code. |
| R3 | The tab has no icon. | `iconPath` takes no codicon in engine 1.90, and `media/pipeline.svg` uses `currentColor`, which renders black and disappears on dark themes. | Cosmetic only. |
| R4 | The view uses `media/pipeline.svg` as its `icon`, like the Pipelines view. | A view `icon` is a file path; no new shipped asset. | Cosmetic only. |
| R5 | The new view is visible by default, not collapsed. | The user asked for it. | One manifest line (`"visibility": "collapsed"`). |
| R6 | The webview page is built in plain Node as HTML strings (`src/mrPage.ts`). A small inline script swaps the sections on update and keeps focus, scroll and the open stages. | Rendering stays testable with `node:test`, with no second bundle and no new shipped file. | A later move to client-side rendering. |
| R7 | The sanitizer is `sanitize-html`, bundled by esbuild into `dist/extension.js` and declared under devDependencies, like everything else in the bundle. | An allowlist sanitizer that runs in Node; no DOM needed. | Swapping the library touches only `sanitizeDescription`. |
| R8 | "See all in GitLab" for a group opens `<baseUrl>/dashboard/merge_requests?state=opened&` followed by one of `reviewer_username=<u>`, `assignee_username=<u>` or `author_username=<u>`. | GitLab's dashboard filters. Unverified on new GitLab versions, so it is on the manual check list. | The link lands on an unfiltered dashboard. |
| R9 | The pure status helpers move from `src/status.ts` to a new plain-Node module, `src/pipelineStatus.ts`. `status.ts` re-exports them, so no import changes. | `mrPage.ts` needs `statusText` and `aggregateStatus` without importing `vscode`. | None functionally. |
| R10 | Approvals are best effort. Any failure of the approvals request means no ✓, with no message. | Decision 6: "no ✓ and no error". | A reviewer's approval is silently missing on such instances. |
| R11 | When a `vscode://` link names a host with no account, the notification has no "Add Account" button. Add Account never takes a host or URL from a link or a pasted URL. | Security review: otherwise a link from a web page leads to a token prompt for a fake GitLab. Refines decision 5 for links only; a pasted URL keeps the button. | One extra step for a user who really meant to add that instance. |
| R12 | **Changes existing behaviour.** The client stops following redirects to another origin. `#send` uses `redirect: 'manual'` and follows at most 3 hops, only to the base URL's origin, or to the same host upgraded from http to https. Any other redirect is an error naming the host, and the token is not sent. This applies to the existing pipeline requests too. | Security review: Node's `fetch` forwards `PRIVATE-TOKEN` on a cross-origin redirect, so a login gateway in front of an instance would receive the token on every poll. | An instance that redirects its API to another host stops working until its account URL is updated to the final host. |
| R13 | A `description_html` over 256 KB is not sanitized. The page shows the escaped `description` cut to 256 KB, plus "Description too long — see it in GitLab". | Security review: sanitizing deeply nested HTML blocks the extension host for over a second on every refresh. | Very long descriptions are shown as plain text. |

## 4. Out of scope

- Write actions on merge requests: comment, merge, rebase, close, approve.
- The comment thread, diffs, inline comments and file changes.
- Notifications for merge request events.
- Merge requests in the Pipelines view, other than the pipeline button.
- Avatars, label colours and loading images from GitLab.
- New settings.
- Fixing existing UI mismatches (`tree.ts:141` and others), which are left for `/team-consistency`.
- Adding the link rule to other repositories' `CLAUDE.md`, which is a follow-up for the user.

## 5. Acceptance criteria

Each criterion lists the seam that proves it (see §11).

- **AC-1:** For each account, the Merge Requests view shows three merge request groups in this order: "Review requested", "Assigned to me" and "Created by me".
  - Each lists the user's open merge requests, most recently updated first, at most 20.
  - A group with more shows a last node, "Showing the 20 most recent — see all in GitLab", that opens the dashboard URL from R8.
  - The requests are exactly those in §7.2. Proved at S2, plus manual check M1.
- **AC-2:** The view requests nothing while it is hidden.
  - When it becomes visible it loads.
  - While it is visible it re-polls every `pollIntervalSeconds`.
  - "Refresh Merge Requests" reloads it now. Run while the view is hidden, it reveals the view, which then loads.
  - While the window is unfocused the view doesn't poll; the first focus after a skipped poll reloads it. (The overview tab keeps AC-10's rule.)
  - Proved by manual check M2.
- **AC-3:** A pipeline whose ref is `refs/merge-requests/<iid>/(head|merge|train)` gets the `mr` flag in its `contextValue`, and that flag alone shows "Open Merge Request" as an inline button and a context-menu item. The command opens the overview for that iid in the pipeline's project. Proved at S1 (`mergeRequestIidFromRef`), S4 (menus) and manual check M3.
- **AC-4:** "Open Merge Request" with no argument shows the input box from §9.6.
  - Validation reads "Not a merge request URL", and shows nothing while the field is empty.
  - The URL is matched to accounts per §7.3.
  - One match opens the overview.
  - Several matches (same base URL) open the account picker.
  - No match shows the no-account notification with an "Add Account" button.
  - Esc anywhere closes silently.
  - Proved at S1, plus manual check M4.
- **AC-5:** `vscode://danglebz.gitlab-pipelines-multi/mr?url=<encoded URL>` follows AC-4 without the input box.
  - A URI whose path is not `/mr`, or whose `url` is missing or not a merge request URL, shows "Could not open the link — not a merge request URL".
  - A link whose host has no account shows the no-account notification with no button (R11).
  - `activationEvents` contains `onUri`.
  - Proved at S1 (`mergeRequestUrlFromUri`), S4 and manual check M5.
- **AC-6:** `loadMergeRequestDetail` sends exactly the requests in §7.2 and returns a `MergeRequestDetail`.
  - A failure of the merge request request rejects with the `GitLabError`.
  - A failure of commits sets `commitsError`, and a failure of jobs sets `jobsError`.
  - Any failure of approvals leaves `approvedBy` undefined.
  - With no head pipeline, it requests no jobs.
  - Proved at S2.
- **AC-7:** The overview renders the sections, states and exact strings in §9.3–9.6 from a `MergeRequestDetail`. Merge status lines follow §9.5 for every key, including unknown keys and the legacy fallback. Proved at S3.
- **AC-8:** The description is sanitized per §8.2: no script runs, nothing loads from outside the page, and images become "Image: …" links.
  - Every `href` on the page is built by `safeHref`. Each is an absolute `http` or `https` URL, a `mailto:` with no query, or `#…`.
  - Every other GitLab-supplied or server-supplied string, including error messages, is escaped with `escapeHtml`. That covers attribute values.
  - The page carries the CSP in §8.1 with a fresh nonce per panel.
  - Proved at S3.
- **AC-9:** A merge request has at most one overview tab, whether it is opened from the view, a pipeline, a URL or a link. Opening it again reveals the existing tab. The tab title is `!<iid>` while loading and `!<iid> <title>` after. Proved at S1 (`overviewKey`) and manual check M6.
- **AC-10:** Refresh behaviour:
  - While the tab is visible and the merge request is open or draft, it refreshes every `pollIntervalSeconds`.
  - It does not refresh while hidden, or when the merge request is merged or closed.
  - When a load returns a merge status still being computed (`unchecked`, `checking` or `preparing`) for an open merge request, it loads again after 3 s and, if still computing, after 10 s more, then falls back to the normal interval. At most two such quick re-checks per merge request until the status settles; only while the tab is visible (finding F37).
  - Refresh while a load is in flight starts no second request.
  - An answer that arrives after the tab closed, or after a newer load started, is dropped.
  - If the account is removed, the tab shows "This account has been removed" and stops.
  - Proved by manual check M7.
- **AC-11:** A first load that fails shows the error panel for its cause (§9.4). A refresh that fails keeps the data and shows the banner. On 401, both offer "Update Token", which runs the existing Update Token flow for that account and then reloads. Proved at S3 (rendering) and S2 (error kinds).
- **AC-12:** Every request the feature adds is a GET to the matched account's base URL. The token never appears in the page HTML, in a message to the webview or in any log.
  - No client request, old or new, follows a redirect to another origin (R12). A 3xx to another origin fails with "Redirected to <host> — the token is not sent there; SSO or Cloudflare Access may be in the way", and the other host receives no `PRIVATE-TOKEN`.
  - Proved at S2 (method and host recorded by the fake server; a second fake server on another port must see no token) and S3 (the rendered HTML does not contain the token).
- **AC-13:** The manifest:
  - declares the view, the two new commands, the menus and `when` clauses, and the welcome text in §9.1–9.2
  - adds `onUri` to `activationEvents`
  - gives the package `description` from §9.6
  - ships exactly the six runtime files plus `LICENSE.md` (ADR 0008)
  - Proved at S4.
- **AC-14:** The README documents:
  - the Merge Requests view and the overview
  - "Open Merge Request" and the `vscode://danglebz.gitlab-pipelines-multi/mr?url=` link format
  - that `read_api` is enough to view merge requests
  - Proved at S4 (README text).
- **AC-15:** `pnpm smoke` also requests, for each instance, the three merge request groups and the detail of the first merge request it finds, using GETs only. Proved at S5 (manual, live).

## 6. Global constraints (verbatim from CLAUDE.md, plus this feature's own)

- `src/gitlab.ts`, `src/logFormat.ts`, `src/util.ts` and `src/leader.ts` must not import `vscode`, because `pnpm test` and `pnpm smoke` run them in plain Node. `pnpm lint` enforces this, including imports of other `src` modules
- Relative imports keep the `.ts` extension (`./gitlab.ts`). `pnpm lint` enforces this
- Tokens live only in SecretStorage (`src/accounts.ts`). They never go in settings, globalState, logs or test fixtures
- `pnpm smoke` makes GET requests only. Never add retry, cancel or play calls to it
- Write actions (retry, cancel, play) stay gated on `;rw;` in the tree item's `contextValue` and on `gitlabPipelines.confirmActions`
- A new setting goes in three places: `package.json` `contributes.configuration`, `src/config.ts` and the Settings table in README
- UI strings, comments and test data are in English
- Only the files allowlisted in `.vscodeignore` ship in the `.vsix`. A new runtime file needs a `!` line there, and `test/package.acceptance.test.ts` guards the list
- Nothing in the package mentions internal hostnames, home paths or company names. `README.md` has no relative links or images (`vsce package` fails on them without a `repository` field)
- Commit messages follow Conventional Commits. Never edit `version` or add CHANGELOG entries by hand
- `dist/` and `*.vsix` are build output (gitignored). Never commit them
- (feature) `src/mergeRequest.ts`, `src/mrPage.ts` and `src/pipelineStatus.ts` are plain-Node modules too: no `vscode` import, directly or through another `src` module. `.oxlintrc.json` enforces it
- (feature) Every request this feature adds is a GET
- (feature) The token is sent only to the base URL of the account the merge request was matched to
- (feature) The webview gets no token and no URL to hand back. Messages from the webview carry only the ids in §7.6, and the extension opens nothing the webview names
- (feature) GitLab-supplied and server-supplied text reaches the page only through `escapeHtml`, or, for the description, through `sanitizeDescription`. Every attribute value is double-quoted and escaped
- (feature) Every `href` on the page comes from `safeHref`
- (feature) The client never follows a redirect to another origin, and never sends the token to one (R12)
- (feature) Add Account never takes a host or URL from a link or a pasted URL (R11)
- (feature) Tree tooltips stay plain strings, never `MarkdownString`
- (feature) Test data uses `gitlab.example.com`, `acme/…` paths and made-up users; no real hostnames or tokens

## 7. Contract

### 7.1 Modules and owners

| File | Owner | Kind | Purpose |
|---|---|---|---|
| `src/gitlab.ts` | backend | plain Node | New types, four client methods, `GitLabError.kind`, unreadable-JSON handling |
| `src/mergeRequest.ts` (new) | backend | plain Node | URL matching, the URI-handler parser, display state, merge status key, `loadMergeRequestDetail`, `overviewKey`, `dashboardUrl` |
| `src/util.ts` | backend | plain Node | `mergeRequestIidFromRef` |
| `src/pipelineStatus.ts` (new) | frontend | plain Node | Pure status helpers moved from `status.ts` (R9) |
| `src/mrPage.ts` (new) | frontend | plain Node | Overview HTML: shell, sections, sanitizer, merge status copy |
| `src/mrTree.ts` (new) | frontend | vscode | `MergeRequestTree` for view `gitlabPipelines.mergeRequests` |
| `src/mrOverview.ts` (new) | frontend | vscode | `MergeRequestOverview` webview panel manager |
| `src/status.ts`, `src/tree.ts`, `src/commands.ts`, `src/extension.ts`, `package.json` `contributes` | frontend | vscode | Wiring |
| `package.json` (`description`, `activationEvents`, `devDependencies`), `pnpm-lock.yaml`, `.oxlintrc.json`, `esbuild.mjs` | sre | | Manifest metadata, dependency, lint override |
| `test/fakeGitLab.ts` (new), `test/mergeRequest.acceptance.test.ts` (new), `test/package.acceptance.test.ts`, `scripts/smoke.ts` | qa | | Acceptance tests, smoke |
| `test/mergeRequest.test.ts` (new) | backend | | Unit tests for `gitlab.ts` additions and `mergeRequest.ts` |
| `test/mrPage.test.ts` (new) | frontend | | Unit tests for `mrPage.ts` and `pipelineStatus.ts` |
| `README.md`, `docs/adr/0005-…` | tech-writer | | Docs at wrap-up |

### 7.2 GitLab requests (all GET, relative to `<baseUrl>/api/v4/`)

`<p>` is a numeric project id, or `encodeURIComponent(path_with_namespace)` for a project path. `<iid>` must be a positive safe integer; anything else throws before a request is sent.

| Client method | Request | Notes |
|---|---|---|
| `listMyMergeRequests('review_requested', u, 20)` | `merge_requests?scope=all&reviewer_username=<u>&state=opened&order_by=updated_at&sort=desc&per_page=20` | `reviewer_username` works on older instances, unlike `scope=reviews_for_me` |
| `listMyMergeRequests('assigned', u, 20)` | `merge_requests?scope=assigned_to_me&state=opened&order_by=updated_at&sort=desc&per_page=20` | |
| `listMyMergeRequests('created', u, 20)` | `merge_requests?scope=created_by_me&state=opened&order_by=updated_at&sort=desc&per_page=20` | |
| `getMergeRequest(p, iid)` | `projects/<p>/merge_requests/<iid>?render_html=true&with_merge_status_recheck=true` | Adds `title_html` and `description_html`; GitLab documents the recheck parameter for the list endpoints only; the single endpoint already starts an asynchronous merge status check on every GET, so the real status arrives on the next request. The quick re-check in AC-10 makes that request come within seconds (finding F37) |
| `listMergeRequestCommits(p, iid, 20)` | `projects/<p>/merge_requests/<iid>/commits?per_page=20&page=1` | |
| `getMergeRequestApprovals(p, iid)` | `projects/<p>/merge_requests/<iid>/approvals` | Available on all tiers. Any error → `undefined` |
| existing `listPipelineJobs(pipeline.project_id, pipeline.id)` | unchanged | Uses the pipeline's own project (fork merge requests) |

For lists, `more` is true when the response has a non-empty `x-next-page` header.

**Redirects (R12, every request, old and new).** `#send` calls `fetch` with `redirect: 'manual'`.
- On a 3xx with a `Location`, it resolves `new URL(location, requestUrl)`.
- It follows the redirect only when the target's origin equals the base URL's origin, or is the same host and port upgraded from `http:` to `https:`. It follows at most 3 hops with the same headers.
- A GET follows only 301, 302, 303, 307 and 308; any other 3xx is an HTTP error, whatever its `Location` says, and nothing is requested from that location (finding F25). A POST (retry, cancel, play) follows only 307 and 308, which keep the method. The origin check comes first (a redirect to another origin always gets the "Redirected to <host>" error). Any other same-origin 3xx answer with a `Location` to a POST (301, 302, 303, 300, 304 …) throws `new GitLabError('GitLab answered with a redirect — the action was not sent again', status, 'redirect')`, so an action never runs twice (finding F15).
- Any other redirect throws `new GitLabError('Redirected to <target host> — the token is not sent there; SSO or Cloudflare Access may be in the way', status, 'redirect')`.
- More than 3 hops throws `'Too many redirects'` with kind `'redirect'`.

### 7.3 Types and functions

```ts
// src/gitlab.ts (backend)
export type GitLabErrorKind = 'http' | 'network' | 'notJson' | 'unreadable' | 'redirect';
export class GitLabError extends Error {
  readonly status: number | undefined;
  readonly kind: GitLabErrorKind;             // new; default: status === undefined ? 'network' : 'http'
  constructor(message: string, status: number | undefined, kind?: GitLabErrorKind);
}
// #json: a non-JSON content type throws kind 'notJson' (message unchanged); a JSON body that fails to parse
// throws new GitLabError('GitLab sent a response that could not be read', res.status, 'unreadable').

export interface GlMergeRequest {
  id: number; iid: number; project_id: number;
  title: string; state: string;               // 'opened' | 'closed' | 'merged' | 'locked'
  draft?: boolean; work_in_progress?: boolean;
  author: GlUser;
  source_branch: string; target_branch: string;
  created_at: string; updated_at: string;
  web_url: string;
  references?: { short: string; relative: string; full: string };
  user_notes_count?: number;
  has_conflicts?: boolean;
  merge_status?: string;
  detailed_merge_status?: string;
}
export interface GlMilestone { id: number; title: string; web_url?: string }
export interface GlMergeRequestDetail extends GlMergeRequest {
  title_html?: string;
  description?: string | null;
  description_html?: string | null;
  source_project_id?: number;
  sha?: string;
  head_pipeline?: GlPipelineDetail | null;
  pipeline?: GlPipelineDetail | null;          // older instances
  reviewers?: GlUser[];
  assignees?: GlUser[];
  labels?: string[];
  milestone?: GlMilestone | null;
  merged_at?: string | null;
  closed_at?: string | null;
}
export interface GlCommit { id: string; short_id: string; title: string; author_name: string; authored_date?: string; created_at: string; web_url?: string }
export interface GlApprovals { approved?: boolean; approved_by: Array<{ user: GlUser }> }
export type MergeRequestGroup = 'review_requested' | 'assigned' | 'created';
export interface Page<T> { items: T[]; more: boolean }

// GitLabClient (new methods)
listMyMergeRequests(group: MergeRequestGroup, username: string, perPage?: number): Promise<Page<GlMergeRequest>>; // perPage default 20
getMergeRequest(project: number | string, iid: number): Promise<GlMergeRequestDetail>;
listMergeRequestCommits(project: number | string, iid: number, perPage?: number): Promise<Page<GlCommit>>;   // default 20
getMergeRequestApprovals(project: number | string, iid: number): Promise<GlApprovals | undefined>;
```

```ts
// src/util.ts (backend)
/** "refs/merge-requests/510/head" (also /merge, /train) -> 510; anything else -> undefined. */
export function mergeRequestIidFromRef(ref: string): number | undefined;
```

```ts
// src/mergeRequest.ts (backend, plain Node)
export interface MergeRequestRef { project: number | string; iid: number }   // project id, or path_with_namespace
export interface AccountRef { id: string; baseUrl: string }
export interface UrlMatch { accountId: string; projectPath: string }
export interface MergeRequestUrl { iid: number; host: string; candidates: UrlMatch[] }

/** True for an http(s) URL whose path contains `/<project path>/-/merge_requests/<digits>`, then the end, `/`, `?` or `#`. */
export function isMergeRequestUrl(input: string): boolean;
/** undefined: not a merge request URL. candidates []: no account for that instance (host is for the message). */
export function matchMergeRequestUrl(input: string, accounts: readonly AccountRef[]): MergeRequestUrl | undefined;
/**
 * URI handler: path must be "/mr" and the query must have `url`; returns that url, or undefined.
 * `query` is `vscode.Uri.query`, which VS Code has already percent-decoded once:
 * `?url=https%3A%2F%2Fh%2Fa%2Fb%2F-%2Fmerge_requests%2F1%3Ftab%3Dx%26y%3D1` arrives as
 * `url=https://h/a/b/-/merge_requests/1?tab=x&y=1`. Everything after the first `url=`, up to the end, is the URL.
 */
export function mergeRequestUrlFromUri(path: string, query: string): string | undefined;

export type MergeRequestDisplayState = 'open' | 'draft' | 'merged' | 'closed';
export function displayState(mr: GlMergeRequest): MergeRequestDisplayState;  // opened/locked + (draft || work_in_progress) -> draft
/** 'not_open' when not opened/locked; else detailed_merge_status; legacy fallback per §9.5. */
export function mergeStatusKey(mr: GlMergeRequestDetail): string;

export interface MergeRequestDetail {
  mr: GlMergeRequestDetail;
  projectPath: string;                         // projectPathFromWebUrl(mr.web_url, baseUrl) ?? references.full minus "!<iid>"
  pipeline: GlPipelineDetail | undefined;      // head_pipeline ?? pipeline ?? undefined
  jobs: GlJob[]; jobsError?: string;           // [] and no request when there is no pipeline
  commits: GlCommit[]; moreCommits: boolean; commitsError?: string;
  approvedBy: GlUser[] | undefined;            // undefined when approvals could not be read
  fetchedAt: number;
}
/** The merge request first (its errors reject), then commits, approvals and jobs in parallel. Entries that aren't objects are
 *  dropped from commits, jobs, approvedBy, mr.reviewers and mr.assignees, and mr.labels keeps only strings (finding F27). */
export function loadMergeRequestDetail(client: GitLabClient, ref: MergeRequestRef): Promise<MergeRequestDetail>;

export function overviewKey(accountId: string, projectId: number, iid: number): string;      // `${accountId}:${projectId}:${iid}`
export function dashboardUrl(baseUrl: string, group: MergeRequestGroup, username: string): string; // R8
```

**URL matching rules** for `matchMergeRequestUrl`:
- Trim the input.
- Parse it with `URL`. Reject a parse failure, a scheme other than http or https, or a URL with userinfo.
- Matching uses the parsed `u.protocol + '//' + u.host + u.pathname`, never the raw input string.
- An account matches when that string starts with `normalizeBaseUrl(account.baseUrl) + '/'`. The host comparison is case-insensitive, as `URL` gives it, and the port is part of the host.
- `projectPath` is the part after that prefix, up to the first `/-/`, which must be followed by `merge_requests/<digits>`.
  - It is percent-decoded once. A `URIError` means not a merge request URL.
  - It must be non-empty and have no empty segment.
  - It is re-encoded as one segment (`encodeURIComponent`) when used in a request.
- When several base URLs match (for example `https://h` and `https://h/gitlab`), only the longest counts. Every account with that base URL is a candidate.
- Suffixes such as `/diffs`, `/commits`, `?tab=…` and `#note_…` are ignored.

### 7.4 Pure status helpers (frontend, R9)

`src/pipelineStatus.ts` exports `isActive`, `isTerminal`, `statusText`, `aggregateStatus` and `sourceLabel`, with today's behaviour unchanged. `src/status.ts` keeps `statusIcon` and re-exports the rest.

### 7.5 Page rendering (frontend, plain Node)

```ts
// src/mrPage.ts
export type LoadErrorKind = 'auth' | 'notFound' | 'network' | 'notJson' | 'other' | 'removed';
export interface LoadError { kind: LoadErrorKind; message: string }   // from errorMessage(e); kind from GitLabError status/kind
export function loadErrorFrom(e: unknown): LoadError;   // 401 auth; 403/404 notFound; kind network; kind notJson/unreadable/redirect -> notJson; else other

export interface OverviewState {
  accountLabel: string;
  baseUrl: string;
  iid: number;
  /** Known before the first load: the pasted/linked URL (already matched to the account), mr.web_url from the view, or `<project web_url>/-/merge_requests/<iid>` from a pipeline. Rendered only through safeHref. */
  webUrl?: string;
  detail?: MergeRequestDetail;      // undefined until the first successful load
  error?: LoadError;                // set when the last load failed
  refreshing: boolean;
  lastUpdated?: number;             // ms epoch of the last successful load
  now: number;                      // for "2h ago"; injected for tests
}
export interface Sections { title: string; banner: string; header: string; main: string; aside: string }
export function renderShell(nonce: string): string;             // full document: CSP (§8.1), styles, inline script, empty containers
export function renderSections(state: OverviewState): Sections;  // §9.3–9.5
export function sanitizeDescription(html: string, baseUrl: string): string;  // §8.2; memoized by (html, baseUrl), last 20 entries
export function mergeStatusLine(key: string, mr: GlMergeRequestDetail): { text: string; tone: 'ok' | 'wait' | 'blocked' };
/** Encodes & < > " ' as entities. Used for every text node and every (double-quoted) attribute value. */
export function escapeHtml(s: string): string;
/**
 * The only way an href is built, for description links and for URLs from GitLab data (web_url and so on).
 * new URL(raw.trim(), baseUrl + '/'); keeps http:, https:, or mailto: with the query removed (a mailto whose address contains %3F, %26, %0D or %0A, any case, is rejected); a raw value
 * that doesn't start with a scheme and resolves off the base URL's origin (`//evil`, `/\evil`, `\\evil`) is rejected;
 * `#…` fragments pass as they are. Returns url.href, or undefined when rejected (then no href is written).
 */
export function safeHref(raw: string, baseUrl: string): string | undefined;
/** safeHref whose result is on the account's own origin, else undefined (findings F20, F29). Used for every link built
 *  from GitLab data (page links, Open in GitLab in the tree, notification buttons); description links keep safeHref.
 *  Origin only (scheme, host, port): a sub-path is not enforced, and an http:// account gets no links to https:// pages. */
export function accountHref(raw: string, baseUrl: string): string | undefined;
/** The §7.6 gate, as a pure function (finding F16). undefined = ignore the message. */
export type AcceptedMessage = { type: 'ready' } | { type: 'refresh' } | { type: 'openJobLog'; jobId: number } | { type: 'updateToken' };
export function acceptMessage(msg: unknown, state: { jobIds: ReadonlySet<number>; errorKind?: LoadErrorKind; removed: boolean }): AcceptedMessage | undefined;
```

`Sections.title` and `announce` are plain text. The page script sets them with `document.title` or `textContent`, never `innerHTML`. The script builds selectors from `data-stage` and `data-job` with `CSS.escape`.

### 7.6 Webview messages

From the extension to the webview:
- `{ type: 'update', sections: Partial<Sections>, announce?: string }`. After `ready` it carries every section; otherwise only the sections that changed since the last post, and nothing is posted when none changed. `announce` is "Last updated HH:MM:SS", sent after a manual refresh only.

From the webview to the extension.
- **Validation:** a message is accepted only when `typeof msg === 'object' && msg !== null` and `msg.type` is one of the four below. Anything else is ignored. Once the account is removed, every message except `ready` is ignored (`ready` still gets the removed-account panel, so a re-shown tab isn't blank).
- `{ type: 'ready' }`: the extension posts the latest `update`. This also covers re-showing a hidden tab, because `retainContextWhenHidden` is false.
- `{ type: 'refresh' }`: ignored while a load is in flight.
- `{ type: 'openJobLog', jobId: number }`: honoured only if `Number.isSafeInteger(msg.jobId)` and some job in the current `detail.jobs` has `id === msg.jobId`. It opens `logs.open(accountId, job.pipeline.project_id, job.id, job.name)`.
- `{ type: 'updateToken' }`: honoured only while the current error has kind `auth`. It runs `gitlabPipelines.updateToken` for this account, then reloads.

Links (Open in GitLab, pipeline, commits, comments, milestone, description links) are plain `<a href>` elements whose `href` comes from `safeHref`. VS Code's own link handling opens them.

VS Code opens `http`, `https`, `mailto`, `vscode` and `vscode-insiders` links from a webview whatever `enableCommandUris` says. That is why `safeHref` is the only gate, and why it drops `vscode:`.

### 7.7 Frontend classes

```ts
// src/mrTree.ts
export const MR_VIEW_ID = 'gitlabPipelines.mergeRequests';
export class MergeRequestTree implements vscode.TreeDataProvider<MrNode>, vscode.Disposable {
  constructor(store: AccountStore);
  setVisible(visible: boolean): void;  // load when it becomes visible; poll timer only while visible
  refresh(): Promise<void>;
}
// MrNode kinds: 'mraccount' | 'mrgroup' | 'mr' | 'info'; contextValue 'mr;' and 'mrgroup;'
// node ids: `mra:<accountId>`, `mrg:<accountId>:<group>`, `mr:<accountId>:<group>:<projectId>:<iid>`

// src/mrOverview.ts
export class MergeRequestOverview implements vscode.Disposable {
  constructor(store: AccountStore, logs: JobLogProvider);
  /** Path refs resolve the project id first (notification progress "Opening !<iid>…"; window progress before 2.2.0), then reveal or create the panel by overviewKey. */
  open(accountId: string, ref: MergeRequestRef): Promise<void>;
}
```

`commands.ts`:
- `gitlabPipelines.openMergeRequest(n?)`:
  - with no node, it prompts (AC-4)
  - with a pipeline node flagged `mr`, it opens `{ project: entry.project.id, iid }`
  - with an `mr` node, it opens `{ project: mr.project_id, iid }`
- `gitlabPipelines.mr.refresh` reloads the Merge Requests view.
- `openInBrowser` also handles `mr` (`web_url`) and `mrgroup` (`dashboardUrl`).
- The URI handler and the command share one function: `openMergeRequestUrl(url, { fromLink: boolean })`.

`extension.ts`:
- creates the view with `showCollapseAll: true` and wires `onDidChangeVisibility` to `setVisible`
- registers `vscode.window.registerUriHandler`
- adds `mrTree` and `overview` to `ExtensionApi`

## 8. Security

### 8.1 Webview

- Options: `enableScripts: true`, `enableForms: false`, `enableCommandUris: false`, `localResourceRoots: []`, `retainContextWhenHidden: false`.
- CSP (exact): `default-src 'none'; style-src 'nonce-<nonce>'; script-src 'nonce-<nonce>'; img-src data:; base-uri 'none'; form-action 'none';`
- The CSP `<meta>` is the first child of `<head>`.
- The nonce is 16+ random bytes per panel, base64.
- There is one inline `<style>` and one inline `<script>`, both carrying the nonce. No inline event handlers.

### 8.2 `sanitizeDescription(html, baseUrl)`

- **Allowed tags:** `p br hr h1-h6 strong b em i del s ins sub sup blockquote code pre kbd ul ol li dl dt dd table thead tbody tr th td a span details summary`.
- **Allowed attributes:** `a[href title]`, `th/td[align colspan rowspan]`, `ol[start]`, `code/pre[lang]`, `details[open]`. Nothing else: no `class`, no `style`, no `id`, no `data-*`, no event handlers.
- **Library:** `sanitize-html` ≥ 2.12.1 (CVE-2024-21501), with `allowProtocolRelative: false` and `nestingLimit: 100`.
- **Links:**
  - Every `href` goes through `safeHref(raw, baseUrl)` (§7.5). When it returns undefined, the `<a>` keeps its text and loses its `href`.
  - This means only `http`, `https`, a query-less `mailto` (rejected when its address contains `%3F`, `%26`, `%0D` or `%0A`, any case) and `#…` survive. A relative `href` such as `/acme/api/-/issues/1` becomes absolute on the instance. `//evil.example`, `/\evil.example` and `\\evil.example` are dropped, as are `javascript:`, `data:`, `vbscript:`, `command:`, `file:` and `vscode:`.
  - Each link gets `rel="noopener noreferrer"`.
- **Images:**
  - The image URL is `data-src` when `src` starts with `data:` (GitLab's lazy loading), else `src`.
  - `<img>` becomes `<a href="<safeHref(image URL)>">Image: <alt or file name></a>`. When `safeHref` rejects the URL, it becomes the plain text `Image: <alt or file name>`.
  - An `<a>` whose only child is an `<img>` is unwrapped first, so the result is never a link inside a link.
- **Dropped with their content:** `script style iframe object embed form input button textarea select svg math video audio source picture link meta base`.
- **Size (R13):** a `description_html` over 256 KB (UTF-16 length over 262,144), or with more than 20,000 `<` characters, is not sanitized. The parser's cost grows with the square of nesting depth, and a crafted description under 256 KB measured about 2 s. The page shows `escapeHtml(description)` cut to 262,144 characters in a `<pre>`, plus "Description too long — see it in GitLab" linking to the merge request.

### 8.3 Threat model

| Threat | Mitigation | Test |
|---|---|---|
| A crafted URL sends the token elsewhere (lookalike host `gitlab.example.com.evil.example`, userinfo `gitlab.example.com@evil.example`, other port, other scheme, path tricks) | Strict prefix match (§7.3). Requests go through the matched account's client only. Project paths are encoded as one segment, and the iid is an integer | S1, S2 |
| A malicious merge request (title, description, labels, branch names, usernames, commit titles) runs script in the webview | Escaping, `sanitizeDescription`, the CSP with a nonce, no command URIs | S3 |
| The webview asks the extension to open an arbitrary URL or command | The message allowlist (§7.6). `jobId` is checked against loaded data. The extension never opens a URL from a message | S3 (script has no URL-carrying message), review |
| A tracking pixel or remote load from the description | `img-src data:` only, and images become links | S3 |
| A web page fires the `vscode://` link | The effect is limited to a view-only tab for a merge request on a configured instance. Nothing is written | M5 |
| Anyone with an account on a shared configured instance makes a link render their merge request in the victim's VS Code. VS Code's URI prompt goes away once "do not ask again" is ticked, so it may need no click | §8.2 and the CSP are the only barrier, so they are tested hard (RF-2) | S3 |
| A link to an unknown host leads to Add Account, then to a token page on a fake GitLab | No button on that notification. Add Account never takes a host from a link or a pasted URL (R11) | M5, review |
| A redirect from the instance (a login gateway, a misconfigured proxy) carries the token to another host | `redirect: 'manual'`; follow same origin, or the same host's http→https upgrade, only (R12) | S2 |
| An attribute value breaks out (`data-stage` from `.gitlab-ci.yml`, a display name in `title`) and injects a fake "re-enter your token" form | `escapeHtml` encodes `& < > " '`; double-quoted attributes; `form-action 'none'` | S3 |
| A deeply nested description blocks the extension host | The 256 KB cap, `nestingLimit: 100`, memoization (R13) | S3 |
| A compromised page opens the token prompt at will | `updateToken` is honoured only while the current error is `auth` (§7.6) | review |
| The token leaks into the page, logs or state | The page model holds no token | S3 (HTML has no token), review |

## 9. UI

### 9.1 Merge Requests view (`gitlabPipelines.mergeRequests`)

The view is named "Merge Requests", with `contextualTitle` "GitLab Pipelines" and `icon` `media/pipeline.svg`. It is listed after the Pipelines view.

| Node | Label | Description | Icon | Tooltip / other |
|---|---|---|---|---|
| Account | account label, expanded | `@username` | `server`. On a 401, `warning` in `list.warningForeground`. On first load, `loading~spin` | `baseUrl`, then `@username` |
| Group | "Review requested" (expanded), "Assigned to me" (expanded), "Created by me" (collapsed) | the count: `3`, `0` or `20+` | `git-pull-request` | `<group label>`, then `3 open merge requests`, `1 open merge request`, `No open merge requests` or `20+ open merge requests` |
| Merge request | `!510 Fix retry button state` (title unchanged) | `draft · ` (drafts only), then the author's display name (`@username` without one; not in Created by me), then `<last two path segments> · <timeAgo(updated_at)>` | `git-pull-request`, or `git-pull-request-draft` for drafts | See below. Click opens the overview |
| Overflow | "Showing the 20 most recent — see all in GitLab" | | `link-external` | `Showing the 20 most recent`, then `Click to open the full list in GitLab`. Click opens `dashboardUrl` |
| Loading | "Loading…" | | `loading~spin` | Only child of the account until its first result |
| Empty group | "No merge requests" | | `info` | |
| Error | the error message | "click to update the token" (401 only) | `warning` in `list.warningForeground` | Tooltip is the message. Click runs Update Token on 401 only. It is the first child of the account, with the last good groups below it |

The merge request tooltip is these lines, joined with `\n`:

```
!510 Fix retry button state
acme/sub/api
State: open
By Jane Doe (@jane)
feature/retry-fix → main
Updated: <fmtDate(updated_at)>
Click to open the overview
```

The `State:` line is `State: draft` for drafts. The `By` line is `By @jane` when GitLab sends no display name, and is left out when it sends no author.

**Accessibility:** `accessibilityInformation` is set on two node types.
- Merge request: `!510 Fix retry button state, open, by Jane Doe, acme/api, updated 2h ago` (no `by` in Created by me).
- Group: `Review requested, 3 merge requests`.

**Menus:**
- Merge request node:
  - inline: Open in GitLab, `inline@9`
  - context menu: Open Merge Request, `1_open@1`, and Open in GitLab, `1_open@2`
- Group node: context menu Open in GitLab, `1_open@2`.
- Title bar:
  - Open Merge Request, `navigation@1`, and Refresh Merge Requests, `navigation@2`
  - overflow menu: Add Account, `1_accounts@1`, and Settings, `2_settings@1`

**Welcome text** (shown when `!gitlabPipelines.hasAccounts`): `No GitLab accounts yet.\n[Add Account](command:gitlabPipelines.addAccount)\nA token with \`read_api\` is enough to view merge requests.`

### 9.2 Pipelines view addition

A pipeline with the `mr` flag gets:
- the inline item `gitlabPipelines.openMergeRequest` at `inline@5`, between cancel (`@2`) and Open in GitLab (`@9`)
- the context-menu item at `1_open@3`

Both use the `when` clause `view == gitlabPipelines.dashboard && viewItem =~ /^pipeline;/ && viewItem =~ /;mr;/`. The icon is `$(git-pull-request)`.

Its row names the merge request once its title is known: label `!583 <title>`, description `<author> · #<pipeline iid> · <timeAgo(created_at)>` (a pipeline name first, when it has one), and the tooltip starts with the label and `By <name> (@username)`. The dashboard asks for the titles of the shown projects in one GET per project (`GET /projects/:id/merge_requests?iids[]=…&state=all`) and keeps each for 5 minutes. Until then, or when that GET fails, the row stays `!583` with `#<pipeline iid> · MR · <age>`.

### 9.3 Merge request overview layout

DOM order, which is also the tab order:
1. `header`: the overline row with the toolbar icons, the `<h1>`, then the meta row with "Last updated"
2. `main`: Merge status, CI, Description, Commits, Comments
3. `aside aria-label="Merge request details"`: Reviewers, Assignees, Labels, Milestone

At 720 px and wider there are two columns with a 260 px sidebar. Below 720 px there is one column with the sidebar last. There is no CSS reordering.

```
Acme GitLab · acme/api                                                        [↻] [↗]
!510  Fix retry button state
[open]  By @jane · 2h ago · feature/retry-fix → main          Last updated 10:14:05
──────────────────────────────────────────────────┬──────────────────────
Merge status                                      │ Reviewers
 ○ Pipeline is still running                      │  @bob ✓
CI                                                │  @amy
 ✕ failed · Pipeline #1234 · 9m 40s · 2h ago      │ Assignees
 42 jobs — 39 passed, 2 failed, 1 manual          │  @jane
 ▸ ✓ build — passed · 12 jobs                     │ Labels
 ▾ ✕ test — failed · 24 jobs                      │  [bug] [backend]
     ✕ e2e:chrome    failed          3m 2s        │ Milestone
Description                                       │  v1.4
 …sanitized HTML…              [Show More]        │
Commits (3)                                       │
 Fix retry state  a1b2c3d4 · Jane · 2h ago        │
Comments                                          │
 4 comments · View comments in GitLab             │
```

- **Header:**
  - A muted overline, `<account label> · <projectPath>`.
  - `<h1>`: `!<iid> <title>`. The title is escaped text; `title_html` is not used.
  - A state pill: the lowercase word, in `--vscode-badge-*`.
  - The meta line: `By @<author> · <timeAgo(created_at)> · <source> → <target>`. The branches are in `<code>`. The arrow is `aria-hidden` and followed by a visually hidden "into".
  - Merged and closed add `· merged <timeAgo>` or `· closed <timeAgo>`.
- **Toolbar (user request, 2026-12-02):** Refresh and Open in GitLab are icon buttons (inline SVG: a circular arrow and an external-link arrow) at the right end of the overline row (`<account label> · <projectPath>`). Each has `aria-label` and `title` "Refresh" / "Open in GitLab", a 28 px target, and the focus outline. While refreshing, the Refresh icon spins (no spin under `prefers-reduced-motion`), the button is `aria-disabled`, and its label becomes "Refreshing…". `Last updated HH:MM:SS` (`toLocaleTimeString('en-GB')`) moves to the right end of the meta row (state pill, author, branches). Open in GitLab stays a link.
- **Merge status:** one line, a glyph plus the text from §9.5. Merged reads "Merged into <target>"; closed reads "Closed without merging".
- **CI:**
  - The summary row: the glyph and `statusText`, "Pipeline #<iid>" (a link), the duration and `timeAgo`.
  - The counts line, e.g. "42 jobs — 39 passed, 2 failed, 1 manual". Counts are in `statusText` words, in this order: passed, failed, allowed to fail, running, pending, manual, canceled, skipped, others. "failed" counts only jobs that aren't allowed to fail.
  - Each stage is a `<details data-stage="<name>">` whose summary reads `<glyph> <stage> — <statusText(aggregateStatus)> · <n> jobs`. For an active stage it reads `<done>/<n> jobs`, with "job" in the singular for 1. `<done>` counts jobs whose status is not active (`isActive`); a manual job counts as done, as in the tree.
  - Stages appear in pipeline order (job id order), as in the tree.
  - Passed and skipped stages start closed; others start open. Open state is kept across updates.
  - In a stage, failed and running jobs come first, then the rest by name with numeric collation.
  - A job is a `<button data-job="<id>">`, named by its glyph, its name, its `statusText` (or "allowed to fail") and its duration. Its `title` is "Click to open the log".
- **Description:**
  - The sanitized `description_html`. Without it, the escaped `description` in a `<pre>`. With neither, the muted text "No description".
  - Content taller than about 320 px is clamped, with a "Show More" / "Show Less" button (`aria-expanded`, `aria-controls`). This is handled in the page script.
  - Wide `pre` and tables scroll inside a focusable container (`tabindex="0"`, `aria-label`).
- **Commits:**
  - The heading is "Commits (<n>)", or "Commits (20+)" when there are more.
  - A row is the title, linked to `web_url` or `<mr project web_url>/-/commit/<id>`, then `short_id` in the editor font, the author and `timeAgo`.
  - With more, the last row is the link "Showing the 20 most recent commits — see all in GitLab", pointing to `<mr web_url>/commits`.
  - With none (and no error), the muted text "No commits".
- **Comments:** "4 comments" (or "1 comment") plus the link "View comments in GitLab", pointing to `<web_url>#notes`. With none, "No comments" plus the link "Comment in GitLab".
- **Sidebar:**
  - Each part has an `<h2>`.
  - People show as `@username`, with the display name in `title`.
  - A reviewer gets `✓` plus a visually hidden "approved" only when their approval is known.
  - Labels are neutral pills.
  - The milestone is a link when it has a `web_url`.
  - An empty part shows "None".

**Glyphs** are Unicode, with no new asset, always `aria-hidden` and next to the word. They take the colours of `status.ts` through `--vscode-*` variables.

| Glyph | Status | Colour variable |
|---|---|---|
| ✓ | passed | `testing-iconPassed` |
| ✕ | failed | `testing-iconFailed` |
| ! | allowed to fail | `list-warningForeground` |
| ● | running | `charts-blue` |
| ○ | pending, created, preparing, waiting for resource | `charts-yellow` |
| ○ | scheduled | `charts-purple` |
| ▷ | manual | `charts-purple` |
| ⊘ | canceled | `disabledForeground` |
| – | skipped | `disabledForeground` |

Merge status tones: ok ✓, wait ○, blocked !.

**Styling** uses only `--vscode-*` variables:
- font and foreground
- `editor-background` for the page, `descriptionForeground` for muted text, `widget-border` for dividers
- `textLink-*` for links, `button-secondary*` for buttons; the primary `button-*` only for Update Token
- `badge-*` for the pill
- `inputValidation-warning*` for the banner and the error panel
- `focusBorder` for the focus outline
- `contrastBorder` for borders in high contrast

### 9.4 States

| State | What the user sees |
|---|---|
| First load | Header `!<iid>`, and "Loading merge request…" in a `role="status"` region. The buttons are `aria-disabled`. |
| Refreshing | The content stays. The Refresh label becomes "Refreshing…" (`aria-disabled`, focus kept), and `main` is `aria-busy="true"`. The page script does both from a busy marker, so the error panel and banner HTML never change with `refreshing` (no re-announcement). |
| Load failed, no data | The error panel (`role="alert"`) replaces the sections. |
| Refresh failed, data shown | A banner above the sections, "Could not refresh: <message> — showing data from HH:MM:SS", with "Refresh", and "Update Token" on a 401. It is announced only when its text changes. |
| Draft | The pill reads "draft". Merge status reads "Draft — mark as ready to merge". |
| Merged / closed | The pill and the meta line change, and the merge status line is overridden. There is no auto refresh. |
| No head pipeline | CI reads "No pipeline for this merge request". |
| Commits or jobs failed | An inline line in that section, "Could not load commits: <message>" or "Could not load jobs: <message>". The rest renders. |
| Account removed | The error panel reads "This account has been removed", with no buttons, and the tab stops refreshing. |

Error panel: the heading `⚠ Could not load !<iid>`, then `[<account label>] <message>`, then the hint, then the buttons.

| Kind | Hint | Buttons |
|---|---|---|
| auth (401) | Update the token, then refresh | Update Token, Refresh |
| notFound (403/404) | The merge request may have been deleted, or this account can't see it | Refresh, Open in GitLab |
| network | Check your connection, then refresh | Refresh |
| notJson | Open GitLab in your browser to check, then refresh | Refresh, Open in GitLab |
| other | (none) | Refresh |

### 9.5 Merge status copy (`mergeStatusLine`)

| Key | Text | Tone |
|---|---|---|
| mergeable | Ready to merge | ok |
| approvals_syncing | Approvals are syncing | wait |
| checking | Checking whether it can be merged | wait |
| unchecked | Not checked yet | wait |
| preparing | Preparing the diff | wait |
| ci_still_running | Pipeline is still running | wait |
| ci_must_pass | Pipeline must pass first | blocked |
| commits_status | Source branch is missing or has no commits | blocked |
| conflict | Has conflicts with the target branch | blocked |
| need_rebase | Needs a rebase | blocked |
| discussions_not_resolved | Unresolved threads | blocked |
| draft_status | Draft — mark as ready to merge | blocked |
| not_approved | Needs approval | blocked |
| requested_changes | Changes requested | blocked |
| blocked_status, merge_request_blocked | Blocked by another merge request | blocked |
| merge_time | Can't merge until the scheduled time | blocked |
| status_checks_must_pass | External status checks must pass | blocked |
| security_policy_pipeline_check | Security policy: pipelines must pass | blocked |
| security_policy_violations | Security policies are not satisfied | blocked |
| jira_association_missing | Needs a Jira issue in the title or description | blocked |
| locked_paths | Locked paths must be unlocked | blocked |
| locked_lfs_files | Locked LFS files must be unlocked | blocked |
| title_regex | Title doesn't match the project's pattern | blocked |
| not_open | "Merged into <target>" when merged (tone ok), else "Closed without merging" (tone blocked) | ok / blocked |
| no_conflicts (legacy) | No conflicts | ok |
| anything else | Unknown merge status (<key>) — check GitLab | blocked |

**Legacy fallback** in `mergeStatusKey`, used when `detailed_merge_status` is missing:
0. `displayState` is draft → `draft_status`
1. `has_conflicts` true → `conflict`
2. `merge_status` `can_be_merged` → `no_conflicts`
3. `merge_status` `cannot_be_merged` → `conflict`
4. anything else → `unchecked`

### 9.6 Exact strings

**Commands** (category "GitLab Pipelines"):
- `gitlabPipelines.openMergeRequest`: "Open Merge Request", `$(git-pull-request)`, shown in the palette.
- `gitlabPipelines.mr.refresh`: "Refresh Merge Requests", `$(refresh)`, shown in the palette.

**Input box:**

| Field | Value |
|---|---|
| `title` | "Open Merge Request" |
| `prompt` | "Merge request URL" |
| `placeHolder` | `https://gitlab.example.com/group/project/-/merge_requests/1` |
| `ignoreFocusOut` | `true` |
| Validation | "Not a merge request URL" |

**Notifications:**

| When | String | Buttons |
|---|---|---|
| No account matches a pasted URL | `No GitLab account for <host> — add one to open this merge request` | "Add Account" (starts the normal add-account flow with nothing pre-filled; the open is not resumed) |
| No account matches a `vscode://` link | `No GitLab account for <host>` | none (R11) |
| URI handler, bad link | `Could not open the link — not a merge request URL` | none |
| Resolving a project path fails | `Could not open !<iid>: <message>` | none |
| Open in GitLab refused (tree node, job log toolbar or notification button; the link is not on the account's origin, findings F20/F28) | `Could not open the link: it is not on <account host>` | none |

**Account picker** (several accounts on one instance):
- `placeHolder`: `Select an account for <host>`
- item label: the account label
- item description: `@username · baseUrl`

**Package description:** `One dashboard for pipelines and jobs across several self-hosted GitLab accounts — job logs, merge request overviews, retry / cancel / play, and failure notifications`

> Since 2.3.0 (ADR 0015, ADR 0016): `One dashboard for pipelines and jobs across several self-hosted GitLab accounts — job logs, retry / cancel / play, merge request overviews with approve, merge and comments, and failure notifications`

**Webview:**

| Kind | Strings |
|---|---|
| Headings | "Merge status", "CI", "Description", "Commits", "Comments", "Reviewers", "Assignees", "Labels", "Milestone" |
| Buttons | "Refresh", "Refreshing…", "Open in GitLab", "Update Token", "Show More", "Show Less" |
| Other | "Loading merge request…", "No description", "No commits", "Description too long — see it in GitLab", "No pipeline for this merge request", "GitLab sent data for this merge request that the page cannot show" (error kind other, finding F24), "None", "No comments", "View comments in GitLab", "Comment in GitLab", "This account has been removed" |

### 9.7 Accessibility (WCAG 2.2 AA)

- **Page:** `<html lang="en">` with a `<title>`. One `<h1>`, an `<h2>` per section, and the landmarks `header`, `main` and `aside`.
- **Tab order:** the toolbar icons sit in the overline row, before the `<h1>` in the DOM and so in tab order. After the first load focus is on the `<h1>`; Shift+Tab reaches the icons.
- **Elements:** an action inside VS Code is a `<button>`; a link out to GitLab is an `<a>`.
- **Focus:**
  - The `<h1>` gets focus (`tabindex="-1"`) after the first load.
  - Focus never moves on refresh. If the focused element disappears, its section heading gets focus.
  - `:focus-visible` shows a 1 px `focusBorder` outline.
- **Live regions:** one polite `role="status"` region, for "Last updated …" after a manual refresh only. `role="alert"` on the error panel, and on the banner when it first appears or its text changes.
- **Colour:** state and status are never carried by colour alone. A glyph is always paired with its word, and the reviewer ✓ with a hidden "approved".
- **Targets:** buttons, summaries and job rows are at least 28 px tall.
- **Reflow:** at 320 px width and 200 % zoom there is one column, and only `pre` and tables scroll sideways.

## 10. Outcome table

The requests are GETs and safe to repeat. The table covers what the client does for each outcome.

| Outcome | Group lists (view) | Merge request (overview) | Commits | Approvals | Jobs |
|---|---|---|---|---|---|
| Readable 2xx | Render the group, plus overflow when `more` | Render; schedule the next refresh if open and visible | Render | ✓ for approvers | Render the stages |
| 2xx not JSON or unreadable | Account error node with the message | First load: error panel kind `notJson`; later: banner, data kept | `commitsError` | No ✓, no message | `jobsError` |
| 401 | Account error node, "click to update the token" | Panel or banner with Update Token | `commitsError` | No ✓ | `jobsError` |
| 403 / 404 | Account error node | Panel kind `notFound`, or banner | `commitsError` | No ✓ | `jobsError` |
| 429 / 5xx / other | Account error node; last data kept | Panel kind `other`, or banner; next tick retries | `commitsError` | No ✓ | `jobsError` |
| Network or timeout (20 s) | Account error node; last data kept | Panel kind `network`, or banner; next tick retries | `commitsError` | No ✓ | `jobsError` |
| 3xx to another origin, or more than 3 hops (R12) | Account error node "Redirected to <host> — …"; no token sent there | Panel kind `notJson` (hint: open GitLab in the browser), or banner | `commitsError` | No ✓ | `jobsError` |
| Answer after the view is hidden, the tab is closed, or a newer load started | Dropped (load sequence number) | Dropped; nothing is posted to a disposed panel | Dropped with its load | Dropped | Dropped |

## 11. Seams

| Seam | Interface | Catches | Misses |
|---|---|---|---|
| S1 | Pure functions: `matchMergeRequestUrl`, `isMergeRequestUrl`, `mergeRequestUrlFromUri`, `mergeRequestIidFromRef`, `displayState`, `mergeStatusKey`, `overviewKey`, `dashboardUrl` | URL parsing, account matching, token-host safety, state rules | VS Code prompts and wiring |
| S2 | `GitLabClient` methods and `loadMergeRequestDetail` against `test/fakeGitLab.ts` (a `node:http` server on 127.0.0.1, also serving a sub-path base URL; it records method, path, query and headers) | Exact paths and params, path encoding, GET-only, which host gets the token, partial failures, error kinds | Differences between real GitLab versions (S5) |
| S3 | `renderSections`, `renderShell`, `sanitizeDescription` and `mergeStatusLine` on fixture data | Copy, sections per state, escaping and sanitizing, CSP and nonce, no token in the HTML | Real webview rendering, the script's behaviour, clicks |
| S4 | `package.json`, read as JSON, and `README.md` text | View, commands, menus, `when` clauses, welcome text, `onUri`, description, the shipped file list, README content | Runtime registration |
| S5 | `pnpm smoke` against a real instance (manual) | Real response shapes | Not run in CI |
| M | The manual check list in the Extension Development Host (§13) | Tree, webview, URI handler, timers | Not automated |

## 12. Review focus

- **RF-1:** A pasted URL with extra parts opens the right merge request or says "Not a merge request URL", and never sends the token to a host that isn't the account's.
  - Examples: `/diffs`, `?tab=pipelines`, `#note_12`, surrounding spaces, `http` versus `https`, a sub-path install, an upper-case host, another port, a lookalike host, userinfo, a percent-encoded or broken (`%E0%A4%A`) project path, an empty segment (`a//b`), and the already-decoded query a URI handler receives.
  - A 302 from the instance to another origin sends no token there.
  - Tested at S1 and S2.
- **RF-2:** A hostile description renders inert.
  - Inputs: `<script>`, `onerror`, a `javascript:` link, `<img src=x>`, `<iframe>`, `<form>`, `<style>`, `<svg onload>`, a `command:` link, a `vscode:` link, `<a href="data:…">`, `<base>`, `<meta http-equiv>`, `//evil.example`, `/\evil.example`, `\\evil.example`, and `mailto:x@y.example?attach=/etc/passwd`.
  - Nothing runs and nothing loads from outside. Every `href` is absolute `http` or `https`, a query-less `mailto:`, or `#…`.
  - Hostile titles, labels, branch names, usernames and display names, a stage named `a"><b>x`, and an error message containing `<form>` are all escaped, in text and in attributes.
  - Tested at S3.
- **RF-3:** The overview survives change while it is open:
  - The merge request is merged or closed: refresh stops and the state updates.
  - It is deleted or access is lost: a 404 shows the banner and the data is kept.
  - The token expires: Update Token, then reload.
  - The account is removed: the tab says so and stops.
  - Tested at S3 for the rendering and M7 for the behaviour.
- **RF-4:** Opening the same merge request from the view, a pipeline and a URL gives one tab. A double click on Refresh sends one request. Tested at S1 (`overviewKey`) and M6.
- **RF-5:** Big or empty data renders correctly:
  - no head pipeline, no description, 0 commits, more than 20 commits, more than 40 jobs, more than 20 merge requests in a group
  - an approvals request answering 403 or 404 (no ✓, no message)
  - an old instance without `detailed_merge_status` (legacy fallback)
  - a `description_html` over 256 KB (escaped text plus "Description too long — see it in GitLab")
  - an image GitLab lazy-loads (`src="data:…"` with `data-src`, wrapped in an `<a>`), which gives one "Image: …" link, not a link inside a link
  - Tested at S2 and S3.

## 13. Manual check list (F5, Extension Development Host)

- **M1:** With an account that has merge requests, all three groups show the right merge requests, in order. "See all in GitLab" opens the filtered dashboard (verifies R8).
- **M2:** Hide the view: no requests (watch the network or add a breakpoint). Show it: it loads, then re-polls. Refresh Merge Requests reloads it.
- **M3:** A `!510` pipeline shows the inline button. It opens the overview.
- **M4:** The command with a valid URL, a URL with `/diffs#note_1`, an invalid URL, an unknown host, and two accounts on one instance.
- **M5:** `open 'vscode://danglebz.gitlab-pipelines-multi/mr?url=<encoded>'` from a terminal opens the overview. A bad link shows the error. A link clicked in the Claude Code chat also opens it, if the chat allows `vscode://` links.
- **M6:** The same merge request opened three ways gives one tab. The title updates after the load.
- **M7:** Refresh timing: it stops when the tab is hidden and when the merge request is merged. Remove the account with the tab open. A double click on Refresh. While a refresh runs, `<main>` carries `aria-busy="true"` and loses it after (finding F31). Open a merge request GitLab hasn't checked yet: "Not checked yet" turns into the real merge status within about 3–13 s, without waiting for the poll interval (finding F37).
- **M8:** Keyboard only: tab through the overview, open a job log, Show More. Check in light, dark and high-contrast themes.
