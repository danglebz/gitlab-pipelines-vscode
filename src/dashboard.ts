import * as vscode from 'vscode';
import type { Account, AccountStore } from './accounts.ts';
import { GitLabError, errorMessage, mapLimit, type GitLabClient, type GlJob, type GlPipeline, type GlProject } from './gitlab.ts';
import { getConfig, type Config } from './config.ts';
import { isActive, isTerminal } from './status.ts';
import { isExcluded, mergeRequestIidFromRef, toMergeRequestSummary, type MergeRequestSummary } from './util.ts';
import type { Leader } from './leader.ts';
import type { FinishedPipeline, Notifier } from './notifier.ts';

export interface ProjectEntry {
  project: GlProject;
  pipelines: GlPipeline[];
  /** The merge requests of its merge request pipelines, by iid, for the titles and authors the rows show. */
  mergeRequests?: ReadonlyMap<number, MergeRequestSummary>;
}

export interface AccountSnapshot {
  accountId: string;
  projects: ProjectEntry[];
  loading: boolean;
  error?: string;
  authError?: boolean;
  updatedAt?: number;
}

const NO_PIPELINES_TTL = 10 * 60_000;
const FORBIDDEN_TTL = 30 * 60_000;
const ACTIVE_JOBS_TTL = 5_000;
/** A merge request title rarely changes, so a known one is asked again after 5 minutes, and a failed ask after 1. */
const MR_SUMMARY_TTL = 5 * 60_000;
const MR_SUMMARY_RETRY = 60_000;

/** Polls every account, keeps the latest snapshot, and reports pipelines that just finished. */
export class Dashboard implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  private readonly snapshots = new Map<string, AccountSnapshot>();
  private readonly jobCache = new Map<string, { version: string; at: number; jobs: GlJob[] }>();
  private readonly jobRequests = new Map<string, Promise<GlJob[]>>();
  /** "account:project:iid" -> the merge request, or none when GitLab didn't send it; asked again after `until`. */
  private readonly mrSummaries = new Map<string, { until: number; mr?: MergeRequestSummary }>();
  /** Projects with no pipelines (or no CI access): skip until TTL passes or the project shows new activity. */
  private readonly skipProjects = new Map<string, { until: number; activity: string }>();
  private readonly lastStatus = new Map<string, Map<number, string>>();
  private readonly baselined = new Set<string>();

  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: Promise<void> | undefined;
  private again = false;
  private skippedWhileUnfocused = false;
  private leaderNow = true;
  private readonly subs: vscode.Disposable[];

  constructor(
    private readonly store: AccountStore,
    private readonly leader: Leader,
    private readonly notifier: Notifier,
  ) {
    this.subs = [
      vscode.window.onDidChangeWindowState((s) => {
        if (s.focused && this.skippedWhileUnfocused) {
          this.skippedWhileUnfocused = false;
          // Another window was in charge meanwhile and already notified; don't replay what we missed.
          this.baselined.clear();
          void this.refresh();
        }
      }),
    ];
  }

  snapshot(accountId: string): AccountSnapshot | undefined {
    return this.snapshots.get(accountId);
  }

  /** Call when the set of fetched pipelines changes (filters, limits) so the next poll doesn't look like news. */
  resetBaselines(): void {
    this.baselined.clear();
    this.skipProjects.clear();
  }

  invalidateJobs(accountId: string, pipelineId: number): void {
    this.jobCache.delete(`${accountId}:${pipelineId}`);
  }

  refresh(): Promise<void> {
    if (this.inFlight) {
      this.again = true;
      return this.inFlight;
    }
    clearTimeout(this.timer);
    this.inFlight = (async () => {
      try {
        do {
          this.again = false;
          await this.pollAll();
        } while (this.again);
      } finally {
        this.inFlight = undefined;
        this.schedule();
      }
    })();
    return this.inFlight;
  }

  async jobsFor(accountId: string, projectId: number, pipeline: GlPipeline): Promise<GlJob[]> {
    const acc = this.store.get(accountId);
    const client = acc && (await this.store.client(acc));
    if (!client) return [];
    const key = `${accountId}:${pipeline.id}`;
    const version = `${pipeline.status}|${pipeline.updated_at}`;
    const cached = this.jobCache.get(key);
    if (cached && cached.version === version && (!isActive(pipeline.status) || Date.now() - cached.at < ACTIVE_JOBS_TTL)) {
      return cached.jobs;
    }
    let request = this.jobRequests.get(key);
    if (!request) {
      request = client
        .listPipelineJobs(projectId, pipeline.id)
        .then((jobs) => {
          this.jobCache.set(key, { version, at: Date.now(), jobs });
          return jobs;
        })
        .finally(() => this.jobRequests.delete(key));
      this.jobRequests.set(key, request);
    }
    return request;
  }

  private schedule(): void {
    clearTimeout(this.timer);
    if (!this.store.list().length) return;
    this.timer = setTimeout(() => void this.tick(), getConfig().pollInterval * 1000);
  }

  private async tick(): Promise<void> {
    const cfg = getConfig();
    if (!vscode.window.state.focused && !(await this.leader.check(false, cfg.pollInterval * 3000))) {
      this.skippedWhileUnfocused = true;
      this.schedule();
      return;
    }
    await this.refresh();
  }

  private async pollAll(): Promise<void> {
    const cfg = getConfig();
    this.leaderNow = await this.leader.check(vscode.window.state.focused, cfg.pollInterval * 3000);
    const accounts = this.store.list();
    const ids = new Set(accounts.map((a) => a.id));
    for (const id of [...this.snapshots.keys()]) {
      if (ids.has(id)) continue;
      this.snapshots.delete(id);
      this.lastStatus.delete(id);
      this.baselined.delete(id);
    }
    await Promise.all(accounts.map((a) => this.pollAccount(a, cfg)));
    this.pruneCaches();
  }

  private async pollAccount(acc: Account, cfg: Config): Promise<void> {
    let snap = this.snapshots.get(acc.id);
    if (!snap) {
      snap = { accountId: acc.id, projects: [], loading: true };
      this.snapshots.set(acc.id, snap);
    }
    snap.loading = true;
    try {
      const client = await this.store.client(acc);
      if (!client) throw new GitLabError('No token stored for this account — update the token', 401);

      const projects = (await client.listProjects(Math.min(100, cfg.maxProjects * 2))).filter(
        (p) => !isExcluded(p.path_with_namespace, cfg.excludeProjects),
      );
      const previous = new Map(snap.projects.map((e) => [e.project.id, e]));
      const now = Date.now();
      let attempted = 0;
      let failures = 0;
      let firstError: unknown;

      const results = await mapLimit(projects, 6, async (project): Promise<ProjectEntry | undefined> => {
        const key = `${acc.id}:${project.id}`;
        const skip = this.skipProjects.get(key);
        if (skip && skip.until > now && skip.activity === project.last_activity_at) return undefined;
        attempted++;
        try {
          const pipelines = await client.listPipelines(project.id, {
            perPage: cfg.pipelinesPerProject,
            username: cfg.onlyMine ? acc.username : undefined,
          });
          if (!pipelines.length) {
            this.skipProjects.set(key, { until: now + NO_PIPELINES_TTL, activity: project.last_activity_at });
            return undefined;
          }
          this.skipProjects.delete(key);
          return { project, pipelines };
        } catch (e) {
          if (e instanceof GitLabError && (e.status === 403 || e.status === 404)) {
            this.skipProjects.set(key, { until: now + FORBIDDEN_TTL, activity: project.last_activity_at });
            return undefined;
          }
          failures++;
          firstError ??= e;
          return previous.get(project.id);
        }
      });
      if (attempted > 0 && failures === attempted) throw firstError;

      const entries = results
        .filter((e): e is ProjectEntry => e !== undefined)
        .sort((a, b) => Date.parse(b.pipelines[0].created_at) - Date.parse(a.pipelines[0].created_at));

      this.detectFinished(acc, client, entries, cfg);
      const shown = entries.slice(0, cfg.maxProjects);
      // Only for the projects shown: the list holds up to twice as many.
      await mapLimit(shown, 6, async (e) => {
        e.mergeRequests = await this.mergeRequestsFor(acc.id, client, e.project.id, e.pipelines);
      });
      snap.projects = shown;
      snap.error = failures ? `${failures} project(s) failed to load: ${errorMessage(firstError)}` : undefined;
      snap.authError = false;
      snap.updatedAt = Date.now();
    } catch (e) {
      snap.error = errorMessage(e);
      snap.authError = e instanceof GitLabError && e.status === 401;
    } finally {
      snap.loading = false;
      this.emitter.fire();
    }
  }

  private detectFinished(acc: Account, client: GitLabClient, entries: ProjectEntry[], cfg: Config): void {
    const before = this.lastStatus.get(acc.id);
    const now = new Map<number, string>();
    for (const e of entries) for (const p of e.pipelines) now.set(p.id, p.status);
    this.lastStatus.set(acc.id, now);

    if (!before || !this.baselined.has(acc.id)) {
      this.baselined.add(acc.id);
      return;
    }
    if (!this.leaderNow || cfg.notifications === 'off') return;

    // Only report what changed recently; protects against replaying old results after gaps.
    const cutoff = Date.now() - Math.max(120, cfg.pollInterval * 3) * 1000;
    const finished: FinishedPipeline[] = [];
    for (const e of entries) {
      for (const p of e.pipelines) {
        if (!isTerminal(p.status) || before.get(p.id) === p.status) continue;
        if (Date.parse(p.updated_at) < cutoff) continue;
        finished.push({ project: e.project, pipeline: p });
      }
    }
    if (finished.length) void this.notifier.pipelinesFinished(acc, client, finished, cfg);
  }

  /**
   * The merge requests of a project's merge request pipelines, from the cache, asking GitLab in one request for the
   * ones not known or due again. Never throws: without a title a row shows "!583" as before, so a failure only means
   * GitLab is asked again a minute later (403 or 404, when the merge requests are hidden from the user: 30 minutes).
   */
  private async mergeRequestsFor(
    accountId: string,
    client: GitLabClient,
    projectId: number,
    pipelines: readonly GlPipeline[],
  ): Promise<ReadonlyMap<number, MergeRequestSummary> | undefined> {
    const iids = [...new Set(pipelines.map((p) => mergeRequestIidFromRef(p.ref)).filter((iid) => iid !== undefined))];
    if (!iids.length) return undefined;
    const key = (iid: number) => `${accountId}:${projectId}:${iid}`;
    const now = Date.now();
    const due = iids.filter((iid) => (this.mrSummaries.get(key(iid))?.until ?? 0) <= now);
    if (due.length) {
      try {
        const found = new Map((await client.listMergeRequestsByIid(projectId, due)).map((mr) => [mr.iid, mr]));
        for (const iid of due) {
          const mr = found.get(iid);
          this.mrSummaries.set(key(iid), { until: now + MR_SUMMARY_TTL, mr: mr && toMergeRequestSummary(mr) });
        }
      } catch (e) {
        const hidden = e instanceof GitLabError && (e.status === 403 || e.status === 404);
        for (const iid of due) {
          this.mrSummaries.set(key(iid), { until: now + (hidden ? FORBIDDEN_TTL : MR_SUMMARY_RETRY), mr: this.mrSummaries.get(key(iid))?.mr });
        }
      }
    }
    const out = new Map<number, MergeRequestSummary>();
    for (const iid of iids) {
      const mr = this.mrSummaries.get(key(iid))?.mr;
      if (mr) out.set(iid, mr);
    }
    return out;
  }

  /** Drops the jobs and merge requests of pipelines no snapshot shows any more. */
  private pruneCaches(): void {
    const live = new Set<string>();
    const liveMergeRequests = new Set<string>();
    for (const snap of this.snapshots.values()) {
      for (const e of snap.projects) {
        for (const p of e.pipelines) {
          live.add(`${snap.accountId}:${p.id}`);
          const iid = mergeRequestIidFromRef(p.ref);
          if (iid !== undefined) liveMergeRequests.add(`${snap.accountId}:${e.project.id}:${iid}`);
        }
      }
    }
    for (const key of [...this.jobCache.keys()]) if (!live.has(key)) this.jobCache.delete(key);
    for (const key of [...this.mrSummaries.keys()]) if (!liveMergeRequests.has(key)) this.mrSummaries.delete(key);
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.emitter.dispose();
    for (const s of this.subs) s.dispose();
  }
}
