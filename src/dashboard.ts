import * as vscode from 'vscode';
import type { Account, AccountStore } from './accounts.ts';
import { GitLabError, errorMessage, mapLimit, type GitLabClient, type GlJob, type GlPipeline, type GlProject } from './gitlab.ts';
import { getConfig, type Config } from './config.ts';
import { isActive, isTerminal } from './status.ts';
import { isExcluded } from './util.ts';
import type { Leader } from './leader.ts';
import type { FinishedPipeline, Notifier } from './notifier.ts';

export interface ProjectEntry {
  project: GlProject;
  pipelines: GlPipeline[];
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

/** Polls every account, keeps the latest snapshot, and reports pipelines that just finished. */
export class Dashboard implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  private readonly snapshots = new Map<string, AccountSnapshot>();
  private readonly jobCache = new Map<string, { version: string; at: number; jobs: GlJob[] }>();
  private readonly jobRequests = new Map<string, Promise<GlJob[]>>();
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
    this.pruneJobCache();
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
      snap.projects = entries.slice(0, cfg.maxProjects);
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

  private pruneJobCache(): void {
    const live = new Set<string>();
    for (const snap of this.snapshots.values()) {
      for (const e of snap.projects) for (const p of e.pipelines) live.add(`${snap.accountId}:${p.id}`);
    }
    for (const key of [...this.jobCache.keys()]) if (!live.has(key)) this.jobCache.delete(key);
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.emitter.dispose();
    for (const s of this.subs) s.dispose();
  }
}
