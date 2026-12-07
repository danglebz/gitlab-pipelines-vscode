// Merge request logic that needs no `vscode`: URL matching, the detail loader, tab keys.
// Plain Node, like gitlab.ts, so tests and scripts can use it directly.

import {
  errorMessage,
  normalizeBaseUrl,
  projectPathFromWebUrl,
  type GitLabClient,
  type GlApprovals,
  type GlCommit,
  type GlJob,
  type GlMergeRequest,
  type GlMergeRequestDetail,
  type GlNote,
  type GlPipelineDetail,
  type GlUser,
  type MergeRequestGroup,
} from './gitlab.ts';

/** A merge request by project id, or by `path_with_namespace` (not encoded; the client encodes it). */
export interface MergeRequestRef {
  project: number | string;
  iid: number;
}

export interface AccountRef {
  id: string;
  baseUrl: string;
}

export interface UrlMatch {
  accountId: string;
  projectPath: string;
}

export interface MergeRequestUrl {
  iid: number;
  /** `URL.host` of the pasted URL: lower case, with the port unless it is the scheme's default. For messages only. */
  host: string;
  /** Accounts on the instance the URL points at. Empty: no account for that instance. */
  candidates: UrlMatch[];
}

interface ParsedMergeRequestUrl {
  iid: number;
  host: string;
  /** `<protocol>//<host><pathname>` of the parsed URL: what account base URLs are compared with. Never the raw input. */
  canonical: string;
  /** Index of the first `/-/` in `canonical`. */
  dashAt: number;
}

/**
 * The project path of a URL path segment run: percent-decoded once, then every `/` segment must be a real name.
 * Undefined for a broken escape (`%E0%A4%A`), an empty string, an empty segment (`a//b`) or a `.` / `..` segment.
 */
function decodeProjectPath(encoded: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(encoded);
  } catch {
    return undefined; // URIError
  }
  return decoded.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..') ? decoded : undefined;
}

function parseMergeRequestUrl(input: string): ParsedMergeRequestUrl | undefined {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return undefined;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
  // With userinfo, the host a browser contacts is not the one the text starts with (`https://good@evil/…`).
  if (u.username || u.password) return undefined;

  const pathAt = u.pathname.indexOf('/-/');
  if (pathAt < 0) return undefined;
  const tail = /^merge_requests\/(\d+)(?:\/|$)/.exec(u.pathname.slice(pathAt + 3));
  if (!tail) return undefined;
  const iid = Number(tail[1]);
  if (!Number.isSafeInteger(iid) || iid <= 0) return undefined;
  // Whatever the base URL turns out to be, the part before `/-/` is a path of real names.
  if (decodeProjectPath(u.pathname.slice(1, pathAt)) === undefined) return undefined;

  const origin = `${u.protocol}//${u.host}`;
  return { iid, host: u.host, canonical: `${origin}${u.pathname}`, dashAt: origin.length + pathAt };
}

/** True for an http(s) URL whose path contains `/<project path>/-/merge_requests/<digits>`, then the end, `/`, `?` or `#`. */
export function isMergeRequestUrl(input: string): boolean {
  return parseMergeRequestUrl(input) !== undefined;
}

/** undefined: not a merge request URL. candidates []: no account for that instance (host is for the message). */
export function matchMergeRequestUrl(input: string, accounts: readonly AccountRef[]): MergeRequestUrl | undefined {
  const parsed = parseMergeRequestUrl(input);
  if (!parsed) return undefined;

  // An account matches when the parsed URL starts with its base URL plus "/", so `gitlab.example.com.evil.example`,
  // another port or scheme, and userinfo never match. Only the longest matching base URL counts; every account
  // that has that base URL is a candidate.
  let best: { length: number; candidates: UrlMatch[] } | undefined;
  for (const account of accounts) {
    let prefix: string;
    try {
      prefix = `${normalizeBaseUrl(account.baseUrl)}/`;
    } catch {
      continue; // an unusable base URL matches nothing
    }
    if (!parsed.canonical.startsWith(prefix)) continue;
    const projectPath = parsed.dashAt >= prefix.length ? decodeProjectPath(parsed.canonical.slice(prefix.length, parsed.dashAt)) : undefined;
    if (projectPath === undefined) continue;
    if (!best || prefix.length > best.length) best = { length: prefix.length, candidates: [{ accountId: account.id, projectPath }] };
    else if (prefix.length === best.length) best.candidates.push({ accountId: account.id, projectPath });
  }
  return { iid: parsed.iid, host: parsed.host, candidates: best?.candidates ?? [] };
}

export interface MergeRequestUrlInText {
  /** Index of the URL's first character in the text. */
  start: number;
  length: number;
  url: string;
}

/** Characters that end a sentence or close a bracket around a URL, as in `(see https://…/-/merge_requests/1).` */
const URL_TAIL = /[.,;:!?)\]}>]+$/;

/**
 * The merge request URLs in a line of text, such as a terminal line, that an account can open: the http(s) URLs that
 * `matchMergeRequestUrl` matches to at least one account. Any other URL, a merge request URL of an instance with no
 * account included, is left out, so it keeps its usual link.
 */
export function findMergeRequestUrls(text: string, accounts: readonly AccountRef[]): MergeRequestUrlInText[] {
  if (!accounts.length) return [];
  const found: MergeRequestUrlInText[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    const url = m[0].replace(URL_TAIL, '');
    if (matchMergeRequestUrl(url, accounts)?.candidates.length) found.push({ start: m.index, length: url.length, url });
  }
  return found;
}

/**
 * URI handler: path must be "/mr" and the query must have `url`; returns that url, or undefined.
 * `query` is `vscode.Uri.query`, which VS Code has already percent-decoded once, so the URL's own `?` and `&` arrive
 * as they are. The `url` parameter starts the query or follows an `&`, and everything after its `url=`, up to the end,
 * is the URL: not decoded again, not trimmed, not checked (the caller matches it with `matchMergeRequestUrl`).
 */
export function mergeRequestUrlFromUri(path: string, query: string): string | undefined {
  if (path !== '/mr') return undefined;
  return /(?:^|&)url=([\s\S]+)/.exec(query)?.[1];
}

export type MergeRequestDisplayState = 'open' | 'draft' | 'merged' | 'closed';

/** `opened` and `locked` are open, or draft when flagged; `merged` stays; any other state reads as closed. */
export function displayState(mr: GlMergeRequest): MergeRequestDisplayState {
  if (isOpen(mr)) return mr.draft || mr.work_in_progress ? 'draft' : 'open';
  return mr.state === 'merged' ? 'merged' : 'closed';
}

function isOpen(mr: GlMergeRequest): boolean {
  return mr.state === 'opened' || mr.state === 'locked';
}

/**
 * The key `mergeStatusLine` turns into text. `not_open` when the merge request is not opened or locked; else
 * `detailed_merge_status`; without it (older instances), `draft_status` for a draft, `conflict` for `has_conflicts`
 * or `cannot_be_merged`, `no_conflicts` for `can_be_merged`, and `unchecked` for anything else (spec §9.5).
 */
export function mergeStatusKey(mr: GlMergeRequestDetail): string {
  if (!isOpen(mr)) return 'not_open';
  const detailed: unknown = mr.detailed_merge_status;
  if (typeof detailed === 'string' && detailed !== '') return detailed;
  if (displayState(mr) === 'draft') return 'draft_status';
  if (mr.has_conflicts === true) return 'conflict';
  if (mr.merge_status === 'can_be_merged') return 'no_conflicts';
  if (mr.merge_status === 'cannot_be_merged') return 'conflict';
  return 'unchecked';
}

/** What a merge from the overview will do: it sends neither setting, so the merge request's own apply. */
export interface MergeSettings {
  deleteSourceBranch: boolean;
  squash: boolean;
}

/** `force_remove_source_branch` and `squash_on_merge` (or `squash` on instances before GitLab 16.4); missing reads as false. */
export function mergeSettings(mr: GlMergeRequestDetail): MergeSettings {
  return { deleteSourceBranch: mr.force_remove_source_branch === true, squash: (mr.squash_on_merge ?? mr.squash) === true };
}

/** A head SHA the overview can send with approve and merge: 40 or 64 lower-case hex digits. */
export function isCommitSha(sha: unknown): sha is string {
  return typeof sha === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha);
}

export interface MergeRequestDetail {
  mr: GlMergeRequestDetail;
  /** `projectPathFromWebUrl(mr.web_url, baseUrl)`, else `references.full` minus `!<iid>`, else the path asked for, else ''. */
  projectPath: string;
  /** `head_pipeline ?? pipeline`. */
  pipeline: GlPipelineDetail | undefined;
  /** Empty, with no request, when there is no pipeline. */
  jobs: GlJob[];
  jobsError?: string;
  commits: GlCommit[];
  moreCommits: boolean;
  commitsError?: string;
  /** Undefined when the approvals could not be read. */
  approvedBy: GlUser[] | undefined;
  /** The token's user has approved. Undefined when GitLab did not say (the approvals could not be read, or an older instance). */
  userHasApproved?: boolean;
  /** The token's user may approve now. Undefined when GitLab did not say. */
  userCanApprove?: boolean;
  /**
   * The most recent comments, oldest first, as GitLab's page lists them: no system notes, at most `NOTES_SHOWN`.
   * Undefined when they were not loaded (the page then shows only the count), and with `notesError` when the request failed.
   */
  notes?: GlNote[];
  /** There are comments beyond `notes`: older ones, or ones past the first page of notes. */
  moreNotes?: boolean;
  notesError?: string;
  /** Ms epoch of the load. */
  fetchedAt: number;
}

function projectPathOf(client: GitLabClient, mr: GlMergeRequestDetail, ref: MergeRequestRef): string {
  const fromWebUrl = projectPathFromWebUrl(mr.web_url, client.baseUrl);
  if (fromWebUrl) return fromWebUrl;
  const fromReferences = /^(.+)!\d+$/.exec(mr.references?.full ?? '')?.[1];
  if (fromReferences) return fromReferences;
  return typeof ref.project === 'string' ? ref.project : '';
}

/** Commits shown on the page: the most recent 20, with `moreCommits` when GitLab says there are more (R2). */
const COMMITS_SHOWN = 20;

/** Comments shown on the page: the most recent 50, from one page of 100 notes, which system notes share. */
export const NOTES_SHOWN = 50;
const NOTES_PAGE = 100;

type Settled<T> = { ok: true; value: T } | { ok: false; error: string };

/** The outcome of one part of the load. A part that fails (or throws) must not take the others down with it. */
async function settle<T>(part: () => Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await part() };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/** The project the pipeline ran in (a fork's merge request has its pipeline there), else the merge request's own. */
function pipelineProjectId(pipeline: GlPipelineDetail, mr: GlMergeRequestDetail): number {
  return Number.isSafeInteger(pipeline.project_id) && pipeline.project_id > 0 ? pipeline.project_id : mr.project_id;
}

/**
 * The merge request first (its errors reject), then commits, approvals, jobs and notes in parallel. A failure of commits,
 * jobs or notes becomes `commitsError`, `jobsError` or `notesError` and the rest still loads. Approvals are best effort (R10): when they
 * cannot be read `approvedBy` is undefined, with no message. With no pipeline there is no jobs request. Entries that
 * are not objects are dropped from `commits`, `jobs`, `approvedBy`, `mr.reviewers` and `mr.assignees`, and entries
 * that are not strings from `mr.labels`, so the page never meets a null in them (F27).
 */
export async function loadMergeRequestDetail(client: GitLabClient, ref: MergeRequestRef): Promise<MergeRequestDetail> {
  const mr = cleanLists(await client.getMergeRequest(ref.project, ref.iid));
  const pipeline = mr.head_pipeline ?? mr.pipeline ?? undefined;

  const [commits, approvals, jobs, notes] = await Promise.all([
    settle(() => client.listMergeRequestCommits(ref.project, ref.iid, COMMITS_SHOWN)),
    settle(() => client.getMergeRequestApprovals(ref.project, ref.iid)),
    pipeline ? settle(() => client.listPipelineJobs(pipelineProjectId(pipeline, mr), pipeline.id)) : undefined,
    settle(() => client.listMergeRequestNotes(ref.project, ref.iid, NOTES_PAGE)),
  ]);

  const detail: MergeRequestDetail = {
    mr,
    projectPath: projectPathOf(client, mr, ref),
    pipeline,
    jobs: [],
    commits: [],
    moreCommits: false,
    approvedBy: approvals.ok ? approvedUsers(approvals.value) : undefined,
    fetchedAt: Date.now(),
  };
  const mine = approvals.ok ? approvals.value : undefined;
  if (typeof mine?.user_has_approved === 'boolean') detail.userHasApproved = mine.user_has_approved;
  if (typeof mine?.user_can_approve === 'boolean') detail.userCanApprove = mine.user_can_approve;
  if (commits.ok) {
    detail.commits = onlyObjects<GlCommit>(commits.value.items);
    detail.moreCommits = commits.value.more;
  } else {
    detail.commitsError = commits.error;
  }
  if (jobs?.ok) detail.jobs = onlyObjects<GlJob>(jobs.value);
  else if (jobs) detail.jobsError = jobs.error;
  if (notes.ok) {
    const comments = onlyObjects<GlNote>(notes.value.items).filter((note) => note.system !== true && typeof note.body === 'string');
    detail.notes = comments.slice(0, NOTES_SHOWN).reverse();
    detail.moreNotes = notes.value.more || comments.length > NOTES_SHOWN;
  } else {
    detail.notes = [];
    detail.notesError = notes.error;
  }
  return detail;
}

/**
 * The quick actions GitLab would run in a comment (`/merge`, `/approve`, `/close` …): each line that starts with
 * `/word`, outside fenced code blocks, lower-cased, once each, in order. A line like `/etc/hosts` counts too; the
 * overview only uses this to ask before posting, so a false alarm costs one dialog.
 */
export function quickActionsOf(body: string): string[] {
  const found: string[] = [];
  let fence: string | undefined;
  for (const line of body.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker !== undefined) {
      if (fence === undefined) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
      continue;
    }
    if (fence !== undefined) continue;
    const command = /^\/[a-z_][a-z0-9_]*/i.exec(line)?.[0].toLowerCase();
    if (command !== undefined && !found.includes(command)) found.push(command);
  }
  return found;
}

/** The users in `approved_by`, in GitLab's order; an entry that is not an object, or has no user object, is skipped. */
function approvedUsers(approvals: GlApprovals | undefined): GlUser[] | undefined {
  if (!approvals) return undefined;
  return onlyObjects<{ user?: unknown }>(approvals.approved_by).flatMap((entry) => onlyObjects<GlUser>([entry.user]));
}

/** A JSON object: not null, not an array, not a string, number or boolean. */
function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The objects in a list, in order (F27). Lists come from GitLab or whatever answers in its place, and the types
 * cannot promise their entries, so a null or a string is dropped here and nothing downstream has to check. A value
 * that is not a list gives an empty list.
 */
function onlyObjects<T extends object>(list: unknown): T[] {
  return Array.isArray(list) ? (list as unknown[]).filter((entry): entry is T => isObject(entry)) : [];
}

/**
 * A copy of the merge request whose `reviewers` and `assignees` hold only objects and whose `labels` hold only
 * strings (F27). A list GitLab did not send stays absent; one that is present but not a list reads as empty.
 */
function cleanLists(mr: GlMergeRequestDetail): GlMergeRequestDetail {
  const clean = { ...mr };
  if (clean.reviewers !== undefined) clean.reviewers = onlyObjects<GlUser>(clean.reviewers);
  if (clean.assignees !== undefined) clean.assignees = onlyObjects<GlUser>(clean.assignees);
  if (clean.labels !== undefined) clean.labels = Array.isArray(clean.labels) ? (clean.labels as unknown[]).filter((label): label is string => typeof label === 'string') : [];
  return clean;
}

/**
 * "See all in GitLab" for a group (R8): the instance's merge request dashboard, open merge requests only, filtered
 * by the user as reviewer, assignee or author. A sub-path install keeps its sub-path. Throws for an empty username
 * or an unknown group, because the link would otherwise open an unfiltered dashboard.
 */
export function dashboardUrl(baseUrl: string, group: MergeRequestGroup, username: string): string {
  if (!username.trim()) throw new RangeError('A username must not be empty');
  let filter: string;
  switch (group) {
    case 'review_requested':
      filter = 'reviewer_username';
      break;
    case 'assigned':
      filter = 'assignee_username';
      break;
    case 'created':
      filter = 'author_username';
      break;
    default:
      throw new RangeError(`Unknown merge request group: ${String(group)}`);
  }
  return `${normalizeBaseUrl(baseUrl)}/dashboard/merge_requests?state=opened&${filter}=${encodeURIComponent(username)}`;
}

/** One overview tab per merge request: the same key whichever way it was opened. */
export function overviewKey(accountId: string, projectId: number, iid: number): string {
  return `${accountId}:${projectId}:${iid}`;
}
