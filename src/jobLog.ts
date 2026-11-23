import * as vscode from 'vscode';
import type { AccountStore } from './accounts.ts';
import { errorMessage, projectPathFromWebUrl, type GlJob } from './gitlab.ts';
import { formatTrace, type LogSection } from './logFormat.ts';
import { getConfig } from './config.ts';
import { isActive, statusText } from './status.ts';
import { formatDuration } from './util.ts';

export const LOG_SCHEME = 'gitlab-job';

interface LogState {
  job?: GlJob;
  sections: LogSection[];
  lastText?: string;
  timer?: ReturnType<typeof setTimeout>;
  /** Keep the view pinned to the bottom while new output arrives. */
  follow: boolean;
  /** Refresh skipped because the log isn't visible; resume when it is. */
  paused: boolean;
}

function revealEnd(editor: vscode.TextEditor): void {
  const pos = new vscode.Position(Math.max(0, editor.document.lineCount - 1), 0);
  editor.selection = new vscode.Selection(pos, pos);
  editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.Default);
}

function atBottom(editor: vscode.TextEditor): boolean {
  const last = editor.visibleRanges[editor.visibleRanges.length - 1];
  return !last || last.end.line >= editor.document.lineCount - 2;
}

/**
 * Job logs as read-only virtual documents (`gitlab-job://<account>/<project>/<job>/<name>.log`):
 * searchable like any editor, GitLab sections become folding regions + outline entries,
 * and running jobs re-fetch their trace while the log is visible.
 */
export class JobLogProvider
  implements vscode.TextDocumentContentProvider, vscode.FoldingRangeProvider, vscode.DocumentSymbolProvider, vscode.Disposable
{
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;
  private readonly states = new Map<string, LogState>();
  private readonly subs: vscode.Disposable[];

  constructor(private readonly store: AccountStore) {
    this.subs = [
      vscode.workspace.registerTextDocumentContentProvider(LOG_SCHEME, this),
      vscode.languages.registerFoldingRangeProvider({ scheme: LOG_SCHEME }, this),
      vscode.languages.registerDocumentSymbolProvider({ scheme: LOG_SCHEME }, this, { label: 'GitLab job sections' }),
      vscode.workspace.onDidCloseTextDocument((d) => {
        if (d.uri.scheme === LOG_SCHEME) this.drop(d.uri);
      }),
      vscode.workspace.onDidChangeTextDocument((e) => this.followTail(e.document)),
      vscode.window.onDidChangeVisibleTextEditors((editors) => {
        for (const ed of editors) {
          const st = this.states.get(ed.document.uri.toString());
          if (st?.paused) {
            st.paused = false;
            this.emitter.fire(ed.document.uri);
          }
        }
      }),
    ];
  }

  static uriFor(accountId: string, projectId: number, jobId: number, jobName: string): vscode.Uri {
    const safe = jobName.replace(/[\\/:*?"<>|#%\x00-\x1f]+/g, '_').trim().slice(0, 80) || 'job';
    return vscode.Uri.from({ scheme: LOG_SCHEME, authority: accountId, path: `/${projectId}/${jobId}/${safe} #${jobId}.log` });
  }

  async open(accountId: string, projectId: number, jobId: number, jobName: string): Promise<void> {
    const uri = JobLogProvider.uriFor(accountId, projectId, jobId, jobName);
    if (this.states.has(uri.toString())) this.emitter.fire(uri);
    let doc = await vscode.workspace.openTextDocument(uri);
    if (doc.languageId !== 'log') {
      try {
        doc = await vscode.languages.setTextDocumentLanguage(doc, 'log');
      } catch {
        // "log" language not available; plain text is fine
      }
    }
    revealEnd(await vscode.window.showTextDocument(doc, { preview: false }));
  }

  refresh(uri: vscode.Uri): void {
    if (uri.scheme === LOG_SCHEME) this.emitter.fire(uri);
  }

  refreshAll(): void {
    for (const key of this.states.keys()) this.emitter.fire(vscode.Uri.parse(key));
  }

  jobFor(uri: vscode.Uri): GlJob | undefined {
    return this.states.get(uri.toString())?.job;
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const key = uri.toString();
    let st = this.states.get(key);
    if (!st) {
      st = { sections: [], follow: true, paused: false };
      this.states.set(key, st);
    }
    clearTimeout(st.timer);

    const [, projectPart, jobPart] = uri.path.split('/');
    const projectId = Number(projectPart);
    const jobId = Number(jobPart);
    const acc = this.store.get(uri.authority);
    if (!acc) return '# This account has been removed\n';
    const client = await this.store.client(acc);
    if (!client) return '# No token stored for this account\n';
    const cfg = getConfig();

    try {
      const [job, raw] = await Promise.all([client.getJob(projectId, jobId), client.getTrace(projectId, jobId)]);
      st.job = job;
      const active = isActive(job.status);
      const { lines, sections } = formatTrace(raw, { timestamps: cfg.logTimestamps });
      const path = projectPathFromWebUrl(job.web_url, acc.baseUrl) ?? `project ${projectId}`;
      const duration = job.duration ? ` · ${formatDuration(job.duration)}` : '';
      const live = active ? ` · auto-refreshing every ${cfg.logRefresh}s` : '';
      const header = [`# ${path} › ${job.name} #${job.id} — ${statusText(job.status)}${duration}${live}`, `# ${job.web_url}`, ''];
      st.sections = sections.map((s) => ({ ...s, startLine: s.startLine + header.length, endLine: s.endLine + header.length }));
      const body = lines.length ? lines.join('\n') : active ? '(no log yet — waiting for a runner…)' : '(this job has no log)';
      st.lastText = `${header.join('\n')}\n${body}\n`;
      if (active) this.schedule(uri, st, cfg.logRefresh);
      return st.lastText;
    } catch (e) {
      if (st.lastText && st.job && isActive(st.job.status)) {
        // transient error while streaming: keep what we have and try again a bit later
        this.schedule(uri, st, cfg.logRefresh * 3);
        return st.lastText;
      }
      return `# Could not load the log: ${errorMessage(e)}\n`;
    }
  }

  provideFoldingRanges(doc: vscode.TextDocument): vscode.FoldingRange[] {
    const st = this.states.get(doc.uri.toString());
    if (!st) return [];
    return st.sections
      .filter((s) => s.endLine > s.startLine && s.endLine < doc.lineCount)
      .map((s) => new vscode.FoldingRange(s.startLine, s.endLine, vscode.FoldingRangeKind.Region));
  }

  provideDocumentSymbols(doc: vscode.TextDocument): vscode.DocumentSymbol[] {
    const st = this.states.get(doc.uri.toString());
    if (!st) return [];
    const roots: vscode.DocumentSymbol[] = [];
    const stack: { depth: number; symbol: vscode.DocumentSymbol }[] = [];
    for (const s of st.sections) {
      if (s.startLine >= doc.lineCount) continue;
      const end = Math.min(s.endLine, doc.lineCount - 1);
      const symbol = new vscode.DocumentSymbol(
        s.title || s.name || 'section',
        s.durationSec !== undefined ? formatDuration(s.durationSec) : '',
        vscode.SymbolKind.Function,
        new vscode.Range(s.startLine, 0, end, doc.lineAt(end).text.length),
        doc.lineAt(s.startLine).range,
      );
      while (stack.length && stack[stack.length - 1].depth >= s.depth) stack.pop();
      (stack.length ? stack[stack.length - 1].symbol.children : roots).push(symbol);
      stack.push({ depth: s.depth, symbol });
    }
    return roots;
  }

  private schedule(uri: vscode.Uri, st: LogState, seconds: number): void {
    clearTimeout(st.timer);
    st.timer = setTimeout(() => {
      const key = uri.toString();
      const visible = vscode.window.visibleTextEditors.filter((e) => e.document.uri.toString() === key);
      if (!visible.length) {
        st.paused = true;
        return;
      }
      st.follow = visible.some(atBottom);
      this.emitter.fire(uri);
    }, seconds * 1000);
  }

  private followTail(doc: vscode.TextDocument): void {
    if (doc.uri.scheme !== LOG_SCHEME || !this.states.get(doc.uri.toString())?.follow) return;
    for (const ed of vscode.window.visibleTextEditors) if (ed.document === doc) revealEnd(ed);
  }

  private drop(uri: vscode.Uri): void {
    const key = uri.toString();
    clearTimeout(this.states.get(key)?.timer);
    this.states.delete(key);
  }

  dispose(): void {
    for (const st of this.states.values()) clearTimeout(st.timer);
    this.states.clear();
    this.emitter.dispose();
    for (const s of this.subs) s.dispose();
  }
}
