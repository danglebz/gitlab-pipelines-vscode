// Pure helpers (no `vscode` import) so they can be unit-tested with plain Node.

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

/** "refs/merge-requests/510/head" -> "!510" (merge-request pipelines); other refs unchanged. */
export function prettyRef(ref: string): string {
  const m = /^refs\/merge-requests\/(\d+)\/(?:head|merge|train)$/.exec(ref);
  return m ? `!${m[1]}` : ref;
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
