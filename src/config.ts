import * as vscode from 'vscode';

export type StatusFilter = 'all' | 'active' | 'failed';
export type NotifyMode = 'failed' | 'all' | 'off';

export interface Config {
  pollInterval: number;
  maxProjects: number;
  pipelinesPerProject: number;
  onlyMine: boolean;
  statusFilter: StatusFilter;
  excludeProjects: string[];
  notifications: NotifyMode;
  notifyOnlyMine: boolean;
  confirmActions: boolean;
  logTimestamps: boolean;
  logRefresh: number;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo));

export function getConfig(): Config {
  const c = vscode.workspace.getConfiguration('gitlabPipelines');
  return {
    pollInterval: clamp(c.get('pollIntervalSeconds', 30), 10, 3600),
    maxProjects: clamp(c.get('maxProjectsPerAccount', 15), 1, 50),
    pipelinesPerProject: clamp(c.get('pipelinesPerProject', 3), 1, 20),
    onlyMine: c.get('onlyMine', false),
    statusFilter: c.get<StatusFilter>('statusFilter', 'all'),
    excludeProjects: c.get<string[]>('excludeProjects', []),
    notifications: c.get<NotifyMode>('notifications', 'failed'),
    notifyOnlyMine: c.get('notifyOnlyMine', true),
    confirmActions: c.get('confirmActions', true),
    logTimestamps: c.get('log.timestamps', false),
    logRefresh: clamp(c.get('log.refreshSeconds', 3), 1, 60),
  };
}

export function updateSetting(key: string, value: unknown): Thenable<void> {
  return vscode.workspace.getConfiguration('gitlabPipelines').update(key, value, vscode.ConfigurationTarget.Global);
}
