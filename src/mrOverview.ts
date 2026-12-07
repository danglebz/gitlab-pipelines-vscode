import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { AccountStore } from './accounts.ts';
import { getConfig } from './config.ts';
import { GitLabError, errorMessage, type GitLabClient } from './gitlab.ts';
import type { JobLogProvider } from './jobLog.ts';
import { displayState, loadMergeRequestDetail, mergeSettings, mergeStatusKey, overviewKey, quickActionsOf, type MergeRequestDetail, type MergeRequestRef } from './mergeRequest.ts';
import {
  acceptMessage,
  availableActions,
  canComment,
  loadErrorFrom,
  renderSections,
  renderShell,
  type LoadError,
  type MergeRequestAction,
  type OverviewState,
  type Sections,
} from './mrPage.ts';
import { neutralizeLinks } from './util.ts';

const VIEW_TYPE = 'gitlabPipelines.mergeRequest';
const NO_TOKEN = 'No token stored for this account';
const ACCOUNT_REMOVED = 'This account has been removed';
/** Shown in the error panel when GitLab answered with data the page cannot draw (a field the page needs is not there). */
const UNDRAWABLE = 'GitLab sent data for this merge request that the page cannot show';

/** Merge status keys that say GitLab is still working out mergeability (spec AC-10): the answer to ask again for is a few seconds away. */
const COMPUTING = new Set(['unchecked', 'checking', 'preparing']);
/** The waits before the first and the second quick re-check, in ms, each counted from the end of the load before it. Then the normal interval. */
const QUICK_WAITS: readonly number[] = [3_000, 10_000];

const SECTION_KEYS = ['title', 'banner', 'header', 'main', 'aside'] as const satisfies ReadonlyArray<keyof Sections>;

/** How each action reads in a message: "Could not merge !29", "$(check) Merged !29". */
const ACTION_WORDS: Record<MergeRequestAction, { verb: string; done: string }> = {
  approve: { verb: 'approve', done: 'Approved' },
  unapprove: { verb: 'revoke the approval of', done: 'Revoked the approval of' },
  merge: { verb: 'merge', done: 'Merged' },
};

/** The reason an action failed. A 409 means the head SHA the user saw is no longer the branch's head: nothing was done. */
function actionError(e: unknown): string {
  const message = errorMessage(e);
  if (e instanceof GitLabError && e.status === 409) return `${message} — the source branch has new commits since this tab loaded. Check them, then try again`;
  return message;
}

/** Sends one action. `projectId` and `sha` come from the data the user saw, never from the page. */
function send(client: GitLabClient, action: MergeRequestAction, projectId: number, iid: number, sha: string): Promise<void> {
  switch (action) {
    case 'approve':
      return client.approveMergeRequest(projectId, iid, sha);
    case 'unapprove':
      return client.unapproveMergeRequest(projectId, iid);
    case 'merge':
      return client.mergeMergeRequest(projectId, iid, sha);
  }
}

/** Read through a function, so a check after an `await` sees the state as it is then. */
const isCommenting = (tab: { state: OverviewState }): boolean => tab.state.commenting === true;

/** The time shown in "Last updated HH:MM:SS", as the page's own toolbar writes it. */
const clock = (ms: number): string => new Date(ms).toLocaleTimeString('en-GB');

/** The tab title for a state, `!<iid>` when the page cannot be built from it (see `UNDRAWABLE`). */
function titleOf(state: OverviewState): string {
  try {
    return renderSections(state).title;
  } catch {
    return `!${state.iid}`;
  }
}

/** One open tab. `ref.project` is always the merge request's own project id, so the tab key never depends on how it was opened. */
interface Tab {
  readonly accountId: string;
  readonly ref: MergeRequestRef;
  readonly panel: vscode.WebviewPanel;
  state: OverviewState;
  /** A load is running and it is still the current one. */
  inFlight: boolean;
  /**
   * Bumped by every load, and by whatever replaces one (new data from a path open, the account's removal, the tab's closing).
   * A load applies its answer only while its own number is still current; any other answer is dropped.
   */
  seq: number;
  /** Ms epoch when the last load ended (or the first data arrived): the next automatic refresh is one interval (or a quick wait) after it. */
  loadedAt: number;
  /**
   * Quick re-checks started since the merge status was last seen settled (at most `QUICK_WAITS.length`, spec AC-10).
   * Only a load that really starts counts, so a timer that is cleared or moved never uses one up; a settled status resets it.
   */
  quickChecks: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** What the page was last sent, in full. `ready` clears it, because a page that asks has lost whatever it showed. */
  posted: Sections | undefined;
  /** The user asked for the refresh that is in flight (or just ended): it ends with an announcement for screen readers. */
  manual: boolean;
  /** The Update Token flow is open for this tab: a second click does not open a second one. */
  updatingToken: boolean;
  /** The account is gone: the tab shows it, stops refreshing and ignores the page. */
  removed: boolean;
  /** Set when the tab closes: a load that finishes later posts nothing. */
  disposed: boolean;
}

/** An automatic refresh only makes sense while the merge request can still change: open or draft. */
function isLive(detail: MergeRequestDetail | undefined): boolean {
  if (!detail) return true; // nothing loaded yet: the state is not known, so the next tick tries again
  const state = displayState(detail.mr);
  return state === 'open' || state === 'draft';
}

/** The merge status is one GitLab is still computing (`unchecked`, `checking`, `preparing`). A merged or closed merge request is `not_open`, never one of them. */
function isComputing(detail: MergeRequestDetail | undefined): boolean {
  return detail !== undefined && COMPUTING.has(mergeStatusKey(detail.mr));
}

/**
 * The merge request overview tabs: one webview panel per merge request, whichever way it was opened.
 * The page itself is built in mrPage.ts (plain Node); this class owns the panels, the loads, the refresh timers and what is posted to the page.
 */
export class MergeRequestOverview implements vscode.Disposable {
  private readonly tabs = new Map<string, Tab>();
  private readonly subs: vscode.Disposable[];
  private readonly acted = new vscode.EventEmitter<MergeRequestAction>();
  /** An approve, revoke or merge from a tab succeeded: the Merge Requests view reloads, so a merged merge request leaves it at once. */
  readonly onDidAct = this.acted.event;

  constructor(
    private readonly store: AccountStore,
    private readonly logs: JobLogProvider,
  ) {
    this.subs = [
      // A removed account stops its tabs. Any other change may turn write access on or off (a new token, read-only mode),
      // which shows or hides the action buttons; `post` sends only what changed.
      store.onDidChange(() => {
        for (const tab of [...this.tabs.values()]) {
          if (!this.store.get(tab.accountId)) this.markRemoved(tab);
          else this.post(tab);
        }
      }),
      // A new poll interval applies to the timers already waiting.
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (!e.affectsConfiguration('gitlabPipelines.pollIntervalSeconds')) return;
        for (const tab of this.tabs.values()) this.schedule(tab);
      }),
    ];
  }

  /**
   * Reveals the tab for this merge request, or opens it and loads it.
   * A path ref resolves to the project id first (window progress), by loading the merge request. That load is not thrown away:
   * a new tab starts with it, and an open tab takes it as a refresh.
   * `opts.webUrl` is the merge request's page when the caller knows it before any load: the first-load error panel can then offer Open in GitLab.
   */
  async open(accountId: string, ref: MergeRequestRef, opts: { webUrl?: string } = {}): Promise<void> {
    const account = this.store.get(accountId);
    if (!account) {
      void vscode.window.showErrorMessage(`Could not open !${ref.iid}: ${ACCOUNT_REMOVED}`);
      return;
    }
    if (typeof ref.project === 'number') {
      this.show(accountId, ref.project, ref.iid, undefined, opts.webUrl);
      return;
    }

    let detail: MergeRequestDetail;
    try {
      // A notification, not the status bar: this load can take a few seconds, and nothing else shows that the open has started.
      detail = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Opening !${ref.iid}…` }, async () => {
        const client = await this.store.client(account);
        if (!client) throw new Error(NO_TOKEN);
        return loadMergeRequestDetail(client, ref);
      });
    } catch (e) {
      void vscode.window.showErrorMessage(neutralizeLinks(`Could not open !${ref.iid}: ${errorMessage(e)}`));
      return;
    }
    // Look the tab up only now: another open of the same merge request may have finished while this one waited.
    this.show(accountId, detail.mr.project_id, ref.iid, detail, opts.webUrl);
  }

  private show(accountId: string, projectId: number, iid: number, loaded: MergeRequestDetail | undefined, webUrl: string | undefined): void {
    const key = overviewKey(accountId, projectId, iid);
    const existing = this.tabs.get(key);
    if (existing) {
      existing.panel.reveal();
      if (loaded) this.applyLoaded(existing, loaded);
      return;
    }
    const account = this.store.get(accountId);
    if (!account) {
      // Removed while the merge request was loading: say so, rather than doing nothing.
      void vscode.window.showErrorMessage(`Could not open !${iid}: ${ACCOUNT_REMOVED}`);
      return;
    }

    const state: OverviewState = {
      accountLabel: account.label,
      baseUrl: account.baseUrl,
      iid,
      webUrl,
      detail: loaded,
      refreshing: !loaded,
      lastUpdated: loaded?.fetchedAt,
      now: Date.now(),
    };
    const panel = vscode.window.createWebviewPanel(VIEW_TYPE, titleOf(state), vscode.ViewColumn.Active, {
      enableScripts: true,
      enableForms: false,
      enableCommandUris: false,
      localResourceRoots: [],
      retainContextWhenHidden: false,
    });
    const tab: Tab = {
      accountId,
      ref: { project: projectId, iid },
      panel,
      state,
      inFlight: false,
      seq: 0,
      loadedAt: Date.now(),
      quickChecks: 0,
      timer: undefined,
      posted: undefined,
      manual: false,
      updatingToken: false,
      removed: false,
      disposed: false,
    };
    this.tabs.set(key, tab);

    // The shell is set once. Everything after it is an `update` message, so the page keeps its focus, scroll and open stages.
    panel.webview.html = renderShell(randomBytes(16).toString('base64'));
    panel.onDidDispose(() => {
      tab.disposed = true;
      tab.seq++;
      clearTimeout(tab.timer);
      if (this.tabs.get(key) === tab) this.tabs.delete(key);
    });
    // A hidden tab stops refreshing; shown again, it waits out the rest of the interval (or refreshes at once when that has passed).
    panel.onDidChangeViewState(() => this.schedule(tab));
    panel.webview.onDidReceiveMessage((msg: unknown) => this.onMessage(tab, msg));

    if (loaded) this.schedule(tab);
    else void this.load(tab);
  }

  /**
   * Messages from the page (spec §7.6). `acceptMessage` decides what is acted on: the shape, a `jobId` that belongs to a job
   * on the page, `updateToken` only for an auth error, and nothing but `ready` once the account is gone. Everything it
   * rejects is dropped without a word, and what it accepts carries only the validated fields.
   */
  private onMessage(tab: Tab, msg: unknown): void {
    if (tab.disposed) return;
    const accepted = acceptMessage(msg, {
      jobIds: new Set(tab.state.detail?.jobs.map((j) => j.id)),
      errorKind: tab.state.error?.kind,
      removed: tab.removed,
      // One action at a time: while one runs, the page shows every action button disabled, and none is accepted.
      actions: tab.state.acting === undefined ? availableActions(this.viewState(tab)) : new Set(),
      // One comment at a time, like the actions.
      canComment: tab.state.commenting !== true && canComment(this.viewState(tab)),
    });
    switch (accepted?.type) {
      case 'ready':
        // Also a hidden tab coming back (the page is rebuilt empty), so even a tab whose account is gone answers it.
        tab.posted = undefined;
        this.post(tab);
        break;
      case 'refresh':
        tab.manual = true;
        void this.load(tab);
        break;
      case 'openJobLog':
        void this.openJobLog(tab, accepted.jobId);
        break;
      case 'updateToken':
        void this.updateToken(tab);
        break;
      case 'approve':
      case 'unapprove':
      case 'merge':
        void this.act(tab, accepted.type);
        break;
      case 'comment':
        void this.comment(tab, accepted.body);
        break;
    }
  }

  /**
   * Posts what the user typed as a comment on the merge request the tab loaded. A comment needs no dialog, since typing
   * it and clicking Comment is the choice. A comment with quick actions (`/merge`, `/approve` …) is different: GitLab
   * runs them, so the extension always asks first, as Merge does. Success empties the box (`commentsPosted`) and
   * reloads, so the comment shows. Failure keeps the text in the box. Never rejects.
   */
  private async comment(tab: Tab, body: string): Promise<void> {
    const detail = tab.state.detail;
    const account = this.store.get(tab.accountId);
    if (!detail || !account || tab.state.commenting === true) return;
    const { mr } = detail;
    const commands = quickActionsOf(body);
    if (commands.length > 0) {
      const where = `${detail.projectPath || mr.web_url} · ${account.label}`;
      const pick = await vscode.window.showWarningMessage(
        neutralizeLinks(`Post this comment on !${mr.iid}?`),
        { modal: true, detail: `GitLab will run its quick actions: ${commands.join(', ')}.\n${where}` },
        'Post Comment',
      );
      // The dialog waited: the tab may have closed, or another comment started.
      if (pick !== 'Post Comment' || tab.disposed || tab.removed || isCommenting(tab)) return;
    }

    tab.state = { ...tab.state, commenting: true };
    this.post(tab);
    let posted = false;
    try {
      // Read again: the token may have changed, or the account been locked, while the dialog was open.
      const current = this.store.get(tab.accountId);
      if (!current || !this.store.canWrite(current)) throw new Error(`Account ${account.label} is read-only`);
      const client = await this.store.client(current);
      if (!client) throw new Error(NO_TOKEN);
      await client.createMergeRequestNote(mr.project_id, mr.iid, body);
      posted = true;
      vscode.window.setStatusBarMessage(`$(check) Commented on !${mr.iid}`, 4000);
    } catch (e) {
      void vscode.window.showErrorMessage(neutralizeLinks(`Could not comment on !${mr.iid}: ${errorMessage(e)}`));
    }
    if (tab.disposed) return;
    tab.state = { ...tab.state, commenting: false, commentsPosted: (tab.state.commentsPosted ?? 0) + (posted ? 1 : 0) };
    if (tab.removed) return;
    this.post(tab);
    if (posted) void this.load(tab, { supersede: true });
  }

  /** The tab's state as the page is built from it: write access is read from the account each time, so a change shows at the next post. */
  private viewState(tab: Tab): OverviewState {
    const account = this.store.get(tab.accountId);
    return { ...tab.state, now: Date.now(), canWrite: account !== undefined && this.store.canWrite(account) };
  }

  /**
   * Approve, Revoke Approval or Merge, after `acceptMessage` saw its button on the page. Merge always asks first; approve and
   * revoke ask while `confirmActions` is on. The head SHA is the one on the page when the button was clicked, so a branch that
   * moved on while the dialog was open makes GitLab refuse (409) instead of acting on commits nobody looked at. Then a load
   * shows the result. Never rejects.
   */
  private async act(tab: Tab, action: MergeRequestAction): Promise<void> {
    const detail = tab.state.detail;
    const account = this.store.get(tab.accountId);
    if (!detail || !account || tab.state.acting !== undefined) return;
    const { mr } = detail;
    const sha = mr.sha ?? '';
    const where = `${detail.projectPath || mr.web_url} · ${account.label}`;
    if (!(await this.confirm(action, detail, where))) return;
    if (tab.disposed || tab.removed || tab.state.acting !== undefined) return;

    tab.state = { ...tab.state, acting: action };
    this.post(tab);
    const words = ACTION_WORDS[action];
    try {
      // Read again: the token may have changed, or the account been locked, while the dialog was open.
      const current = this.store.get(tab.accountId);
      if (!current || !this.store.canWrite(current)) throw new Error(`Account ${account.label} is read-only`);
      const client = await this.store.client(current);
      if (!client) throw new Error(NO_TOKEN);
      await send(client, action, mr.project_id, mr.iid, sha);
      vscode.window.setStatusBarMessage(`$(check) ${words.done} !${mr.iid}`, 4000);
      this.acted.fire(action);
    } catch (e) {
      void vscode.window.showErrorMessage(neutralizeLinks(`Could not ${words.verb} !${mr.iid}: ${actionError(e)}`));
    }
    if (tab.disposed) return;
    tab.state = { ...tab.state, acting: undefined };
    if (tab.removed) return;
    this.post(tab);
    void this.load(tab, { supersede: true });
  }

  /** The modal before an action. Merge always asks; approve and revoke only while `confirmActions` is on. */
  private async confirm(action: MergeRequestAction, detail: MergeRequestDetail, where: string): Promise<boolean> {
    const { mr } = detail;
    if (action === 'merge') {
      const settings = mergeSettings(mr);
      const lines = [
        `${mr.source_branch} → ${mr.target_branch}`,
        settings.deleteSourceBranch ? 'The source branch will be deleted.' : 'The source branch will be kept.',
        settings.squash ? 'The commits will be squashed.' : 'The commits will not be squashed.',
        where,
      ];
      const pick = await vscode.window.showWarningMessage(neutralizeLinks(`Merge !${mr.iid} into ${mr.target_branch}?`), { modal: true, detail: lines.join('\n') }, 'Merge');
      return pick === 'Merge';
    }
    if (!getConfig().confirmActions) return true;
    const [question, button] = action === 'approve' ? [`Approve !${mr.iid}?`, 'Approve'] : [`Revoke your approval of !${mr.iid}?`, 'Revoke Approval'];
    const pick = await vscode.window.showWarningMessage(neutralizeLinks(question), { modal: true, detail: `${mr.title}\n${where}` }, button);
    return pick === button;
  }

  /** `jobId` passed `acceptMessage`, so it is a job of the data on the page. The extension reads the project from that job, never from the message. */
  private async openJobLog(tab: Tab, jobId: number): Promise<void> {
    const job = tab.state.detail?.jobs.find((j) => j.id === jobId);
    if (!job) return;
    try {
      // The job's own project: a fork's merge request runs its pipeline in the fork.
      await this.logs.open(tab.accountId, job.pipeline.project_id, job.id, job.name);
    } catch (e) {
      void vscode.window.showErrorMessage(neutralizeLinks(`Could not open the log: ${errorMessage(e)}`));
    }
  }

  /** The same Update Token flow as the tree's, then a load that replaces any running one. `acceptMessage` has checked that the error on the page is a 401. */
  private async updateToken(tab: Tab): Promise<void> {
    if (tab.updatingToken) return;
    tab.updatingToken = true;
    try {
      await vscode.commands.executeCommand('gitlabPipelines.updateToken', { kind: 'account', accountId: tab.accountId });
    } catch (e) {
      void vscode.window.showErrorMessage(neutralizeLinks(`Could not update the token: ${errorMessage(e)}`));
    } finally {
      tab.updatingToken = false;
    }
    if (tab.disposed || tab.removed) return;
    void this.load(tab, { supersede: true });
  }

  /**
   * Never rejects. One request set at a time: a load while one runs is not started (a Refresh click still shows as "Refreshing…").
   * `silent` is a timer's refresh: it does not flip the page to "Refreshing…", so a refresh that finds nothing new posts nothing.
   * `quick` marks a silent refresh that `schedule` planned for a merge status still being computed; it counts against `quickChecks` once it starts.
   * `supersede` starts anyway and makes the running load's answer stale (a new token).
   */
  private async load(tab: Tab, opts: { silent?: boolean; quick?: boolean; supersede?: boolean } = {}): Promise<void> {
    if (tab.disposed || tab.removed) return;
    if (tab.inFlight && !opts.supersede) {
      this.showRefreshing(tab, opts.silent);
      return;
    }
    const account = this.store.get(tab.accountId);
    if (!account) {
      this.markRemoved(tab);
      return;
    }
    clearTimeout(tab.timer);
    tab.timer = undefined;
    const seq = ++tab.seq;
    tab.inFlight = true;
    if (opts.quick) tab.quickChecks++;
    this.showRefreshing(tab, opts.silent);

    let detail: MergeRequestDetail | undefined;
    let error: LoadError | undefined;
    try {
      // Fresh per load: the token may have changed since the last one.
      const client = await this.store.client(account);
      if (client) detail = await loadMergeRequestDetail(client, tab.ref);
      else error = { kind: 'auth', message: NO_TOKEN };
    } catch (e) {
      error = loadErrorFrom(e);
    }
    if (tab.disposed || seq !== tab.seq) return; // closed, or newer data or a newer load took over while this one waited
    this.settle(tab, detail, error);
  }

  private showRefreshing(tab: Tab, silent: boolean | undefined): void {
    if (silent || tab.state.refreshing) return;
    tab.state = { ...tab.state, refreshing: true };
    this.post(tab);
  }

  /** The detail a path open loaded while this tab was already open: it is the newest data there is, so it takes over from any load on its way. */
  private applyLoaded(tab: Tab, detail: MergeRequestDetail): void {
    if (tab.disposed || tab.removed) return;
    tab.seq++;
    this.settle(tab, detail, undefined);
  }

  /** The end of a load: keep what was shown when it failed, post, and plan the next automatic refresh. */
  private settle(tab: Tab, detail: MergeRequestDetail | undefined, error: LoadError | undefined): void {
    tab.inFlight = false;
    tab.loadedAt = Date.now();
    if (detail && !isComputing(detail)) tab.quickChecks = 0; // a settled status (or a merge request that is no longer open): the next unsettled one starts over
    tab.state = {
      ...tab.state,
      refreshing: false,
      detail: detail ?? tab.state.detail, // a failed refresh keeps what was shown
      error,
      lastUpdated: detail ? detail.fetchedAt : tab.state.lastUpdated,
    };
    const announce = tab.manual && detail ? `Last updated ${clock(detail.fetchedAt)}` : undefined;
    tab.manual = false;
    this.post(tab, announce);
    this.schedule(tab);
  }

  /** The account is gone for good (a new account gets a new id): show it, and stop everything for this tab. */
  private markRemoved(tab: Tab): void {
    if (tab.removed || tab.disposed) return;
    tab.removed = true;
    tab.seq++;
    tab.inFlight = false;
    clearTimeout(tab.timer);
    tab.timer = undefined;
    tab.state = { ...tab.state, refreshing: false, error: { kind: 'removed', message: ACCOUNT_REMOVED } };
    this.post(tab);
  }

  /**
   * The next automatic refresh, only while the tab is visible and the merge request is open or draft: one interval after the
   * last load, or sooner (3 s, then 10 s) while the last load succeeded with a merge status GitLab is still computing, for
   * at most two quick re-checks until the status settles (AC-10, F37). Always counted from the end of the last load, so
   * calling this again (a tab shown or hidden, a new interval) moves nothing. Called after every load, when the tab is
   * shown or hidden, and when the interval setting changes. With a load running there is nothing to plan: its end calls this again.
   */
  private schedule(tab: Tab): void {
    clearTimeout(tab.timer);
    tab.timer = undefined;
    if (tab.disposed || tab.removed || tab.inFlight || !tab.panel.visible || !isLive(tab.state.detail)) return;
    // A failed refresh keeps the old data on the page but is not an answer about the status: the normal interval applies.
    const quick = tab.state.error === undefined && tab.quickChecks < QUICK_WAITS.length && isComputing(tab.state.detail);
    const after = quick ? QUICK_WAITS[tab.quickChecks] : getConfig().pollInterval * 1000;
    const wait = Math.max(0, tab.loadedAt + after - Date.now());
    tab.timer = setTimeout(() => {
      tab.timer = undefined;
      void this.load(tab, { silent: true, quick });
    }, wait);
  }

  /**
   * The page's sections for the tab's state. GitLab data the page cannot draw (a 2xx with a field it needs left out or null)
   * must not stop the tab: the data is dropped and the error panel (kind `other`, with Refresh and Open in GitLab) takes its
   * place, so the next refresh tries again. Undefined only when even the panel cannot be built.
   */
  private render(tab: Tab): Sections | undefined {
    try {
      return renderSections(this.viewState(tab));
    } catch {
      tab.state = { ...tab.state, detail: undefined, refreshing: false, error: { kind: 'other', message: UNDRAWABLE } };
    }
    try {
      return renderSections(this.viewState(tab));
    } catch {
      return undefined;
    }
  }

  /**
   * Sends the page the sections that differ from what it was last sent, and nothing when none does. The sanitized description
   * can be large and rarely changes, while the toolbar's "Last updated" moves with every load, so a section the page already
   * has stays out of the message (the page swaps the sections it is given and leaves the others). After `ready` nothing is
   * known to be on the page, so every section goes out. The title is set either way. `announce` is the screen reader line
   * after a manual refresh, and always goes out.
   */
  private post(tab: Tab, announce?: string): void {
    if (tab.disposed) return;
    const hadData = tab.state.detail !== undefined;
    const sections = this.render(tab);
    if (!sections) return;
    // The data turned out to be undrawable: this was not a successful refresh, so there is nothing to announce.
    if (hadData && tab.state.detail === undefined) announce = undefined;
    tab.panel.title = sections.title;
    const last = tab.posted;
    const changed: Partial<Sections> = {};
    let any = false;
    for (const key of SECTION_KEYS) {
      if (last && last[key] === sections[key]) continue;
      changed[key] = sections[key];
      any = true;
    }
    if (!any && announce === undefined) return;
    tab.posted = sections;
    void tab.panel.webview.postMessage(announce === undefined ? { type: 'update', sections: changed } : { type: 'update', sections: changed, announce });
  }

  dispose(): void {
    for (const sub of this.subs) sub.dispose();
    for (const tab of [...this.tabs.values()]) tab.panel.dispose();
    this.tabs.clear();
    this.acted.dispose();
  }
}
