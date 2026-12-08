import * as vscode from 'vscode';
import type { Account, AccountStore } from './accounts.ts';
import { getConfig } from './config.ts';
import { GitLabError, errorMessage, projectPathFromWebUrl, type GlMergeRequest, type MergeRequestGroup, type Page } from './gitlab.ts';
import { displayState, type MergeRequestDisplayState } from './mergeRequest.ts';
import { fmtDate, info, infoItem, shortPath, type InfoNode } from './tree.ts';
import { personName, personWithUsername, timeAgo } from './util.ts';

export const MR_VIEW_ID = 'gitlabPipelines.mergeRequests';

export interface MrAccountNode {
  kind: 'mraccount';
  accountId: string;
}
export interface MrGroupNode {
  kind: 'mrgroup';
  accountId: string;
  group: MergeRequestGroup;
}
export interface MergeRequestNode {
  kind: 'mr';
  accountId: string;
  group: MergeRequestGroup;
  mr: GlMergeRequest;
}
export type MrNode = MrAccountNode | MrGroupNode | MergeRequestNode | InfoNode;

const { None, Collapsed, Expanded } = vscode.TreeItemCollapsibleState;

/** The groups of an account, in the order the view shows them (spec §9.1). */
const GROUPS: ReadonlyArray<{ group: MergeRequestGroup; label: string; state: vscode.TreeItemCollapsibleState }> = [
  { group: 'review_requested', label: 'Review requested', state: Expanded },
  { group: 'assigned', label: 'Assigned to me', state: Expanded },
  { group: 'created', label: 'Created by me', state: Collapsed },
];

/** At most this many per group; one more page than this is "20+" and the overflow node. */
const PER_GROUP = 20;

/** The icon per state word (DESIGN.md). The view lists open merge requests only, so merged and closed are for odd data. */
const STATE_ICON: Record<MergeRequestDisplayState, string> = {
  open: 'git-pull-request',
  draft: 'git-pull-request-draft',
  merged: 'git-merge',
  closed: 'git-pull-request-closed',
};

const NO_TOKEN = 'No token stored for this account';

type GroupPages = Map<MergeRequestGroup, Page<GlMergeRequest>>;

interface AccountError {
  message: string;
  /** 401: the error node offers Update Token. */
  auth: boolean;
}

interface AccountData {
  /** The last good page of each group. A group whose request failed keeps its old page. */
  groups: GroupPages;
  loading: boolean;
  error?: AccountError;
  /** Ms epoch of the last result, good or bad. Undefined until the first one: that is the "first load". */
  settledAt?: number;
}

const countText = (page: Page<GlMergeRequest>) => (page.more ? `${page.items.length}+` : String(page.items.length));
const plural = (page: Page<GlMergeRequest>) => (page.items.length === 1 && !page.more ? '' : 's');

/** The project path of a merge request: from its web_url, else from `references.full` ("acme/api!510"). */
function projectPathOf(mr: GlMergeRequest, baseUrl: string | undefined): string {
  const fromWebUrl = baseUrl ? projectPathFromWebUrl(mr.web_url, baseUrl) : undefined;
  return fromWebUrl ?? /^(.+)!\d+$/.exec(mr.references?.full ?? '')?.[1] ?? '';
}

/**
 * The Merge Requests view (spec §9.1): per account, the open merge requests waiting for the user's review, assigned
 * to them, or created by them. It requests nothing while hidden. It loads when it becomes visible and re-polls
 * every `pollIntervalSeconds` while visible. Each load has a sequence number, and an answer for an older one is dropped.
 */
export class MergeRequestTree implements vscode.TreeDataProvider<MrNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<MrNode | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly data = new Map<string, AccountData>();
  private readonly subs: vscode.Disposable[];
  private visible = false;
  private disposed = false;
  /** A poll tick came while the window was unfocused: the view loads when focus returns. */
  private skippedWhileUnfocused = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Bumped by every load, and by hiding and disposing: a load applies its answers only while its number is current. */
  private seq = 0;
  private running: Promise<void> | undefined;

  constructor(private readonly store: AccountStore) {
    this.subs = [
      // Added, removed or re-tokened accounts: load again now. A load already running for the old set is superseded.
      store.onDidChange(() => {
        if (this.visible) void this.load();
        else this.prune(this.store.list());
      }),
      // The Pipelines dashboard does the same: a window nobody is looking at polls nothing, and catches up when focus returns.
      vscode.window.onDidChangeWindowState((state) => {
        if (!state.focused || !this.skippedWhileUnfocused) return;
        this.skippedWhileUnfocused = false;
        if (this.visible && !this.disposed) void this.load();
      }),
    ];
  }

  /** Whether the view is showing. The Refresh Merge Requests command shows a hidden view instead of reloading it. */
  get isVisible(): boolean {
    return this.visible;
  }

  /** Load when it becomes visible; poll only while visible. Hiding drops the answers still on their way. */
  setVisible(visible: boolean): void {
    if (this.disposed || visible === this.visible) return;
    this.visible = visible;
    if (visible) {
      void this.load();
      return;
    }
    clearTimeout(this.timer);
    this.seq++;
    this.running = undefined;
  }

  /**
   * Reloads now, even in an unfocused window. A load already running is shared, so a double click is one set of requests.
   * While the view is hidden it does nothing: the view loads when it is shown, and a hidden view requests nothing.
   */
  refresh(): Promise<void> {
    if (!this.visible || this.disposed) return Promise.resolve();
    return this.running ?? this.load();
  }

  /**
   * A merge request changed from this window (approved, merged): reloads now. Unlike `refresh` it never shares a load that
   * is running, because that load may have started before the change; the new one supersedes it. Hidden: nothing, as `refresh`.
   */
  reloadAfterChange(): Promise<void> {
    if (!this.visible || this.disposed) return Promise.resolve();
    return this.load();
  }

  private load(): Promise<void> {
    clearTimeout(this.timer);
    this.skippedWhileUnfocused = false; // whatever skipped a tick, this load is the catch-up
    const seq = ++this.seq;
    const accounts = this.store.list();
    this.prune(accounts);
    for (const acc of accounts) this.data.set(acc.id, { groups: new Map(), ...this.data.get(acc.id), loading: true });
    this.emitter.fire();

    const run: Promise<void> = Promise.all(accounts.map((acc) => this.loadAccount(acc, seq))).then(() => {
      if (this.running === run) this.running = undefined;
      if (seq === this.seq) this.schedule();
    });
    this.running = run;
    return run;
  }

  private schedule(): void {
    clearTimeout(this.timer);
    if (!this.visible || this.disposed || !this.store.list().length) return;
    this.timer = setTimeout(() => this.tick(), getConfig().pollInterval * 1000);
  }

  /** A poll tick. An unfocused window sends nothing and plans nothing more; the focus handler loads when it returns. */
  private tick(): void {
    if (!vscode.window.state.focused) {
      this.skippedWhileUnfocused = true;
      return;
    }
    void this.load();
  }

  private prune(accounts: readonly Account[]): void {
    for (const id of [...this.data.keys()]) if (!accounts.some((a) => a.id === id)) this.data.delete(id);
  }

  private async loadAccount(acc: Account, seq: number): Promise<void> {
    const next = await this.fetchAccount(acc, this.data.get(acc.id)?.groups ?? new Map());
    if (seq !== this.seq) return; // hidden, superseded or disposed while the answer was on its way
    this.data.set(acc.id, { ...next, loading: false, settledAt: Date.now() });
    this.emitter.fire();
  }

  /** Never rejects. The client is fetched fresh per load, because the token may have changed. */
  private async fetchAccount(acc: Account, previous: GroupPages): Promise<Pick<AccountData, 'groups' | 'error'>> {
    try {
      const client = await this.store.client(acc);
      if (!client) return { groups: previous, error: { message: NO_TOKEN, auth: true } };
      const settled = await Promise.allSettled(GROUPS.map(({ group }) => client.listMyMergeRequests(group, acc.username, PER_GROUP)));
      const groups: GroupPages = new Map();
      let error: AccountError | undefined;
      for (const [i, result] of settled.entries()) {
        const { group } = GROUPS[i];
        if (result.status === 'fulfilled') {
          groups.set(group, result.value);
          continue;
        }
        const kept = previous.get(group);
        if (kept) groups.set(group, kept);
        error ??= { message: errorMessage(result.reason), auth: result.reason instanceof GitLabError && result.reason.status === 401 };
      }
      return { groups, error };
    } catch (e) {
      return { groups: previous, error: { message: errorMessage(e), auth: false } };
    }
  }

  // ---------- tree ----------

  getChildren(node?: MrNode): MrNode[] {
    if (!node) return this.store.list().map((a): MrAccountNode => ({ kind: 'mraccount', accountId: a.id }));
    switch (node.kind) {
      case 'mraccount':
        return this.accountChildren(node);
      case 'mrgroup':
        return this.groupChildren(node);
      default:
        return [];
    }
  }

  private isFirstLoad(data: AccountData | undefined): boolean {
    return !data || (data.loading && data.settledAt === undefined);
  }

  private accountChildren(node: MrAccountNode): MrNode[] {
    const data = this.data.get(node.accountId);
    if (!data || this.isFirstLoad(data)) return [info(`mrload:${node.accountId}`, 'Loading…', 'loading~spin')];
    const out: MrNode[] = [];
    if (data.error) {
      const { message, auth } = data.error;
      out.push({
        ...info(`mrerr:${node.accountId}`, message, 'warning'),
        icon: new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground')),
        tooltip: message,
        description: auth ? 'click to update the token' : undefined,
        command: auth ? { command: 'gitlabPipelines.updateToken', title: 'Update Token', arguments: [node] } : undefined,
      });
    }
    for (const { group } of GROUPS) {
      if (data.groups.has(group)) out.push({ kind: 'mrgroup', accountId: node.accountId, group });
    }
    return out;
  }

  private groupChildren(node: MrGroupNode): MrNode[] {
    const page = this.data.get(node.accountId)?.groups.get(node.group);
    if (!page) return [];
    if (!page.items.length) return [info(`mrempty:${node.accountId}:${node.group}`, 'No merge requests', 'info')];
    const out: MrNode[] = page.items.map((mr): MergeRequestNode => ({ kind: 'mr', accountId: node.accountId, group: node.group, mr }));
    if (page.more) {
      out.push(
        info(`mrmore:${node.accountId}:${node.group}`, `Showing the ${PER_GROUP} most recent — see all in GitLab`, 'link-external', {
          tooltip: `Showing the ${PER_GROUP} most recent\nClick to open the full list in GitLab`,
          command: { command: 'gitlabPipelines.openInBrowser', title: 'Open in GitLab', arguments: [node] },
        }),
      );
    }
    return out;
  }

  getTreeItem(node: MrNode): vscode.TreeItem {
    switch (node.kind) {
      case 'mraccount':
        return this.accountItem(node);
      case 'mrgroup':
        return this.groupItem(node);
      case 'mr':
        return this.mergeRequestItem(node);
      case 'info':
        return infoItem(node);
    }
  }

  private accountItem(node: MrAccountNode): vscode.TreeItem {
    const acc = this.store.get(node.accountId);
    const item = new vscode.TreeItem(acc?.label ?? '(removed)', Expanded);
    item.id = `mra:${node.accountId}`;
    if (!acc) return item;
    const data = this.data.get(acc.id);
    item.description = `@${acc.username}`;
    item.tooltip = [acc.baseUrl, `@${acc.username}`].join('\n');
    if (data?.error?.auth) item.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'));
    else if (this.isFirstLoad(data)) item.iconPath = new vscode.ThemeIcon('loading~spin');
    else item.iconPath = new vscode.ThemeIcon('server');
    item.contextValue = 'mraccount;';
    return item;
  }

  private groupItem(node: MrGroupNode): vscode.TreeItem {
    const spec = GROUPS.find((g) => g.group === node.group);
    const label = spec?.label ?? node.group;
    const item = new vscode.TreeItem(label, spec?.state ?? Collapsed);
    item.id = `mrg:${node.accountId}:${node.group}`;
    item.iconPath = new vscode.ThemeIcon('git-pull-request');
    item.contextValue = 'mrgroup;';
    const page = this.data.get(node.accountId)?.groups.get(node.group);
    if (page) {
      const empty = !page.items.length && !page.more;
      item.description = countText(page);
      item.tooltip = [label, empty ? 'No open merge requests' : `${countText(page)} open merge request${plural(page)}`].join('\n');
      item.accessibilityInformation = { label: `${label}, ${countText(page)} merge request${plural(page)}` };
    } else {
      item.tooltip = label;
    }
    return item;
  }

  private mergeRequestItem(node: MergeRequestNode): vscode.TreeItem {
    const { mr } = node;
    const state = displayState(mr);
    const path = projectPathOf(mr, this.store.get(node.accountId)?.baseUrl);
    const title = `!${mr.iid} ${mr.title}`;
    const item = new vscode.TreeItem(title, None);
    item.id = `mr:${node.accountId}:${node.group}:${mr.project_id}:${mr.iid}`;
    item.iconPath = new vscode.ThemeIcon(STATE_ICON[state]);
    // In "Created by me" the author is always you, so only the other groups name them.
    const author = node.group !== 'created' && mr.author ? personName(mr.author) : undefined;
    item.description = [state === 'draft' && 'draft', author, path && shortPath(path), timeAgo(mr.updated_at)].filter(Boolean).join(' · ');
    item.tooltip = [
      title,
      path || undefined,
      `State: ${state}`,
      mr.author ? `By ${personWithUsername(mr.author)}` : undefined,
      `${mr.source_branch} → ${mr.target_branch}`,
      `Updated: ${fmtDate(mr.updated_at)}`,
      'Click to open the overview',
    ]
      .filter(Boolean)
      .join('\n');
    item.accessibilityInformation = {
      label: [title, state, author && `by ${author}`, path && shortPath(path), `updated ${timeAgo(mr.updated_at)}`].filter(Boolean).join(', '),
    };
    item.command = { command: 'gitlabPipelines.openMergeRequest', title: 'Open Merge Request', arguments: [node] };
    item.contextValue = 'mr;';
    return item;
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.seq++;
    this.running = undefined;
    for (const sub of this.subs) sub.dispose();
    this.emitter.dispose();
  }
}
