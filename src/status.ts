import * as vscode from 'vscode';

const ACTIVE = new Set(['created', 'waiting_for_resource', 'preparing', 'pending', 'running', 'canceling', 'scheduled']);
const TERMINAL = new Set(['success', 'failed', 'canceled', 'skipped']);

export const isActive = (status: string) => ACTIVE.has(status);
export const isTerminal = (status: string) => TERMINAL.has(status);

const TEXT: Record<string, string> = {
  success: 'passed',
  failed: 'failed',
  running: 'running',
  pending: 'pending',
  created: 'created',
  waiting_for_resource: 'waiting for resource',
  preparing: 'preparing',
  canceling: 'canceling',
  canceled: 'canceled',
  skipped: 'skipped',
  manual: 'manual',
  scheduled: 'scheduled',
};

export const statusText = (status: string) => TEXT[status] ?? status;

const icon = (id: string, color?: string) => new vscode.ThemeIcon(id, color ? new vscode.ThemeColor(color) : undefined);

export function statusIcon(status: string, allowFailure = false): vscode.ThemeIcon {
  switch (status) {
    case 'success':
      return icon('pass', 'testing.iconPassed');
    case 'failed':
      return allowFailure ? icon('warning', 'list.warningForeground') : icon('error', 'testing.iconFailed');
    case 'running':
      return icon('sync~spin', 'charts.blue');
    case 'pending':
    case 'created':
    case 'waiting_for_resource':
    case 'preparing':
      return icon('clock', 'charts.yellow');
    case 'canceling':
    case 'canceled':
      return icon('circle-slash', 'disabledForeground');
    case 'skipped':
      return icon('debug-step-over', 'disabledForeground');
    case 'manual':
      return icon('play-circle', 'charts.purple');
    case 'scheduled':
      return icon('watch', 'charts.purple');
    default:
      return icon('circle-outline');
  }
}

/** Roll job statuses up into one stage status, the way the GitLab UI does. */
export function aggregateStatus(jobs: ReadonlyArray<{ status: string; allow_failure: boolean }>): string {
  const has = (s: string) => jobs.some((j) => j.status === s);
  if (has('running')) return 'running';
  if (jobs.some((j) => j.status === 'failed' && !j.allow_failure)) return 'failed';
  if (['pending', 'preparing', 'waiting_for_resource', 'created', 'canceling'].some(has)) return 'pending';
  if (has('scheduled')) return 'scheduled';
  if (has('manual')) return 'manual';
  if (has('canceled')) return 'canceled';
  if (jobs.length && jobs.every((j) => j.status === 'skipped')) return 'skipped';
  return 'success';
}

const SOURCE: Record<string, string | undefined> = {
  push: undefined,
  merge_request_event: 'MR',
  schedule: 'schedule',
  web: 'web',
  api: 'API',
  trigger: 'trigger',
  parent_pipeline: 'child',
  pipeline: 'multi-project',
};

export const sourceLabel = (source: string | undefined) => (source ? (source in SOURCE ? SOURCE[source] : source) : undefined);
