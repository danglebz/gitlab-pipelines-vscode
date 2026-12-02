import * as vscode from 'vscode';

// The pure helpers live in pipelineStatus.ts (plain Node); re-exported here so importers keep working.
export { isActive, isTerminal, statusText, aggregateStatus, sourceLabel } from './pipelineStatus.ts';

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
