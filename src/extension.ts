import * as vscode from 'vscode';
import { AccountStore } from './accounts.ts';
import { registerCommands } from './commands.ts';
import { getConfig } from './config.ts';
import { Dashboard } from './dashboard.ts';
import { JobLogProvider } from './jobLog.ts';
import { Leader } from './leader.ts';
import { Notifier } from './notifier.ts';
import { StatusBar } from './statusBar.ts';
import { PipelineTree, VIEW_ID } from './tree.ts';

/** Settings that change what we fetch (vs. how we display it). */
const FETCH_SETTINGS = ['onlyMine', 'maxProjectsPerAccount', 'pipelinesPerProject', 'excludeProjects', 'pollIntervalSeconds'];

/** Returned from activate() so integration tests can drive the extension without UI prompts. */
export interface ExtensionApi {
  store: AccountStore;
  dashboard: Dashboard;
  tree: PipelineTree;
  logs: JobLogProvider;
}

export function activate(context: vscode.ExtensionContext): ExtensionApi {
  const store = new AccountStore(context);
  const logs = new JobLogProvider(store);
  const dashboard = new Dashboard(store, new Leader(context.globalStorageUri.fsPath), new Notifier(logs));
  const tree = new PipelineTree(store, dashboard);
  const view = vscode.window.createTreeView(VIEW_ID, { treeDataProvider: tree, showCollapseAll: true });
  const statusBar = new StatusBar(store, dashboard, view);

  const syncContext = () => {
    const cfg = getConfig();
    void vscode.commands.executeCommand('setContext', 'gitlabPipelines.hasAccounts', store.list().length > 0);
    void vscode.commands.executeCommand('setContext', 'gitlabPipelines.onlyMine', cfg.onlyMine);
    void vscode.commands.executeCommand('setContext', 'gitlabPipelines.statusFilterActive', cfg.statusFilter !== 'all');
  };

  context.subscriptions.push(
    store,
    logs,
    dashboard,
    tree,
    view,
    statusBar,
    ...registerCommands({ store, dashboard, tree, logs }),
    store.onDidChange(syncContext),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('gitlabPipelines')) return;
      syncContext();
      if (FETCH_SETTINGS.some((k) => e.affectsConfiguration(`gitlabPipelines.${k}`))) {
        dashboard.resetBaselines();
        void dashboard.refresh();
      } else {
        tree.refresh();
      }
      if (e.affectsConfiguration('gitlabPipelines.log.timestamps')) logs.refreshAll();
    }),
  );

  syncContext();
  void dashboard.refresh();
  return { store, dashboard, tree, logs };
}

export function deactivate(): void {}
