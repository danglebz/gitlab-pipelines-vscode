import * as vscode from 'vscode';
import { openMergeRequestUrl, type Deps } from './commands.ts';
import { findMergeRequestUrls } from './mergeRequest.ts';

interface MergeRequestTerminalLink extends vscode.TerminalLink {
  url: string;
}

/**
 * Ctrl/Cmd+click on a merge request URL in the terminal opens its overview, for instances that have an account. Other
 * URLs keep the terminal's own link. A terminal line can come from anywhere, so the URL opens like a `vscode://`
 * link: no Add Account button (R11).
 */
export function registerTerminalLinks(d: Pick<Deps, 'store' | 'overview'>): vscode.Disposable {
  const provider: vscode.TerminalLinkProvider<MergeRequestTerminalLink> = {
    provideTerminalLinks: (context) =>
      findMergeRequestUrls(context.line, d.store.list()).map(({ start, length, url }) => ({ startIndex: start, length, tooltip: 'Open Merge Request', url })),
    handleTerminalLink: (link) => openMergeRequestUrl(d, link.url, { fromLink: true }),
  };
  return vscode.window.registerTerminalLinkProvider(provider);
}
