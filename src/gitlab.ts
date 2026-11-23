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

type Query = Record<string, string | number | boolean | string[] | undefined>;

export class GitLabError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status: number | undefined) {
    super(message);
    this.name = 'GitLabError';
    this.status = status;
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

export class GitLabClient {
  readonly baseUrl: string;
  readonly #token: string;
  readonly #timeoutMs: number;

  constructor(baseUrl: string, token: string, timeoutMs = 20_000) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.#token = token;
    this.#timeoutMs = timeoutMs;
  }

  async #send(method: 'GET' | 'POST', path: string, query?: Query): Promise<Response> {
    const url = new URL(`${this.baseUrl}/api/v4/${path}`);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v === undefined) continue;
      if (Array.isArray(v)) for (const x of v) url.searchParams.append(k, x);
      else url.searchParams.set(k, String(v));
    }
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: { 'PRIVATE-TOKEN': this.#token, Accept: 'application/json' },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch (e) {
      throw new GitLabError(networkMessage(e, url.host), undefined);
    }
    if (!res.ok) throw new GitLabError(httpMessage(res.status, await readDetail(res)), res.status);
    return res;
  }

  async #json<T>(method: 'GET' | 'POST', path: string, query?: Query): Promise<{ data: T; res: Response }> {
    const res = await this.#send(method, path, query);
    const type = res.headers.get('content-type') ?? '';
    if (!type.includes('json')) {
      throw new GitLabError(
        `Expected JSON but got ${type || 'no content type'} — the URL may not be GitLab, or SSO / Cloudflare Access is in the way`,
        res.status,
      );
    }
    return { data: (await res.json()) as T, res };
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

  async #post<T>(path: string): Promise<T> {
    return (await this.#json<T>('POST', path)).data;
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
