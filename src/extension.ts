import * as vscode from 'vscode';
import { AccountStore } from './accounts.ts';
import { openMergeRequestFromUri, registerCommands } from './commands.ts';
import { getConfig } from './config.ts';
import { Dashboard } from './dashboard.ts';
import { JobLogProvider } from './jobLog.ts';
import { Leader } from './leader.ts';
import { MergeRequestOverview } from './mrOverview.ts';
import { MR_VIEW_ID, MergeRequestTree } from './mrTree.ts';
import { Notifier } from './notifier.ts';
import { StatusBar } from './statusBar.ts';
import { registerTerminalLinks } from './terminalLinks.ts';
import { PipelineTree, VIEW_ID } from './tree.ts';

/** Settings that change what we fetch (vs. how we display it). */
const FETCH_SETTINGS = ['onlyMine', 'maxProjectsPerAccount', 'pipelinesPerProject', 'excludeProjects', 'pollIntervalSeconds'];

/** Returned from activate() so integration tests can drive the extension without UI prompts. */
export interface ExtensionApi {
  store: AccountStore;
  dashboard: Dashboard;
  tree: PipelineTree;
  logs: JobLogProvider;
  overview: MergeRequestOverview;
  mrTree: MergeRequestTree;
}

export function activate(context: vscode.ExtensionContext): ExtensionApi {
  const store = new AccountStore(context);
  const logs = new JobLogProvider(store);
  const overview = new MergeRequestOverview(store, logs);
  const dashboard = new Dashboard(store, new Leader(context.globalStorageUri.fsPath), new Notifier(logs));
  const tree = new PipelineTree(store, dashboard);
  const view = vscode.window.createTreeView(VIEW_ID, { treeDataProvider: tree, showCollapseAll: true });
  const mrTree = new MergeRequestTree(store);
  const mrView = vscode.window.createTreeView(MR_VIEW_ID, { treeDataProvider: mrTree, showCollapseAll: true });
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
    overview,
    dashboard,
    tree,
    view,
    mrTree,
    mrView,
    // The Merge Requests view requests nothing while hidden. An already visible view fires no event, hence the first call below.
    mrView.onDidChangeVisibility((e) => mrTree.setVisible(e.visible)),
    // A merge request approved or merged from its overview: the view shows the change now, not at its next poll.
    overview.onDidAct(() => void mrTree.reloadAfterChange()),
    statusBar,
    ...registerCommands({ store, dashboard, tree, logs, overview, mrTree }),
    // `vscode://danglebz.gitlab-pipelines-multi-instance/mr?url=<merge request URL>` (activation event `onUri`).
    vscode.window.registerUriHandler({ handleUri: (uri) => openMergeRequestFromUri({ store, overview }, uri) }),
    // Ctrl/Cmd+click on a merge request URL in the terminal.
    registerTerminalLinks({ store, overview }),
    store.onDidChange(syncContext),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('gitlabPipelines')) return;
      syncContext();
      if (e.affectsConfiguration('gitlabPipelines.pollIntervalSeconds')) void mrTree.refresh(); // reloads a visible view, which restarts its timer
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
  mrTree.setVisible(mrView.visible);
  void dashboard.refresh();
  return { store, dashboard, tree, logs, overview, mrTree };
}

export function deactivate(): void {}
