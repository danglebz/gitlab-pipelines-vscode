// GitLab REST v4 client. Pure fetch, no `vscode` import, so tests and scripts can use it directly.

export interface GlUser {
  id: number;
  username: string;
  name: string;
  web_url: string;
}

export interface GlProject {
  id: number;
  name: string;
  path_with_namespace: string;
  name_with_namespace: string;
  web_url: string;
  last_activity_at: string;
}

export interface GlPipeline {
  id: number;
  iid: number;
  project_id: number;
  sha: string;
  ref: string;
  status: string;
  source?: string;
  created_at: string;
  updated_at: string;
  web_url: string;
  name?: string | null;
}

export interface GlPipelineDetail extends GlPipeline {
  user?: GlUser | null;
  duration?: number | null;
  started_at?: string | null;
  finished_at?: string | null;
}

export interface GlJob {
  id: number;
  name: string;
  stage: string;
  status: string;
  ref: string;
  allow_failure: boolean;
  duration: number | null;
  queued_duration: number | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  web_url: string;
  failure_reason?: string;
  user?: GlUser | null;
  runner?: { description?: string | null } | null;
  pipeline: { id: number; project_id: number; ref: string; status: string };
}

export interface GlTokenInfo {
  id: number;
  name: string;
  scopes: string[];
  active: boolean;
  expires_at: string | null;
}

export interface GlMergeRequest {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  /** 'opened' | 'closed' | 'merged' | 'locked' */
  state: string;
  draft?: boolean;
  work_in_progress?: boolean;
  author: GlUser;
  source_branch: string;
  target_branch: string;
  created_at: string;
  updated_at: string;
  web_url: string;
  references?: { short: string; relative: string; full: string };
  user_notes_count?: number;
  has_conflicts?: boolean;
  merge_status?: string;
  detailed_merge_status?: string;
}

export interface GlMilestone {
  id: number;
  title: string;
  web_url?: string;
}

export interface GlMergeRequestDetail extends GlMergeRequest {
  /** Present with `render_html=true`. */
  title_html?: string;
  description?: string | null;
  description_html?: string | null;
  source_project_id?: number;
  sha?: string;
  head_pipeline?: GlPipelineDetail | null;
  /** Older instances. */
  pipeline?: GlPipelineDetail | null;
  reviewers?: GlUser[];
  assignees?: GlUser[];
  labels?: string[];
  milestone?: GlMilestone | null;
  merged_at?: string | null;
  closed_at?: string | null;
  /** The merge request's own "Delete source branch" setting: a merge without `should_remove_source_branch` follows it. */
  force_remove_source_branch?: boolean | null;
  /** The merge request's own "Squash commits" setting. */
  squash?: boolean;
  /** Whether the merge will squash, with the project's setting applied (GitLab 16.4 and later). */
  squash_on_merge?: boolean;
}

export interface GlCommit {
  id: string;
  short_id: string;
  title: string;
  author_name: string;
  authored_date?: string;
  created_at: string;
  web_url?: string;
}

export interface GlApprovals {
  approved?: boolean;
  approved_by: Array<{ user: GlUser }>;
  /** The token's user has approved. */
  user_has_approved?: boolean;
  /** The token's user may approve now. */
  user_can_approve?: boolean;
}

export type MergeRequestGroup = 'review_requested' | 'assigned' | 'created';

/**
 * A note on a merge request: a comment, a reply in a thread, a comment on a line of the diff (`type: 'DiffNote'`), or a
 * system note GitLab writes itself ("merged", "added 2 commits"), which has `system: true`. `body` is markdown.
 */
export interface GlNote {
  id: number;
  body: string;
  author?: GlUser;
  created_at: string;
  system?: boolean;
  /** An internal note, seen only by project members. Older instances call it `confidential`. */
  internal?: boolean;
  confidential?: boolean;
  type?: string | null;
  /** For a comment on a line of the diff: the file. */
  position?: { new_path?: string; old_path?: string } | null;
}

/** GitLab's own limit for a note body, in characters. */
export const NOTE_BODY_LIMIT = 1_000_000;

export interface Page<T> {
  items: T[];
  more: boolean;
}

type Query = Record<string, string | number | boolean | string[] | undefined>;

/**
 * http: GitLab answered with an error status. network: no usable answer (DNS, refused, TLS, timeout, connection lost).
 * notJson: a 2xx that is not JSON (a login page, a proxy). unreadable: JSON content type, body does not parse.
 * redirect: a redirect the client refuses to follow.
 */
export type GitLabErrorKind = 'http' | 'network' | 'notJson' | 'unreadable' | 'redirect';

export class GitLabError extends Error {
  readonly status: number | undefined;
  readonly kind: GitLabErrorKind;
  constructor(message: string, status: number | undefined, kind?: GitLabErrorKind) {
    super(message);
    this.name = 'GitLabError';
    this.status = status;
    this.kind = kind ?? (status === undefined ? 'network' : 'http');
  }
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** "gitlab.example.com/" or "https://gitlab.example.com/api/v4" -> "https://gitlab.example.com" (keeps sub-path installs). */
export function normalizeBaseUrl(input: string): string {
  let s = input.trim();
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  const u = new URL(s);
  const path = u.pathname.replace(/\/+$/, '').replace(/\/api\/v4$/, '');
  return `${u.protocol}//${u.host}${path}`;
}

/** "https://host/group/sub/proj/-/jobs/1" -> "group/sub/proj" */
export function projectPathFromWebUrl(webUrl: string, baseUrl: string): string | undefined {
  const prefix = `${normalizeBaseUrl(baseUrl)}/`;
  if (!webUrl.startsWith(prefix)) return undefined;
  const i = webUrl.indexOf('/-/', prefix.length);
  return i > 0 ? webUrl.slice(prefix.length, i) : undefined;
}

export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

function networkMessage(e: unknown, host: string): string {
  if (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')) return `${host} did not respond (timeout)`;
  const cause = (e as { cause?: { code?: string; message?: string } } | undefined)?.cause;
  const code = cause?.code ?? '';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `Cannot resolve host ${host} (DNS)`;
  if (code === 'ECONNREFUSED') return `${host} refused the connection`;
  if (code.includes('CERT') || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE') return `TLS certificate of ${host} was rejected (${code})`;
  return `Could not connect to ${host}: ${cause?.message ?? errorMessage(e)}`;
}

function httpMessage(status: number, detail: string): string {
  const base =
    status === 401 ? 'Token is invalid or expired'
    : status === 403 ? 'Not allowed'
    : status === 404 ? 'Not found'
    : status === 429 ? 'Rate limited'
    : status >= 500 ? 'GitLab server error'
    : 'Request failed';
  return `${base} (HTTP ${status})${detail ? `: ${detail}` : ''}`;
}

async function readDetail(res: Response): Promise<string> {
  try {
    const body = await res.text();
    try {
      const j = JSON.parse(body) as { message?: unknown; error?: unknown; error_description?: unknown };
      const m = j.message ?? j.error_description ?? j.error;
      return typeof m === 'string' ? m : m ? JSON.stringify(m) : '';
    } catch {
      return body.trimStart().startsWith('<') ? '' : body.slice(0, 200);
    }
  } catch {
    return '';
  }
}

/** `<p>` of the project routes: a numeric id as it is, a path as one encoded segment (`acme%2Fsub%2Fapi`). Throws before any request. */
function projectSegment(project: number | string): string {
  if (typeof project === 'number') {
    if (!Number.isSafeInteger(project) || project <= 0) throw new RangeError('A project id must be a positive integer');
    return String(project);
  }
  if (!project.trim()) throw new RangeError('A project path must not be empty');
  return encodeURIComponent(project);
}

function mergeRequestIid(iid: number): number {
  if (!Number.isSafeInteger(iid) || iid <= 0) throw new RangeError('A merge request iid must be a positive integer');
  return iid;
}

/** A commit SHA as GitLab writes it: 40 (SHA-1) or 64 (SHA-256) hex digits. */
function commitSha(sha: string): string {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) throw new RangeError('A commit SHA must be 40 or 64 lower-case hex digits');
  return sha;
}

function noteBody(body: string): string {
  if (typeof body !== 'string' || body.trim() === '') throw new RangeError('A comment must not be empty');
  if (body.length > NOTE_BODY_LIMIT) throw new RangeError(`A comment must be at most ${NOTE_BODY_LIMIT} characters`);
  return body;
}

function pageSize(perPage: number): number {
  if (!Number.isSafeInteger(perPage) || perPage <= 0) throw new RangeError('A page size must be a positive integer');
  return perPage;
}

const MAX_REDIRECTS = 3;
const REDIRECT_REFUSED = ' — the token is not sent there; SSO or Cloudflare Access may be in the way';
/** The 3xx statuses a GET follows (spec §7.2). Any other 3xx, with or without a Location, is an HTTP error. */
const GET_REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
/** The only 3xx statuses a write (POST, PUT) follows: they keep the method and the body. */
const POST_REDIRECT_STATUSES: ReadonlySet<number> = new Set([307, 308]);
/** A write (retry, cancel, play, approve, merge) is never turned into another request: the action may have run once already. */
const POST_REDIRECT_REFUSED = 'GitLab answered with a redirect — the action was not sent again';

/** `Location` resolved against the URL that sent it (it may be relative), or `undefined` when it does not parse. */
function redirectTarget(location: string, from: URL): URL | undefined {
  try {
    return new URL(location, from);
  } catch {
    return undefined;
  }
}

/** Lets the connection go back to the pool. The body of a redirect is never read. */
async function discardBody(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // already closed
  }
}

/**
 * R12: whether the client may follow a redirect from `from` to `to` for the account at `base`, sending the token along.
 * Only the origin of `base` qualifies, or that same host and port (`URL.host`, so a default port may be left out) on
 * `https:` when the base URL is `http:`. `from` is the URL that answered with the redirect and has to be on that host
 * as well. Nothing else, so a login gateway or a proxy on another host, port or scheme never receives the token, and
 * `https:` never goes back to `http:` on another origin.
 */
export function isAllowedRedirect(from: URL, to: URL, base: string): boolean {
  const origin = new URL(normalizeBaseUrl(base));
  if (to.origin === origin.origin) return true;
  // `to` is on another origin here: for an https base, https on the same host and port would be the same origin, so only an http base can match.
  return to.protocol === 'https:' && to.host === origin.host && from.host === origin.host;
}

export class GitLabClient {
  readonly baseUrl: string;
  readonly #token: string;
  readonly #timeoutMs: number;

  constructor(baseUrl: string, token: string, timeoutMs = 20_000) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.#token = token;
    this.#timeoutMs = timeoutMs;
  }

  /** `json` is the request body of a write; a 307 or 308 sends it again with the same method, as the redirect rule allows. */
  async #send(method: 'GET' | 'POST' | 'PUT', path: string, query?: Query, json?: Record<string, string>): Promise<Response> {
    let url = new URL(`${this.baseUrl}/api/v4/${path}`);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v === undefined) continue;
      if (Array.isArray(v)) for (const x of v) url.searchParams.append(k, x);
      else url.searchParams.set(k, String(v));
    }
    // One timeout for the whole chain, as it was when `fetch` followed redirects itself.
    const signal = AbortSignal.timeout(this.#timeoutMs);
    for (let hops = 0; ; hops++) {
      let res: Response;
      try {
        // `redirect: 'manual'` hands the 3xx back, so the token only goes where `isAllowedRedirect` says (R12).
        const headers = { 'PRIVATE-TOKEN': this.#token, Accept: 'application/json' };
        res = await fetch(
          url,
          json === undefined || method === 'GET'
            ? { method, headers, redirect: 'manual', signal }
            : { method, headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(json), redirect: 'manual', signal },
        );
      } catch (e) {
        throw new GitLabError(networkMessage(e, url.host), undefined);
      }
      // A GET follows 301, 302, 303, 307 and 308 only: any other 3xx (300, 304, 305, 306 ...) is an HTTP error here (F25).
      // A write (POST, PUT) looks at every 3xx that has a Location, so the origin check below always runs first.
      const redirecting = res.status >= 300 && res.status < 400 && (method !== 'GET' || GET_REDIRECT_STATUSES.has(res.status));
      const location = redirecting ? res.headers.get('location') : null;
      if (location === null) {
        if (!res.ok) throw new GitLabError(httpMessage(res.status, await readDetail(res)), res.status);
        return res;
      }
      await discardBody(res);
      // The origin check comes first, for every method: a redirect to another origin always says where it pointed.
      const target = redirectTarget(location, url);
      if (!target || !isAllowedRedirect(url, target, this.baseUrl)) {
        throw new GitLabError(`Redirected to ${target ? target.host || target.protocol : 'an unreadable address'}${REDIRECT_REFUSED}`, res.status, 'redirect');
      }
      // Allowlist: only 307 and 308 keep the method. After any other 3xx (301, 302, 303, 300, 304 ...) the action may
      // already have run, and following it would send the write again (F15).
      if (method !== 'GET' && !POST_REDIRECT_STATUSES.has(res.status)) {
        throw new GitLabError(POST_REDIRECT_REFUSED, res.status, 'redirect');
      }
      if (hops >= MAX_REDIRECTS) throw new GitLabError('Too many redirects', res.status, 'redirect');
      url = target;
    }
  }

  async #json<T>(method: 'GET' | 'POST' | 'PUT', path: string, query?: Query): Promise<{ data: T; res: Response }> {
    const res = await this.#send(method, path, query);
    const type = res.headers.get('content-type') ?? '';
    if (!type.includes('json')) {
      throw new GitLabError(
        `Expected JSON but got ${type || 'no content type'} — the URL may not be GitLab, or SSO / Cloudflare Access is in the way`,
        res.status,
        'notJson',
      );
    }
    try {
      return { data: (await res.json()) as T, res };
    } catch (e) {
      // A body that does not parse is "unreadable". Anything else (timeout, connection lost mid-body) is a transport failure.
      if (e instanceof SyntaxError) throw new GitLabError('GitLab sent a response that could not be read', res.status, 'unreadable');
      throw new GitLabError(networkMessage(e, new URL(res.url || this.baseUrl).host), undefined, 'network');
    }
  }

  /** One page of a list. `more` is true when GitLab sends a non-empty `x-next-page`. */
  async #page<T>(path: string, query: Query): Promise<Page<T>> {
    const { data, res } = await this.#json<unknown>('GET', path, query);
    // A 2xx JSON body that is not a list (a proxy, an API change) cannot be shown as one.
    if (!Array.isArray(data)) throw new GitLabError('GitLab sent a response that could not be read', res.status, 'unreadable');
    return { items: data as T[], more: !!res.headers.get('x-next-page') };
  }

  async getUser(): Promise<GlUser> {
    return (await this.#json<GlUser>('GET', 'user')).data;
  }

  /** Scopes of the token itself. `undefined` when the instance doesn't expose the endpoint. */
  async getTokenInfo(): Promise<GlTokenInfo | undefined> {
    try {
      return (await this.#json<GlTokenInfo>('GET', 'personal_access_tokens/self')).data;
    } catch (e) {
      if (e instanceof GitLabError && (e.status === 403 || e.status === 404)) return undefined;
      throw e;
    }
  }

  async listProjects(perPage: number): Promise<GlProject[]> {
    return (
      await this.#json<GlProject[]>('GET', 'projects', {
        membership: true,
        archived: false,
        simple: true,
        order_by: 'last_activity_at',
        sort: 'desc',
        per_page: perPage,
      })
    ).data;
  }

  async listPipelines(projectId: number, opts: { perPage: number; username?: string }): Promise<GlPipeline[]> {
    return (
      await this.#json<GlPipeline[]>('GET', `projects/${projectId}/pipelines`, {
        order_by: 'id',
        sort: 'desc',
        per_page: opts.perPage,
        username: opts.username,
      })
    ).data;
  }

  async getPipeline(projectId: number, pipelineId: number): Promise<GlPipelineDetail> {
    return (await this.#json<GlPipelineDetail>('GET', `projects/${projectId}/pipelines/${pipelineId}`)).data;
  }

  async listPipelineJobs(projectId: number, pipelineId: number, scope?: string[]): Promise<GlJob[]> {
    const all: GlJob[] = [];
    for (let page = 1; page <= 10; page++) {
      const { data, res } = await this.#json<GlJob[]>('GET', `projects/${projectId}/pipelines/${pipelineId}/jobs`, {
        per_page: 100,
        page,
        'scope[]': scope,
      });
      all.push(...data);
      if (!res.headers.get('x-next-page')) break;
    }
    return all;
  }

  async getJob(projectId: number, jobId: number): Promise<GlJob> {
    return (await this.#json<GlJob>('GET', `projects/${projectId}/jobs/${jobId}`)).data;
  }

  /** Raw job trace (may contain ANSI codes, section markers and runner timestamps). */
  async getTrace(projectId: number, jobId: number): Promise<string> {
    try {
      return await (await this.#send('GET', `projects/${projectId}/jobs/${jobId}/trace`)).text();
    } catch (e) {
      if (e instanceof GitLabError && e.status === 404) return '';
      throw e;
    }
  }

  /**
   * The user's open merge requests of one group, most recently updated first (spec §7.2). `more` is true when GitLab
   * has a next page. "Me" is the token's user for `assigned` and `created`, so `username` is only sent for
   * `review_requested` (`reviewer_username` works on older instances, unlike `scope=reviews_for_me`).
   */
  async listMyMergeRequests(group: MergeRequestGroup, username: string, perPage = 20): Promise<Page<GlMergeRequest>> {
    const rest = { state: 'opened', order_by: 'updated_at', sort: 'desc', per_page: pageSize(perPage) };
    switch (group) {
      case 'review_requested':
        if (!username.trim()) throw new RangeError('A username must not be empty');
        return this.#page('merge_requests', { scope: 'all', reviewer_username: username, ...rest });
      case 'assigned':
        return this.#page('merge_requests', { scope: 'assigned_to_me', ...rest });
      case 'created':
        return this.#page('merge_requests', { scope: 'created_by_me', ...rest });
      default:
        throw new RangeError(`Unknown merge request group: ${String(group)}`);
    }
  }

  /**
   * The merge requests of one project with the given iids, in any state, for the title and author the Pipelines view
   * shows on a merge request pipeline. Up to 100 iids in one request; GitLab leaves out an iid it can't find or show.
   */
  async listMergeRequestsByIid(projectId: number, iids: readonly number[]): Promise<GlMergeRequest[]> {
    const unique = [...new Set(iids.map(mergeRequestIid))];
    if (!unique.length) return [];
    if (unique.length > 100) throw new RangeError('At most 100 merge request iids at a time');
    const path = `projects/${projectSegment(projectId)}/merge_requests`;
    return (await this.#page<GlMergeRequest>(path, { 'iids[]': unique.map(String), state: 'all', per_page: unique.length })).items;
  }

  /**
   * `render_html=true` adds `title_html` and `description_html`. `with_merge_status_recheck=true` asks GitLab to
   * recalculate the merge status: GitLab computes it lazily and answers `detailed_merge_status: unchecked` until
   * something requests a check (F37). GitLab documents the parameter as a request, not a guarantee, and an older
   * instance ignores it, so `unchecked` can still come back once. Still a plain GET.
   */
  async getMergeRequest(project: number | string, iid: number): Promise<GlMergeRequestDetail> {
    const path = `projects/${projectSegment(project)}/merge_requests/${mergeRequestIid(iid)}`;
    return (await this.#json<GlMergeRequestDetail>('GET', path, { render_html: true, with_merge_status_recheck: true })).data;
  }

  /** One page of the commits of a merge request, newest first (GitLab's order). `more` is true when there is a next page. */
  async listMergeRequestCommits(project: number | string, iid: number, perPage = 20): Promise<Page<GlCommit>> {
    const path = `projects/${projectSegment(project)}/merge_requests/${mergeRequestIid(iid)}/commits`;
    return this.#page<GlCommit>(path, { per_page: pageSize(perPage), page: 1 });
  }

  /**
   * One page of the notes of a merge request, newest first: comments and GitLab's system notes together, as the API
   * gives them. `more` is true when there is a next page.
   */
  async listMergeRequestNotes(project: number | string, iid: number, perPage = 100): Promise<Page<GlNote>> {
    const path = `projects/${projectSegment(project)}/merge_requests/${mergeRequestIid(iid)}/notes`;
    return this.#page<GlNote>(path, { sort: 'desc', order_by: 'created_at', per_page: pageSize(perPage), page: 1 });
  }

  /**
   * Best effort (R10): `undefined` for any failure of the request (no access, an older instance, a login page, a
   * redirect, no connection) and for a body without an `approved_by` list. A bad project or iid still throws, before
   * any request, like the other methods.
   */
  async getMergeRequestApprovals(project: number | string, iid: number): Promise<GlApprovals | undefined> {
    const path = `projects/${projectSegment(project)}/merge_requests/${mergeRequestIid(iid)}/approvals`;
    try {
      const { data } = await this.#json<Partial<GlApprovals> | null>('GET', path);
      return data && Array.isArray(data.approved_by) ? (data as GlApprovals) : undefined;
    } catch {
      return undefined;
    }
  }

  async #post<T>(path: string): Promise<T> {
    return (await this.#json<T>('POST', path)).data;
  }

  /** A write whose answer is not used: the overview loads the merge request again afterwards. The body is read and dropped. */
  async #act(method: 'POST' | 'PUT', path: string, query?: Query, json?: Record<string, string>): Promise<void> {
    await discardBody(await this.#send(method, path, query, json));
  }

  /**
   * Adds a comment as the token's user, in the request body (never the URL). GitLab treats it as it treats a comment
   * typed on its own page: markdown, mentions and quick actions such as `/merge` all apply.
   */
  async createMergeRequestNote(projectId: number, iid: number, body: string): Promise<void> {
    await this.#act('POST', `projects/${projectSegment(projectId)}/merge_requests/${mergeRequestIid(iid)}/notes`, undefined, { body: noteBody(body) });
  }

  /**
   * Approves as the token's user. `sha` is the head the user saw: when the source branch has moved on since, GitLab
   * answers 409 and approves nothing.
   */
  async approveMergeRequest(projectId: number, iid: number, sha: string): Promise<void> {
    await this.#act('POST', `projects/${projectSegment(projectId)}/merge_requests/${mergeRequestIid(iid)}/approve`, { sha: commitSha(sha) });
  }

  /** Takes back the token's user's approval. */
  async unapproveMergeRequest(projectId: number, iid: number): Promise<void> {
    await this.#act('POST', `projects/${projectSegment(projectId)}/merge_requests/${mergeRequestIid(iid)}/unapprove`);
  }

  /**
   * Merges now. Sends neither `should_remove_source_branch` nor `squash`, so the merge request's own settings apply.
   * `sha` is the head the user saw: when the source branch has moved on since, GitLab answers 409 and merges nothing.
   */
  async mergeMergeRequest(projectId: number, iid: number, sha: string): Promise<void> {
    await this.#act('PUT', `projects/${projectSegment(projectId)}/merge_requests/${mergeRequestIid(iid)}/merge`, { sha: commitSha(sha) });
  }

  retryJob(projectId: number, jobId: number): Promise<GlJob> {
    return this.#post(`projects/${projectId}/jobs/${jobId}/retry`);
  }

  cancelJob(projectId: number, jobId: number): Promise<GlJob> {
    return this.#post(`projects/${projectId}/jobs/${jobId}/cancel`);
  }

  playJob(projectId: number, jobId: number): Promise<GlJob> {
    return this.#post(`projects/${projectId}/jobs/${jobId}/play`);
  }

  retryPipeline(projectId: number, pipelineId: number): Promise<GlPipelineDetail> {
    return this.#post(`projects/${projectId}/pipelines/${pipelineId}/retry`);
  }

  cancelPipeline(projectId: number, pipelineId: number): Promise<GlPipelineDetail> {
    return this.#post(`projects/${projectId}/pipelines/${pipelineId}/cancel`);
  }
}
