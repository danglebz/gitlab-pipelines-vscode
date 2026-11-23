import * as vscode from 'vscode';
import type { AccountStore } from './accounts.ts';
import type { Dashboard } from './dashboard.ts';
import { getConfig, type Config } from './config.ts';
import { isActive } from './status.ts';
import type { Node } from './tree.ts';
import { prettyRef } from './util.ts';

function describeFilters(cfg: Config): string | undefined {
  const parts: string[] = [];
  if (cfg.onlyMine) parts.push('mine only');
  if (cfg.statusFilter === 'active') parts.push('running / pending');
  if (cfg.statusFilter === 'failed') parts.push('failed');
  return parts.length ? `Filter: ${parts.join(' · ')}` : undefined;
}

/** Status-bar summary + activity-bar badge, both based on the newest pipeline of each branch. */
export class StatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('gitlabPipelines.status', vscode.StatusBarAlignment.Left, 20);
  private readonly subs: vscode.Disposable[];

  constructor(
    private readonly store: AccountStore,
    private readonly dashboard: Dashboard,
    private readonly view: vscode.TreeView<Node>,
  ) {
    this.item.name = 'GitLab Pipelines';
    this.item.command = 'workbench.view.extension.gitlabPipelines';
    this.subs = [
      dashboard.onDidChange(() => this.update()),
      store.onDidChange(() => this.update()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('gitlabPipelines')) this.update();
      }),
    ];
    this.update();
  }

  update(): void {
    this.view.message = describeFilters(getConfig());
    const accounts = this.store.list();
    if (!accounts.length) {
      this.item.hide();
      this.view.badge = undefined;
      return;
    }

    let running = 0;
    const failed: string[] = [];
    const errors: string[] = [];
    for (const acc of accounts) {
      const snap = this.dashboard.snapshot(acc.id);
      if (!snap) continue;
      if (snap.error) errors.push(`${acc.label}: ${snap.error}`);
      for (const { project, pipelines } of snap.projects) {
        const refs = new Set<string>();
        for (const p of pipelines) {
          if (refs.has(p.ref)) continue;
          refs.add(p.ref);
          if (isActive(p.status)) running++;
          else if (p.status === 'failed') failed.push(`${acc.label} · ${project.path_with_namespace} (${prettyRef(p.ref)})`);
        }
      }
    }

    const parts = ['CI'];
    if (running) parts.push(`$(sync~spin) ${running}`);
    if (failed.length) parts.push(`$(error) ${failed.length}`);
    if (!running && !failed.length) parts.push('$(pass)');
    if (errors.length) parts.push('$(warning)');
    this.item.text = parts.join(' ');

    const tip = new vscode.MarkdownString();
    tip.appendMarkdown('**GitLab Pipelines**\n\n');
    tip.appendText(`${running} running · ${failed.length} failing (latest pipeline of each branch)`);
    for (const f of failed.slice(0, 10)) tip.appendText(`\n❌ ${f}`);
    if (failed.length > 10) tip.appendText(`\n… and ${failed.length - 10} more`);
    for (const e of errors) tip.appendText(`\n⚠️ ${e}`);
    this.item.tooltip = tip;
    this.item.show();

    this.view.badge = failed.length
      ? { value: failed.length, tooltip: `${failed.length} failing branch${failed.length === 1 ? '' : 'es'}` }
      : undefined;
  }

  dispose(): void {
    this.item.dispose();
    for (const s of this.subs) s.dispose();
  }
}
