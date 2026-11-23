import * as vscode from 'vscode';
import type { Account, AccountStore } from './accounts.ts';
import type { Dashboard } from './dashboard.ts';
import { GitLabClient, errorMessage, normalizeBaseUrl, type GlTokenInfo, type GlUser } from './gitlab.ts';
import { getConfig, updateSetting, type StatusFilter } from './config.ts';
import { LOG_SCHEME, type JobLogProvider } from './jobLog.ts';
import { VIEW_ID, type JobNode, type Node, type PipelineNode, type PipelineTree, type ProjectNode } from './tree.ts';

export interface Deps {
  store: AccountStore;
  dashboard: Dashboard;
  tree: PipelineTree;
  logs: JobLogProvider;
}

export function registerCommands(d: Deps): vscode.Disposable[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const reg = (id: string, fn: (...args: any[]) => unknown) => vscode.commands.registerCommand(`gitlabPipelines.${id}`, fn);
  return [
    reg('addAccount', () => addAccount(d)),
    reg('removeAccount', (n?: Node) => removeAccount(d, n)),
    reg('updateToken', (n?: Node) => updateToken(d, n)),
    reg('toggleReadOnly', (n?: Node) => toggleReadOnly(d, n)),
    reg('refresh', () => d.dashboard.refresh()),
    reg('filterStatus', pickStatusFilter),
    reg('filterStatus.active', pickStatusFilter),
    reg('onlyMine.enable', () => updateSetting('onlyMine', true)),
    reg('onlyMine.disable', () => updateSetting('onlyMine', false)),
    reg('openInBrowser', (n?: Node) => openInBrowser(d, n)),
    reg('openJobLog', async (n?: Node) => {
      if (n?.kind !== 'job') return;
      try {
        await d.logs.open(n.accountId, n.entry.project.id, n.job.id, n.job.name);
      } catch (e) {
        void vscode.window.showErrorMessage(`Could not open the log: ${errorMessage(e)}`);
      }
    }),
    reg('retryJob', (n?: JobNode) => n && runAction(d, n, 'Retry', (c) => c.retryJob(n.entry.project.id, n.job.id))),
    reg('cancelJob', (n?: JobNode) => n && runAction(d, n, 'Cancel', (c) => c.cancelJob(n.entry.project.id, n.job.id))),
    reg('playJob', (n?: JobNode) => n && runAction(d, n, 'Run', (c) => c.playJob(n.entry.project.id, n.job.id))),
    reg('retryPipeline', (n?: PipelineNode) => n && runAction(d, n, 'Retry', (c) => c.retryPipeline(n.entry.project.id, n.pipeline.id))),
    reg('cancelPipeline', (n?: PipelineNode) => n && runAction(d, n, 'Cancel', (c) => c.cancelPipeline(n.entry.project.id, n.pipeline.id))),
    reg('hideProject', (n?: ProjectNode) => n && hideProject(n)),
    reg('log.refresh', (uri?: vscode.Uri) => {
      const u = logUri(uri);
      if (u) d.logs.refresh(u);
    }),
    reg('log.openInBrowser', (uri?: vscode.Uri) => {
      const u = logUri(uri);
      const job = u && d.logs.jobFor(u);
      if (job) void vscode.env.openExternal(vscode.Uri.parse(job.web_url));
    }),
    reg('openSettings', () => vscode.commands.executeCommand('workbench.action.openSettings', '@ext:dabz.gitlab-pipelines-multi')),
  ];
}

// ---------- accounts ----------

async function askToken(baseUrl: string, title: string): Promise<string | undefined> {
  const pick = await vscode.window.showQuickPick(
    [
      { label: '$(key) I already have a token', scope: undefined },
      { label: '$(eye) Create a view-only token', description: 'scope read_api — opens GitLab', scope: 'read_api' },
      { label: '$(tools) Create a token that can retry / cancel / play', description: 'scope api — opens GitLab', scope: 'api' },
    ],
    { title, placeHolder: 'Personal Access Token', ignoreFocusOut: true },
  );
  if (!pick) return undefined;
  if (pick.scope) {
    const url = `${baseUrl}/-/user_settings/personal_access_tokens?name=${encodeURIComponent('VS Code Pipelines')}&scopes=${pick.scope}`;
    await vscode.env.openExternal(vscode.Uri.parse(url));
  }
  const token = await vscode.window.showInputBox({
    title,
    prompt: 'Paste the Personal Access Token (stored in the OS keychain)',
    password: true,
    ignoreFocusOut: true,
    validateInput: (v) => (v.length > 0 && !v.trim() ? 'Token cannot be blank' : undefined),
  });
  return token?.trim() || undefined;
}

async function verifyToken(baseUrl: string, token: string): Promise<{ user: GlUser; token?: GlTokenInfo } | undefined> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Checking token with ${new URL(baseUrl).host}…` },
    async () => {
      const client = new GitLabClient(baseUrl, token);
      try {
        const user = await client.getUser();
        return { user, token: await client.getTokenInfo() };
      } catch (e) {
        void vscode.window.showErrorMessage(`Could not connect to ${baseUrl}: ${errorMessage(e)}`);
        return undefined;
      }
    },
  );
}

const tokenFields = (v: { user: GlUser; token?: GlTokenInfo }) => ({
  username: v.user.username,
  userId: v.user.id,
  scopes: v.token?.scopes,
  tokenName: v.token?.name,
  tokenExpiresAt: v.token?.expires_at ?? null,
});

async function addAccount({ store, dashboard }: Deps): Promise<void> {
  const title = 'Add GitLab Account';
  const input = await vscode.window.showInputBox({
    title: `${title} (1/3)`,
    prompt: 'GitLab URL',
    placeHolder: 'https://gitlab.example.com',
    ignoreFocusOut: true,
    validateInput: (v) => {
      if (!v.trim()) return undefined; // don't complain before anything is typed
      try {
        normalizeBaseUrl(v);
        return undefined;
      } catch {
        return 'Invalid URL';
      }
    },
  });
  if (!input) return;
  const baseUrl = normalizeBaseUrl(input);

  const token = await askToken(baseUrl, `${title} (2/3)`);
  if (!token) return;
  const verified = await verifyToken(baseUrl, token);
  if (!verified) return;

  const host = new URL(baseUrl).host;
  const label = await vscode.window.showInputBox({ title: `${title} (3/3)`, prompt: 'Display name', value: host, ignoreFocusOut: true });
  if (label === undefined) return;

  const acc = await store.add({ label: label.trim() || host, baseUrl, ...tokenFields(verified) }, token);
  const mode = store.canWrite(acc) ? 'can view and retry / cancel / play' : 'read-only';
  void vscode.window.showInformationMessage(`Added ${acc.label} (@${acc.username}) — ${mode}`);
  void dashboard.refresh();
}

async function resolveAccount(store: AccountStore, node?: Node): Promise<Account | undefined> {
  if (node && 'accountId' in node) return store.get(node.accountId);
  const accounts = store.list();
  if (!accounts.length) {
    void vscode.window.showInformationMessage('No GitLab accounts yet');
    return undefined;
  }
  if (accounts.length === 1) return accounts[0];
  const pick = await vscode.window.showQuickPick(
    accounts.map((a) => ({ label: a.label, description: `@${a.username} · ${a.baseUrl}`, account: a })),
    { placeHolder: 'Select an account' },
  );
  return pick?.account;
}

async function removeAccount({ store, dashboard }: Deps, node?: Node): Promise<void> {
  const acc = await resolveAccount(store, node);
  if (!acc) return;
  const ok = await vscode.window.showWarningMessage(
    `Remove account ${acc.label} (@${acc.username})?`,
    {
      modal: true,
      detail: 'The token is deleted from VS Code\'s keychain too. It still exists on GitLab — revoke it there if you no longer need it.',
    },
    'Remove',
  );
  if (ok !== 'Remove') return;
  await store.remove(acc.id);
  void dashboard.refresh();
}

async function updateToken({ store, dashboard }: Deps, node?: Node): Promise<void> {
  const acc = await resolveAccount(store, node);
  if (!acc) return;
  const token = await askToken(acc.baseUrl, `Update token: ${acc.label}`);
  if (!token) return;
  const verified = await verifyToken(acc.baseUrl, token);
  if (!verified) return;
  if (verified.user.id !== acc.userId) {
    const use = 'Use This Token';
    const ok = await vscode.window.showWarningMessage(
      `This token belongs to @${verified.user.username}, not @${acc.username}`,
      { modal: true },
      use,
    );
    if (ok !== use) return;
  }
  await store.setToken(acc.id, token, tokenFields(verified));
  void vscode.window.showInformationMessage(`Token updated for ${acc.label}`);
  void dashboard.refresh();
}

async function toggleReadOnly({ store }: Deps, node?: Node): Promise<void> {
  const acc = await resolveAccount(store, node);
  if (!acc) return;
  if (!acc.forceReadOnly) {
    await store.update(acc.id, { forceReadOnly: true });
    void vscode.window.showInformationMessage(`${acc.label} is now read-only`);
    return;
  }
  await store.update(acc.id, { forceReadOnly: false });
  void vscode.window.showInformationMessage(
    store.hasApiScope(acc)
      ? `${acc.label} can now retry / cancel / play`
      : `${acc.label} unlocked, but its token only has read_api — update the token to one with the api scope to run actions`,
  );
}

// ---------- view ----------

async function pickStatusFilter(): Promise<void> {
  const current = getConfig().statusFilter;
  const options: Array<{ label: string; value: StatusFilter }> = [
    { label: '$(list-flat) All', value: 'all' },
    { label: '$(sync) Running / pending', value: 'active' },
    { label: '$(error) Failed', value: 'failed' },
  ];
  const pick = await vscode.window.showQuickPick(
    options.map((o) => ({ ...o, description: o.value === current ? 'current' : undefined })),
    { placeHolder: 'Filter pipelines by status' },
  );
  if (pick) await updateSetting('statusFilter', pick.value);
}

async function hideProject(node: ProjectNode): Promise<void> {
  const path = node.entry.project.path_with_namespace;
  const list = getConfig().excludeProjects;
  if (!list.includes(path)) await updateSetting('excludeProjects', [...list, path]);
  const open = 'Open Settings';
  const pick = await vscode.window.showInformationMessage(`Hid ${path} — undo in gitlabPipelines.excludeProjects`, open);
  if (pick === open) void vscode.commands.executeCommand('workbench.action.openSettings', 'gitlabPipelines.excludeProjects');
}

function openInBrowser({ store }: Deps, node?: Node): void {
  let url: string | undefined;
  switch (node?.kind) {
    case 'account':
      url = store.get(node.accountId)?.baseUrl;
      break;
    case 'project':
      url = node.entry.project.web_url;
      break;
    case 'pipeline':
    case 'stage':
      url = node.pipeline.web_url;
      break;
    case 'job':
      url = node.job.web_url;
      break;
  }
  if (url) void vscode.env.openExternal(vscode.Uri.parse(url));
}

function logUri(uri?: vscode.Uri): vscode.Uri | undefined {
  const u = uri ?? vscode.window.activeTextEditor?.document.uri;
  return u?.scheme === LOG_SCHEME ? u : undefined;
}

// ---------- actions ----------

const PAST: Record<'Retry' | 'Cancel' | 'Run', string> = { Retry: 'Retried', Cancel: 'Canceled', Run: 'Started' };

async function runAction(
  { store, dashboard }: Deps,
  node: PipelineNode | JobNode,
  verb: 'Retry' | 'Cancel' | 'Run',
  fn: (client: GitLabClient) => Promise<unknown>,
): Promise<void> {
  const acc = store.get(node.accountId);
  if (!acc) return;
  if (!store.canWrite(acc)) {
    void vscode.window.showWarningMessage(`Account ${acc.label} is read-only`);
    return;
  }
  const target = node.kind === 'job' ? `job "${node.job.name}"` : `pipeline #${node.pipeline.iid} (${node.pipeline.ref})`;
  if (getConfig().confirmActions) {
    const ok = await vscode.window.showWarningMessage(
      `${verb} ${target}?`,
      { modal: true, detail: `${node.entry.project.path_with_namespace} · ${acc.label}` },
      verb,
    );
    if (ok !== verb) return;
  }
  const client = await store.client(acc);
  if (!client) return;
  try {
    await vscode.window.withProgress({ location: { viewId: VIEW_ID } }, () => fn(client));
    vscode.window.setStatusBarMessage(`$(check) ${PAST[verb]} ${target}`, 4000);
  } catch (e) {
    void vscode.window.showErrorMessage(`Could not ${verb.toLowerCase()} ${target}: ${errorMessage(e)}`);
  }
  const reload = () => {
    dashboard.invalidateJobs(node.accountId, node.pipeline.id);
    return dashboard.refresh();
  };
  await reload();
  setTimeout(() => void reload(), 5000);
}
