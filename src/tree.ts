import * as vscode from 'vscode';
import type { AccountStore } from './accounts.ts';
import type { Dashboard, ProjectEntry } from './dashboard.ts';
import { errorMessage, type GlJob, type GlPipeline } from './gitlab.ts';
import { getConfig, type StatusFilter } from './config.ts';
import { aggregateStatus, isActive, statusIcon, statusText } from './status.ts';
import { daysUntil, formatDuration, mergeRequestIidFromRef, personWithUsername, pipelineRowText, prettyRef, timeAgo } from './util.ts';

export const VIEW_ID = 'gitlabPipelines.dashboard';

export interface AccountNode {
  kind: 'account';
  accountId: string;
}
export interface ProjectNode {
  kind: 'project';
  accountId: string;
  entry: ProjectEntry;
  pipelines: GlPipeline[];
}
export interface PipelineNode {
  kind: 'pipeline';
  accountId: string;
  entry: ProjectEntry;
  pipeline: GlPipeline;
}
export interface StageNode {
  kind: 'stage';
  accountId: string;
  entry: ProjectEntry;
  pipeline: GlPipeline;
  name: string;
  jobs: GlJob[];
}
export interface JobNode {
  kind: 'job';
  accountId: string;
  entry: ProjectEntry;
  pipeline: GlPipeline;
  job: GlJob;
}
export interface InfoNode {
  kind: 'info';
  id: string;
  label: string;
  icon: vscode.ThemeIcon;
  description?: string;
  tooltip?: string;
  command?: vscode.Command;
}
export type Node = AccountNode | ProjectNode | PipelineNode | StageNode | JobNode | InfoNode;

const PIPELINE_RETRYABLE = new Set(['failed', 'canceled']);
const JOB_RETRYABLE = new Set(['failed', 'canceled']);
const JOB_CANCELABLE = new Set(['created', 'waiting_for_resource', 'preparing', 'pending', 'running']);
const { None, Collapsed, Expanded } = vscode.TreeItemCollapsibleState;

export function matchesFilter(p: GlPipeline, filter: StatusFilter): boolean {
  if (filter === 'failed') return p.status === 'failed';
  if (filter === 'active') return isActive(p.status);
  return true;
}

/** "job;rw;manual;" — menus match flags with `viewItem =~ /;rw;/`. */
const contextValue = (kind: string, flags: Array<string | false | undefined>) =>
  `${kind};${flags.filter((f): f is string => !!f).map((f) => `${f};`).join('')}`;
export const shortPath = (path: string) => path.split('/').slice(-2).join('/');
export const fmtDate = (iso: string) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
export const info = (id: string, label: string, iconId: string, extra: Partial<InfoNode> = {}): InfoNode => ({
  kind: 'info',
  id,
  label,
  icon: new vscode.ThemeIcon(iconId),
  ...extra,
});

/** The tree item for an info node; the Merge Requests view draws its info nodes through this too. */
export function infoItem(node: InfoNode): vscode.TreeItem {
  const item = new vscode.TreeItem(node.label, None);
  item.id = `i:${node.id}`;
  item.iconPath = node.icon;
  item.description = node.description;
  item.tooltip = node.tooltip;
  item.command = node.command;
  return item;
}

export class PipelineTree implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<Node | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private pending: ReturnType<typeof setTimeout> | undefined;
  private readonly subs: vscode.Disposable[];

  constructor(
    private readonly store: AccountStore,
    private readonly dashboard: Dashboard,
  ) {
    this.subs = [dashboard.onDidChange(() => this.refresh()), store.onDidChange(() => this.refresh())];
  }

  /** Debounced: several accounts finishing a poll at once cause one redraw. */
  refresh(): void {
    clearTimeout(this.pending);
    this.pending = setTimeout(() => this.emitter.fire(), 100);
  }

  async getChildren(node?: Node): Promise<Node[]> {
    if (!node) return this.store.list().map((a): AccountNode => ({ kind: 'account', accountId: a.id }));
    const filter = getConfig().statusFilter;

    switch (node.kind) {
      case 'account': {
        const snap = this.dashboard.snapshot(node.accountId);
        if (!snap || (snap.loading && !snap.updatedAt && !snap.error)) return [info(`load:${node.accountId}`, 'Loading…', 'loading~spin')];
        const out: Node[] = [];
        if (snap.error) {
          out.push({
            ...info(`err:${node.accountId}`, snap.error, 'warning'),
            icon: new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground')),
            tooltip: snap.error,
            description: snap.authError ? 'click to update the token' : undefined,
            command: snap.authError ? { command: 'gitlabPipelines.updateToken', title: 'Update Token', arguments: [node] } : undefined,
          });
        }
        let shown = 0;
        for (const entry of snap.projects) {
          const pipelines = entry.pipelines.filter((p) => matchesFilter(p, filter));
          if (!pipelines.length) continue;
          out.push({ kind: 'project', accountId: node.accountId, entry, pipelines });
          shown++;
        }
        if (!shown && !snap.error) {
          out.push(info(`empty:${node.accountId}`, filter === 'all' ? 'No pipelines found' : 'No pipelines match the filter', 'info'));
        }
        return out;
      }
      case 'project':
        return node.pipelines.map((pipeline): PipelineNode => ({ kind: 'pipeline', accountId: node.accountId, entry: node.entry, pipeline }));
      case 'pipeline': {
        try {
          const jobs = await this.dashboard.jobsFor(node.accountId, node.entry.project.id, node.pipeline);
          if (!jobs.length) return [info(`nojobs:${node.accountId}:${node.pipeline.id}`, 'No jobs', 'circle-outline')];
          // GitLab creates jobs stage by stage, so ordering by id recovers the stage order.
          const stages = new Map<string, GlJob[]>();
          for (const job of [...jobs].sort((a, b) => a.id - b.id)) {
            const list = stages.get(job.stage) ?? [];
            list.push(job);
            stages.set(job.stage, list);
          }
          return [...stages].map(([name, stageJobs]): StageNode => ({ kind: 'stage', accountId: node.accountId, entry: node.entry, pipeline: node.pipeline, name, jobs: stageJobs }));
        } catch (e) {
          return [info(`jobserr:${node.accountId}:${node.pipeline.id}`, `Could not load jobs: ${errorMessage(e)}`, 'warning')];
        }
      }
      case 'stage':
        return [...node.jobs]
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
          .map((job): JobNode => ({ kind: 'job', accountId: node.accountId, entry: node.entry, pipeline: node.pipeline, job }));
      default:
        return [];
    }
  }

  getTreeItem(node: Node): vscode.TreeItem {
    switch (node.kind) {
      case 'account':
        return this.accountItem(node);
      case 'project':
        return this.projectItem(node);
      case 'pipeline':
        return this.pipelineItem(node);
      case 'stage':
        return this.stageItem(node);
      case 'job':
        return this.jobItem(node);
      case 'info':
        return infoItem(node);
    }
  }

  private canWrite(accountId: string): boolean {
    const acc = this.store.get(accountId);
    return !!acc && this.store.canWrite(acc);
  }

  private accountItem(node: AccountNode): vscode.TreeItem {
    const acc = this.store.get(node.accountId);
    const item = new vscode.TreeItem(acc?.label ?? '(removed)', Expanded);
    item.id = `a:${node.accountId}`;
    if (!acc) return item;

    const snap = this.dashboard.snapshot(acc.id);
    const canWrite = this.store.canWrite(acc);
    const days = daysUntil(acc.tokenExpiresAt);
    const desc = [`@${acc.username}`];
    if (!canWrite) desc.push('read-only');
    if (days !== undefined && days <= 14) desc.push(days < 0 ? 'token expired' : `token expires in ${days}d`);
    item.description = desc.join(' · ');

    if (snap?.authError || (days !== undefined && days < 0)) {
      item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'));
    } else if (snap?.loading && !snap.updatedAt) {
      item.iconPath = new vscode.ThemeIcon('loading~spin');
    } else {
      item.iconPath = new vscode.ThemeIcon(canWrite ? 'server' : 'lock');
    }

    const mode = acc.forceReadOnly
      ? 'view only (set manually)'
      : !this.store.hasApiScope(acc)
        ? 'view only (token has no api scope)'
        : 'view + retry / cancel / play / approve / merge / comment';
    item.tooltip = [
      acc.baseUrl,
      `@${acc.username} · ${mode}`,
      acc.tokenName ? `token: ${acc.tokenName}${acc.tokenExpiresAt ? ` (expires ${acc.tokenExpiresAt})` : ''}` : undefined,
      snap?.updatedAt ? `Last updated ${new Date(snap.updatedAt).toLocaleTimeString('en-GB')}` : undefined,
    ]
      .filter(Boolean)
      .join('\n');
    item.contextValue = contextValue('account', [canWrite && 'rw', acc.forceReadOnly && 'forcedro']);
    return item;
  }

  private projectItem(node: ProjectNode): vscode.TreeItem {
    const { project } = node.entry;
    const latest = node.pipelines[0];
    const item = new vscode.TreeItem(shortPath(project.path_with_namespace), Collapsed);
    item.id = `p:${node.accountId}:${project.id}`;
    item.iconPath = statusIcon(latest.status);
    item.description = `${prettyRef(latest.ref)} · ${timeAgo(latest.created_at)}`;
    item.tooltip = `${project.path_with_namespace}\nLatest: ${statusText(latest.status)} · ${latest.ref} · ${fmtDate(latest.created_at)}`;
    item.contextValue = 'project;';
    return item;
  }

  private pipelineItem(node: PipelineNode): vscode.TreeItem {
    const p = node.pipeline;
    const iid = mergeRequestIidFromRef(p.ref);
    const mr = iid === undefined ? undefined : node.entry.mergeRequests?.get(iid);
    const { label, description } = pipelineRowText(p, mr);
    const item = new vscode.TreeItem(label, Collapsed);
    item.id = `pl:${node.accountId}:${p.id}`;
    item.iconPath = statusIcon(p.status);
    item.description = description;
    item.tooltip = [
      mr && label,
      mr?.author ? `By ${personWithUsername(mr.author)}` : undefined,
      `${node.entry.project.path_with_namespace} #${p.iid} — ${statusText(p.status)}`,
      `ref: ${p.ref} · ${p.sha.slice(0, 8)}`,
      p.source ? `Source: ${p.source}` : undefined,
      `Created: ${fmtDate(p.created_at)}`,
      `Updated: ${fmtDate(p.updated_at)}`,
    ]
      .filter(Boolean)
      .join('\n');
    item.contextValue = contextValue('pipeline', [
      this.canWrite(node.accountId) && 'rw',
      PIPELINE_RETRYABLE.has(p.status) && 'retryable',
      isActive(p.status) && 'cancelable',
      iid !== undefined && 'mr',
    ]);
    return item;
  }

  private stageItem(node: StageNode): vscode.TreeItem {
    const status = aggregateStatus(node.jobs);
    const item = new vscode.TreeItem(node.name, status === 'success' || status === 'skipped' ? Collapsed : Expanded);
    item.id = `s:${node.accountId}:${node.pipeline.id}:${node.name}`;
    item.iconPath = statusIcon(status);
    const done = node.jobs.filter((j) => !isActive(j.status)).length;
    const unit = node.jobs.length === 1 ? 'job' : 'jobs';
    item.description = isActive(status) ? `${done}/${node.jobs.length} ${unit}` : `${node.jobs.length} ${unit}`;
    item.tooltip = `stage ${node.name} — ${statusText(status)}`;
    item.contextValue = 'stage;';
    return item;
  }

  private jobItem(node: JobNode): vscode.TreeItem {
    const j = node.job;
    const item = new vscode.TreeItem(j.name, None);
    item.id = `j:${node.accountId}:${j.id}`;
    item.iconPath = statusIcon(j.status, j.allow_failure);

    const desc: string[] = [];
    if (j.status === 'running') {
      desc.push(`${statusText(j.status)} ${j.started_at ? formatDuration((Date.now() - Date.parse(j.started_at)) / 1000) : ''}`.trim());
    } else if (j.status === 'success' || j.status === 'failed' || j.status === 'canceled') {
      if (j.duration) desc.push(formatDuration(j.duration));
    } else {
      desc.push(statusText(j.status));
    }
    if (j.status === 'failed' && j.allow_failure) desc.push('allowed to fail');
    item.description = desc.join(' · ');

    item.tooltip = [
      `${j.name} — ${statusText(j.status)}${j.status === 'failed' && j.allow_failure ? ' (allowed to fail)' : ''}`,
      `stage: ${j.stage}`,
      j.duration ? `Duration: ${formatDuration(j.duration)}${j.queued_duration ? ` (queued ${formatDuration(j.queued_duration)})` : ''}` : undefined,
      j.failure_reason ? `Reason: ${j.failure_reason}` : undefined,
      j.runner?.description ? `Runner: ${j.runner.description}` : undefined,
      j.user ? `By @${j.user.username}` : undefined,
      'Click to open the log',
    ]
      .filter(Boolean)
      .join('\n');
    item.command = { command: 'gitlabPipelines.openJobLog', title: 'Open Job Log', arguments: [node] };
    item.contextValue = contextValue('job', [
      this.canWrite(node.accountId) && 'rw',
      j.status === 'manual' && 'manual',
      JOB_RETRYABLE.has(j.status) && 'retryable',
      j.status === 'success' && 'rerunnable',
      JOB_CANCELABLE.has(j.status) && 'cancelable',
    ]);
    return item;
  }

  dispose(): void {
    clearTimeout(this.pending);
    this.emitter.dispose();
    for (const s of this.subs) s.dispose();
  }
}
