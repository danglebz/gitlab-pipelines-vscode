// Pure helpers (no `vscode` import) so they can be unit-tested with plain Node.

import type { GlMergeRequest, GlPipeline, GlUser } from './gitlab.ts';
import { sourceLabel } from './pipelineStatus.ts';

export function formatDuration(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec)) return '';
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return r ? `${m}m ${r}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return mm ? `${h}h ${mm}m` : `${h}h`;
}

export function timeAgo(iso: string, now = Date.now()): string {
  const diff = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (diff < 45) return 'just now';
  if (diff < 3600) return `${Math.max(1, Math.floor(diff / 60))}m ago`;
  if (diff < 86_400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86_400 * 30) return `${Math.floor(diff / 86_400)}d ago`;
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit' });
}

/** Whole days until an ISO date/datetime (negative when already past). */
export function daysUntil(iso: string | null | undefined, now = Date.now()): number | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso.length === 10 ? `${iso}T23:59:59Z` : iso);
  return Number.isNaN(ms) ? undefined : Math.floor((ms - now) / 86_400_000);
}

/** The refs GitLab gives merge-request pipelines; group 1 is the iid. */
const MERGE_REQUEST_REF = /^refs\/merge-requests\/(\d+)\/(?:head|merge|train)$/;

/** "refs/merge-requests/510/head" -> "!510" (merge-request pipelines); other refs unchanged. */
export function prettyRef(ref: string): string {
  const m = MERGE_REQUEST_REF.exec(ref);
  return m ? `!${m[1]}` : ref;
}

/**
 * "refs/merge-requests/510/head" (also /merge, /train) -> 510; anything else -> undefined.
 * The refs are the ones `prettyRef` shows as `!510`. An iid that is not a positive safe integer (0, or too long
 * for a number) is also undefined, because the merge request requests refuse it.
 */
export function mergeRequestIidFromRef(ref: string): number | undefined {
  const digits = MERGE_REQUEST_REF.exec(ref)?.[1];
  if (digits === undefined) return undefined;
  const iid = Number(digits);
  return Number.isSafeInteger(iid) && iid > 0 ? iid : undefined;
}

/** What the Pipelines view keeps of a merge request to name its pipelines. GitLab can send no author (F24). */
export interface MergeRequestSummary {
  iid: number;
  title: string;
  author?: Pick<GlUser, 'name' | 'username'> | null;
}

export const toMergeRequestSummary = (mr: GlMergeRequest): MergeRequestSummary => ({
  iid: mr.iid,
  title: mr.title,
  author: mr.author ? { name: mr.author.name, username: mr.author.username } : null,
});

/** A person as a row shows them: the display name, or `@username` when GitLab has no name. */
export function personName(user: Pick<GlUser, 'name' | 'username'>): string {
  return user.name?.trim() || `@${user.username}`;
}

/** A person as a tooltip shows them: "Jane Doe (@jane)", or "@jane" when GitLab has no name. */
export function personWithUsername(user: Pick<GlUser, 'name' | 'username'>): string {
  const name = user.name?.trim();
  return name ? `${name} (@${user.username})` : `@${user.username}`;
}

/** A title on one line: a tree row can't show a line break. */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * The label and description of a pipeline row in the Pipelines view.
 * - A merge request pipeline whose merge request is known reads like a row of the Merge Requests view:
 *   "!583 <title>", then "<author> · #1979 · 4m ago". The source word "MR" goes, because "!583" already says it.
 *   A pipeline name, when the pipeline has one, comes first in the description.
 * - Any other pipeline: "<ref>" or "<ref> · <name>", then "#1979 · <source> · 4m ago".
 */
export function pipelineRowText(
  p: Pick<GlPipeline, 'ref' | 'name' | 'iid' | 'source' | 'created_at'>,
  mr?: MergeRequestSummary,
  now = Date.now(),
): { label: string; description: string } {
  const ref = prettyRef(p.ref);
  const age = timeAgo(p.created_at, now);
  const title = mr && mergeRequestIidFromRef(p.ref) === mr.iid ? oneLine(mr.title) : '';
  if (mr && title) {
    const source = p.source === 'merge_request_event' ? undefined : sourceLabel(p.source);
    return {
      label: `${ref} ${title}`,
      description: [p.name, mr.author && personName(mr.author), `#${p.iid}`, source, age].filter(Boolean).join(' · '),
    };
  }
  return {
    label: p.name ? `${ref} · ${p.name}` : ref,
    description: [`#${p.iid}`, sourceLabel(p.source), age].filter(Boolean).join(' · '),
  };
}

/**
 * Breaks the Markdown link syntax in text that goes into a notification (`showErrorMessage` and friends), where
 * `[label](command:…)` is a clickable link that runs a command. Server and user text (an error body, a title, a
 * branch name) can contain one. Only spaces are inserted, so the text stays readable:
 * - `[label](target)` and `![alt](target)` become `[label] (target)`, because the `(` must follow the `]` at once;
 * - a link reference definition at the start of a line, `[label]: target`, becomes `[label] : target`;
 * - an autolink `<scheme:…>` becomes `< scheme:…>`.
 * Plain URLs and other brackets or parentheses are left alone. Apply it to the complete message, after any text
 * has been put together, so a `]` at the end of one part cannot meet a `(` at the start of the next.
 */
export function neutralizeLinks(text: string): string {
  return text
    .replace(/\]\(/g, '] (')
    // The label is capped at 999 characters (the CommonMark limit), which also keeps the scan linear.
    .replace(/^([ \t]{0,3}\[(?:[^\]\\]|\\[\s\S]){0,999}\]):/gm, '$1 :')
    .replace(/<(?=[a-z][a-z0-9+.-]{1,31}:)/gi, '< ');
}

const escapeRe =(s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * "group/proj"   -> exactly that project, or everything under namespace "group/proj/"
 * "group/*-old"  -> glob (* = anything, including "/")
 */
export function isExcluded(path: string, patterns: readonly string[]): boolean {
  const target = path.toLowerCase();
  return patterns.some((raw) => {
    const p = raw.trim().replace(/^\/+|\/+$/g, '').toLowerCase();
    if (!p) return false;
    if (p.includes('*')) return new RegExp(`^${p.split('*').map(escapeRe).join('.*')}$`).test(target);
    return target === p || target.startsWith(`${p}/`);
  });
}
