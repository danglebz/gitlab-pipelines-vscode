// The merge request overview page, built as strings in plain Node (no `vscode` import, directly or through another src module),
// so `node:test` can read every string the page shows. mrOverview.ts owns the webview panel and posts what is built here.
//
// Rules for every function in this file (spec §6, §8):
// - GitLab-supplied and server-supplied text reaches the page only through `escapeHtml`, and every attribute value is double-quoted.
// - Every `href` comes from `safeHref`; a link built from GitLab data (web_url and so on) comes from `accountHref`, which also
//   keeps it on the account's own origin. Only a link inside the sanitized description keeps `safeHref` alone.

import sanitizeHtml from 'sanitize-html';
import { GitLabError, NOTE_BODY_LIMIT, errorMessage, type GlCommit, type GlJob, type GlMergeRequestDetail, type GlNote, type GlPipelineDetail, type GlUser } from './gitlab.ts';
import { NOTES_SHOWN, displayState, isCommitSha, mergeSettings, mergeStatusKey, type MergeRequestDetail } from './mergeRequest.ts';
import { aggregateStatus, isActive, statusText } from './pipelineStatus.ts';
import { formatDuration, timeAgo } from './util.ts';

// ---------------------------------------------------------------------------------------------
// Types (spec §7.5)
// ---------------------------------------------------------------------------------------------

export type LoadErrorKind = 'auth' | 'notFound' | 'network' | 'notJson' | 'other' | 'removed';

export interface LoadError {
  kind: LoadErrorKind;
  message: string;
}

/**
 * What went wrong, by cause: 401 `auth`; 403 and 404 `notFound`; a network failure or timeout `network`; a 2xx that is not
 * JSON or cannot be read, and a refused redirect, `notJson`; anything else `other`. The status decides before the kind.
 * `message` is `errorMessage(e)`: it can carry text from the server, so the page escapes it.
 */
export function loadErrorFrom(e: unknown): LoadError {
  const message = errorMessage(e);
  if (e instanceof GitLabError) {
    if (e.status === 401) return { kind: 'auth', message };
    if (e.status === 403 || e.status === 404) return { kind: 'notFound', message };
    if (e.kind === 'network') return { kind: 'network', message };
    if (e.kind === 'notJson' || e.kind === 'unreadable' || e.kind === 'redirect') return { kind: 'notJson', message };
  }
  return { kind: 'other', message };
}

export interface OverviewState {
  accountLabel: string;
  baseUrl: string;
  iid: number;
  /** Known before the first load: the pasted/linked URL (already matched to the account), mr.web_url from the view, or `<project web_url>/-/merge_requests/<iid>` from a pipeline. Rendered only through accountHref. */
  webUrl?: string;
  /** Undefined until the first successful load. */
  detail?: MergeRequestDetail;
  /** Set when the last load failed. */
  error?: LoadError;
  refreshing: boolean;
  /** Milliseconds since the epoch of the last successful load. */
  lastUpdated?: number;
  /** For "2h ago"; injected for tests. */
  now: number;
  /** The account may write: an `api` token, not locked read-only. Without it the page offers no action. */
  canWrite?: boolean;
  /** The action that is running: its button reads "Approving…", "Revoking…" or "Merging…", and every action button is disabled. */
  acting?: MergeRequestAction;
  /** A comment is being posted: the box is read-only and its button reads "Commenting…". */
  commenting?: boolean;
  /**
   * How many comments this tab has posted. The comment box carries it as `data-posted`; when the page sees it go up it
   * empties the box. Being in the HTML, it also reaches a page that was hidden (and rebuilt) while the comment was posted.
   */
  commentsPosted?: number;
}

/** The page shows the comment box: the account can write and the merge request is loaded. A failed refresh keeps it, with what was typed. */
export function canComment(state: Pick<OverviewState, 'canWrite' | 'detail' | 'error'>): boolean {
  return state.canWrite === true && state.detail !== undefined && state.error?.kind !== 'removed';
}

/** A write the overview offers. Each needs a click; a merge always asks first, approve and revoke as `confirmActions` says. */
export type MergeRequestAction = 'approve' | 'unapprove' | 'merge';

/**
 * The actions the page offers for a state, and so the only ones `acceptMessage` lets through. None when the account can't
 * write, nothing is loaded, or the last load failed (the data on the page may be stale). For an open or draft merge request:
 * - Revoke Approval when the user has approved; else Approve when GitLab says the user can approve.
 * - Merge only when it is open (not draft, not locked by a merge already under way) and GitLab's merge status is `mergeable`
 *   ("Ready to merge").
 * Approve and Merge also need the head SHA, which they send so that GitLab refuses them once the branch has moved on.
 */
export function availableActions(state: Pick<OverviewState, 'canWrite' | 'detail' | 'error'>): ReadonlySet<MergeRequestAction> {
  const actions = new Set<MergeRequestAction>();
  const { detail } = state;
  if (state.canWrite !== true || !detail || state.error) return actions;
  const word = displayState(detail.mr);
  if (word !== 'open' && word !== 'draft') return actions;
  const sha = isCommitSha(detail.mr.sha);
  if (detail.userHasApproved === true) actions.add('unapprove');
  else if (detail.userCanApprove === true && sha) actions.add('approve');
  if (word === 'open' && detail.mr.state === 'opened' && sha && mergeStatusKey(detail.mr) === 'mergeable') actions.add('merge');
  return actions;
}

/** What the page script swaps in. `title` is plain text (the script uses `document.title`); the rest is HTML. */
export interface Sections {
  title: string;
  banner: string;
  header: string;
  main: string;
  aside: string;
}

// ---------------------------------------------------------------------------------------------
// Messages from the page (spec §7.6)
// ---------------------------------------------------------------------------------------------

/** A message from the page that passed `acceptMessage`: these fields only, whatever else the page put in it. */
export type AcceptedMessage =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'openJobLog'; jobId: number }
  | { type: 'updateToken' }
  | { type: MergeRequestAction }
  | { type: 'comment'; body: string };

/**
 * The gate for everything the page posts (§7.6). Pure, so the rules are tested without a webview:
 * - The message is an object whose `type` is exactly one of the eight; anything else is ignored.
 * - `removed` (the account is gone): only `ready` is accepted, so a re-shown tab still gets the removed-account panel.
 * - `openJobLog` needs a safe-integer `jobId` that is in `state.jobIds`, the ids of the jobs on the page.
 * - `updateToken` needs the error on the page to be `auth`.
 * - `approve`, `unapprove` and `merge` need to be in `state.actions`, the buttons the page shows now (`availableActions`).
 * - `comment` needs `state.canComment` (the box is on the page and no comment is being posted) and a `body` string that is
 *   not blank and at most GitLab's limit. The body is the user's own text and goes to GitLab as it is.
 * What comes back is a new object holding only the validated fields: nothing the page adds (a URL, a command) survives.
 */
export function acceptMessage(
  msg: unknown,
  state: { jobIds: ReadonlySet<number>; errorKind?: LoadErrorKind; removed: boolean; actions?: ReadonlySet<MergeRequestAction>; canComment?: boolean },
): AcceptedMessage | undefined {
  if (typeof msg !== 'object' || msg === null) return undefined;
  const { type, jobId, body } = msg as { type?: unknown; jobId?: unknown; body?: unknown };
  if (type === 'ready') return { type: 'ready' };
  if (state.removed) return undefined;
  switch (type) {
    case 'refresh':
      return { type: 'refresh' };
    case 'openJobLog':
      return typeof jobId === 'number' && Number.isSafeInteger(jobId) && state.jobIds.has(jobId) ? { type: 'openJobLog', jobId } : undefined;
    case 'updateToken':
      return state.errorKind === 'auth' ? { type: 'updateToken' } : undefined;
    case 'approve':
    case 'unapprove':
    case 'merge':
      return state.actions?.has(type) === true ? { type } : undefined;
    case 'comment':
      return state.canComment === true && typeof body === 'string' && body.trim() !== '' && body.length <= NOTE_BODY_LIMIT ? { type: 'comment', body } : undefined;
    default:
      return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// Escaping and links
// ---------------------------------------------------------------------------------------------

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Encodes & < > " ' as entities. Used for every text node and every (double-quoted) attribute value. */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
/** Only gives a `#fragment` something to be parsed against. */
const FRAGMENT_BASE = 'http://fragment.invalid/';

/**
 * The only way an href is built, for description links and for URLs from GitLab data (web_url and so on).
 * Keeps http:, https:, and mailto: with its query removed (and refused when its address holds an encoded `?`, `&`, CR or LF);
 * `#…` fragments pass, serialised by the URL parser (so no quote,
 * angle bracket or space is left in them). A value that doesn't start with a scheme and resolves off the base URL's origin
 * (`//evil`, `/\evil`, `\\evil`) is rejected, and so is every other scheme.
 * Returns the resolved URL, or undefined when rejected (then no href is written).
 *
 * The URL parser decides, not the text: it drops tabs, newlines and leading control characters, reads `\` as `/` and
 * lower-cases the scheme, so a trick that hides a scheme or a host from a string check shows up in `url.protocol` and
 * `url.origin`. Every consumer still double-quotes and escapes the value.
 */
export function safeHref(raw: string, baseUrl: string): string | undefined {
  if (typeof raw !== 'string') return undefined; // GitLab JSON that lacks a URL field must not break the page
  const text = raw.trim();
  if (text === '') return undefined;
  if (text.startsWith('#')) return new URL(text, FRAGMENT_BASE).hash || '#';

  let base: URL | undefined;
  try {
    base = new URL(`${baseUrl.replace(/\/+$/, '')}/`);
  } catch {
    base = undefined; // an absolute URL still resolves without it
  }
  let url: URL;
  try {
    url = base ? new URL(text, base) : new URL(text);
  } catch {
    return undefined;
  }

  // Judge the parsed URL, not the text: the URL parser drops tabs and newlines inside a scheme (`java\tscript:`).
  if (url.protocol === 'mailto:') {
    // A percent-encoded `?` or `&` in the address is decoded by the mail client into a header or a body field, and an
    // encoded CR or LF into a new header line.
    if (/%3f|%26|%0d|%0a/i.test(url.pathname)) return undefined;
    url.search = '';
    url.hash = '';
    return url.href;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (!HAS_SCHEME.test(text) && (!base || url.origin !== base.origin)) return undefined;
  return url.href;
}

/**
 * `safeHref` for a link built from GitLab data (an MR, pipeline, commit or milestone `web_url`, or a link the extension
 * derives from one): the result must also be on the account's own origin (scheme, host and port of `baseUrl`), otherwise
 * undefined. A server that answers with a `web_url` on another host (or `http:` for an `https:` account, or another port)
 * therefore gets no link, and nothing the extension opens leaves the instance the token belongs to. A relative `raw`
 * resolves on `baseUrl` and passes. `mailto:` and `#fragment` have no account origin and are refused; links inside the
 * sanitized description are not built here (they keep `safeHref`, because a description may link anywhere).
 * Pure, and shared with `commands.ts` and `notifier.ts`.
 */
export function accountHref(raw: string, baseUrl: string): string | undefined {
  const href = safeHref(raw, baseUrl);
  if (href === undefined) return undefined;
  let origin: string;
  let accountOrigin: string;
  try {
    origin = new URL(href).origin; // `#fragment` is not a URL, and `mailto:` has the opaque origin "null": both fail the test below
    accountOrigin = new URL(baseUrl).origin;
  } catch {
    return undefined;
  }
  return origin !== 'null' && origin === accountOrigin ? href : undefined;
}

// ---------------------------------------------------------------------------------------------
// The description (spec §8.2, R13)
// ---------------------------------------------------------------------------------------------

/**
 * R13: a `description_html` longer than this (UTF-16 length), or with more than `MARKUP_LIMIT` "<" characters, is not
 * sanitized. `renderSections` shows the escaped `description` cut to this length instead, with a "too long" link;
 * `sanitizeDescription` itself refuses to parse it too, by the same rule (`tooBigToParse`).
 */
const DESCRIPTION_LIMIT = 262_144;
/** The parser's cost grows with the square of the nesting depth, and "<" is what makes depth: a crafted 256 KB input took about 2 s. */
const MARKUP_LIMIT = 20_000;

/** R13's rule, in one place: used by `renderSections` to choose the plain-text page and by `sanitizeDescription` as its safety net. */
function tooBigToParse(html: string): boolean {
  if (html.length > DESCRIPTION_LIMIT) return true;
  let count = 0;
  for (let at = html.indexOf('<'); at !== -1; at = html.indexOf('<', at + 1)) {
    count += 1;
    if (count > MARKUP_LIMIT) return true;
  }
  return false;
}
/** How many results `sanitizeDescription` remembers. */
const MEMO_SIZE = 20;

const ALLOWED_TAGS = [
  ...['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'del', 's', 'ins', 'sub', 'sup', 'blockquote', 'code', 'pre', 'kbd'],
  ...['ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a', 'span', 'details', 'summary'],
];

/** Nothing else: no class, style, id, data-* or event handler. `rel` is added by the sanitizer itself. */
const ALLOWED_ATTRIBUTES: Record<string, string[]> = {
  a: ['href', 'title', 'rel'],
  th: ['align', 'colspan', 'rowspan'],
  td: ['align', 'colspan', 'rowspan'],
  ol: ['start'],
  code: ['lang'],
  pre: ['lang'],
  details: ['open'],
};

/**
 * Dropped with their content (§8.2). A tag that is not allowed loses only the tag and keeps its text; `nonTextTags` is
 * the list of those that lose the text too. It also holds sanitize-html's own default entries (`option`, `xmp`) and
 * `noscript`, which a browser with scripts on reads as raw text, so sanitize-html has to skip it as raw text.
 */
const DROPPED_WITH_CONTENT = [
  ...['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'svg', 'math', 'video', 'audio', 'source', 'picture', 'link', 'meta', 'base'],
  ...['option', 'xmp', 'noscript'],
];

const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: ALLOWED_TAGS,
  allowedAttributes: ALLOWED_ATTRIBUTES,
  // The hrefs that reach sanitize-html come from `safeHref`; this is a second check on its output.
  allowedSchemes: ['http', 'https', 'mailto'],
  allowProtocolRelative: false,
  nestingLimit: 100,
  nonTextTags: DROPPED_WITH_CONTENT,
  disallowedTagsMode: 'discard',
  enforceHtmlBoundary: false,
  parseStyleAttributes: false,
};

const LINK_REL = 'noopener noreferrer';
const attributeOf = (attribs: sanitizeHtml.Attributes, name: string): string => attribs[name] ?? '';

/** The last path segment of an http(s) URL, decoded; empty when there is none. */
function fileNameOf(href: string): string {
  let last: string;
  try {
    const url = new URL(href);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    last = url.pathname.slice(url.pathname.lastIndexOf('/') + 1);
  } catch {
    return '';
  }
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/**
 * One run of the sanitizer. Two things are tracked while it goes, so that the output never holds a link in a link:
 * `<a>` elements are numbered in document order, and an `<a>` is kept only when no kept `<a>` is open around it and it
 * is not in `unwrap`; an image becomes a link only when no kept `<a>` is open around it, and plain text otherwise.
 * An `<a>` that is not kept loses its tag and keeps what is inside it (`excludeTag`).
 * With `onlyImage` given, the run also records the numbers of the `<a>` elements whose only child is an `<img>`, for the
 * real run to unwrap.
 *
 * Why not rename the tag to one that is not allowed, which also drops the tag and keeps the text: sanitize-html leaves
 * the rename in its books, and the next kept tag at that depth closes as the renamed one (`</x-removed>`).
 */
function runSanitizer(html: string, baseUrl: string, unwrap: ReadonlySet<number>, onlyImage?: Set<number>): string {
  let opened = 0;
  const open: Array<{ index: number; kept: boolean }> = [];
  let keptLinks = 0;
  // The `<a>` that closed last. sanitize-html calls `onCloseTag` and then, for the same tag, `exclusiveFilter`.
  let lastClosed = { index: -1, kept: true };

  return sanitizeHtml(html, {
    ...SANITIZE_OPTIONS,
    // Both hooks fire for every tag the parser reports, in the order it reports them, whatever is dropped around them.
    onOpenTag: (name) => {
      if (name !== 'a') return;
      const kept = keptLinks === 0 && !unwrap.has(opened);
      open.push({ index: opened, kept });
      opened += 1;
      if (kept) keptLinks += 1;
    },
    onCloseTag: (name) => {
      if (name !== 'a') return;
      const anchor = open.pop();
      if (anchor === undefined) return;
      lastClosed = anchor;
      if (anchor.kept) keptLinks -= 1;
    },
    transformTags: {
      a: (_name, attribs): sanitizeHtml.Tag => {
        const out: sanitizeHtml.Attributes = {};
        if (!open[open.length - 1]?.kept) return { tagName: 'a', attribs: out }; // the tag is removed when it closes
        const href = safeHref(attributeOf(attribs, 'href'), baseUrl);
        if (href !== undefined) out.href = href;
        if (attributeOf(attribs, 'title').trim() !== '') out.title = attribs.title;
        out.rel = LINK_REL;
        return { tagName: 'a', attribs: out };
      },
      img: (_name, attribs): sanitizeHtml.Tag => {
        const src = attributeOf(attribs, 'src');
        // GitLab lazy-loads: `src` is a `data:` placeholder and the real address is in `data-src`.
        const href = safeHref(/^\s*data:/i.test(src) ? attributeOf(attribs, 'data-src') : src, baseUrl);
        const label = attributeOf(attribs, 'alt').replace(/\s+/g, ' ').trim() || (href === undefined ? '' : fileNameOf(href));
        const text = label === '' ? 'Image' : `Image: ${label}`;
        // `<span>` and not a bare string: sanitize-html drops the text node that follows a removed tag that carried text.
        if (href === undefined || keptLinks > 0) return { tagName: 'span', attribs: {}, text };
        return { tagName: 'a', attribs: { href, rel: LINK_REL }, text };
      },
    },
    exclusiveFilter: (frame) => {
      if (frame.tag !== 'a') return false;
      if (onlyImage && frame.mediaChildren.length === 1 && frame.mediaChildren[0] === 'img' && frame.text.trim() === '') onlyImage.add(lastClosed.index);
      return lastClosed.kept ? false : 'excludeTag';
    },
  });
}

function sanitize(html: string, baseUrl: string): string {
  const unwrap = new Set<number>();
  // An `<a>` that holds only an image is unwrapped first (§8.2), and that needs a look at the whole element before the
  // opening tag is written, so it takes a first run. Without an `<img` in the text there is nothing to find.
  if (/<img\b/i.test(html)) runSanitizer(html, baseUrl, new Set(), unwrap);
  return runSanitizer(html, baseUrl, unwrap);
}

const memo = new Map<string, string>();

/**
 * Spec §8.2: the GitLab-rendered description as HTML that is safe to put in the page. The result is memoized by
 * (html, baseUrl), last 20 entries, so a refresh with an unchanged description costs nothing (R13).
 * Over 262,144 characters, or with more than 20,000 "<", nothing is parsed: the text comes back escaped, cut to that
 * length, in a `<pre>` (R13). `renderSections` makes that choice before it calls this, because it shows the markdown
 * source and a link instead; this is for a caller that forgets.
 */
export function sanitizeDescription(html: string, baseUrl: string): string {
  if (!html) return '';
  if (tooBigToParse(html)) return `<pre>${escapeHtml(html.slice(0, DESCRIPTION_LIMIT))}</pre>`;

  const key = `${baseUrl.length}:${baseUrl}${html}`;
  const hit = memo.get(key);
  if (hit !== undefined) {
    memo.delete(key); // so the entry counts as the newest
    memo.set(key, hit);
    return hit;
  }
  const out = sanitize(html, baseUrl);
  memo.set(key, out);
  if (memo.size > MEMO_SIZE) {
    const oldest = memo.keys().next().value;
    if (oldest !== undefined) memo.delete(oldest);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The shell: one document per panel, with the CSP, the styles and the script (spec §8.1, §7.6)
// ---------------------------------------------------------------------------------------------

/** Base64 or base64url characters: all that can sit inside the CSP and the attributes without escaping. */
const NONCE = /^[A-Za-z0-9+/=_-]+$/;

const STYLE = `
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  padding: 16px;
  font-family: var(--vscode-font-family);
  font-size: var(--vscode-font-size);
  color: var(--vscode-foreground);
  background: var(--vscode-editor-background);
  line-height: 1.5;
}
a { color: var(--vscode-textLink-foreground); }
a:hover { color: var(--vscode-textLink-activeForeground); }
:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
/* The page script focuses the h1 after the first load; a heading is not a control, so it gets no box around its full width. */
h1[tabindex="-1"]:focus-visible { outline: none; }
code { font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); overflow-wrap: anywhere; }
h1, h2 { margin: 0; font-weight: 600; }
h1 { font-size: 1.5em; line-height: 1.3; overflow-wrap: anywhere; }
h2 { font-size: 1.1em; }
p { margin: 0; }
[hidden] { display: none !important; }
.visually-hidden { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
.muted, .overline, .meta, .updated, .hint { color: var(--vscode-descriptionForeground); }

header { padding-bottom: 12px; margin-bottom: 16px; border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-contrastBorder, transparent)); }
/* First row: the overline, and the icon buttons at its right end. At 320 px the overline wraps inside its box; below about 12em the toolbar drops to the next row, still at the right. */
.topline { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; }
.overline { flex: 1 1 10em; min-width: 0; font-size: 0.9em; overflow-wrap: anywhere; }
.toolbar { display: flex; flex: none; align-items: center; gap: 4px; margin-left: auto; }
header h1 { margin: 4px 0; }
/* Meta row: the state pill, author and branches, and "Last updated" at the right end (it drops to its own row, still at the right, when the line is long). */
.metarow { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; }
.meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; min-width: 0; }
.updated { margin-left: auto; }

.btn {
  display: inline-flex;
  align-items: center;
  min-height: 28px;
  padding: 2px 12px;
  font: inherit;
  text-decoration: none;
  cursor: pointer;
  /* A secondary button's fill is close to the page in dark themes such as Dark Modern, so it gets an outline from its own text colour. */
  border: 1px solid var(--vscode-contrastBorder, color-mix(in srgb, var(--vscode-button-secondaryForeground) 35%, transparent));
  border-radius: 2px;
  color: var(--vscode-button-secondaryForeground);
  background: var(--vscode-button-secondaryBackground);
}
.btn:hover { background: var(--vscode-button-secondaryHoverBackground); }
.btn-primary { color: var(--vscode-button-foreground); background: var(--vscode-button-background); border-color: var(--vscode-contrastBorder, var(--vscode-button-border, transparent)); }
.btn-primary:hover { background: var(--vscode-button-hoverBackground); }
.btn[aria-disabled="true"] { opacity: 0.6; cursor: default; }
.btn[aria-disabled="true"]:hover { background: var(--vscode-button-secondaryBackground); }
.btn-primary[aria-disabled="true"]:hover { background: var(--vscode-button-background); }
/* A link that looks like a button: a:hover must not repaint its label (the hover colour is for text links). Primary after secondary. */
a.btn, a.btn:hover { color: var(--vscode-button-secondaryForeground); }
a.btn-primary, a.btn-primary:hover { color: var(--vscode-button-foreground); }

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  min-width: 28px;
  min-height: 28px;
  padding: 0;
  font: inherit;
  text-decoration: none;
  cursor: pointer;
  border: 1px solid transparent;
  border-radius: 4px;
  color: var(--vscode-icon-foreground, var(--vscode-foreground));
  background: transparent;
}
.icon-btn:hover { background: var(--vscode-toolbar-hoverBackground); border-color: var(--vscode-toolbar-hoverOutline, transparent); }
.icon-btn:active { background: var(--vscode-toolbar-activeBackground, var(--vscode-toolbar-hoverBackground)); }
.icon-btn svg { flex: none; width: 16px; height: 16px; }
.icon-btn[aria-disabled="true"] { opacity: 0.6; cursor: default; }
.icon-btn[aria-disabled="true"]:hover { background: transparent; border-color: transparent; }
/* A link that looks like an icon button: a:hover must not repaint the icon with the link colour. */
a.icon-btn, a.icon-btn:hover { color: var(--vscode-icon-foreground, var(--vscode-foreground)); }
@keyframes mr-spin { to { transform: rotate(360deg); } }
/* The only animation on the page, and only where the user has not asked for less motion. */
@media (prefers-reduced-motion: no-preference) {
  .icon-btn.is-busy svg { animation: mr-spin 1s linear infinite; }
}

.pill {
  display: inline-block;
  padding: 0 8px;
  font-size: 0.85em;
  line-height: 1.6;
  border: 1px solid var(--vscode-contrastBorder, transparent);
  border-radius: 10px;
  color: var(--vscode-badge-foreground);
  background: var(--vscode-badge-background);
}

.notice {
  padding: 12px 16px;
  border: 1px solid var(--vscode-inputValidation-warningBorder);
  border-radius: 2px;
  color: var(--vscode-inputValidation-warningForeground, var(--vscode-foreground));
  background: var(--vscode-inputValidation-warningBackground);
}
.notice > * + * { margin-top: 8px; }
.notice .hint { color: inherit; }
.notice .actions { display: flex; flex-wrap: wrap; gap: 8px; }
.merge-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.merge-note { margin-top: 6px; }
#mr-banner { margin-bottom: 16px; }

.layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 24px; }
.layout > * { min-width: 0; }
@media (min-width: 720px) {
  .layout:has(> aside:not([hidden])) { grid-template-columns: minmax(0, 1fr) 260px; }
}

.stack > section + section, aside > section + section { margin-top: 20px; }
/* As on GitLab's page, a line between the blocks of main: above every section after the description. The comment box belongs to Comments, so it has none. */
.stack > section + section:not([data-section="comment-box"]) { margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, currentColor)); }
.stack > section[data-section="comment-box"] { margin-top: 12px; }
section > h2 { margin-bottom: 6px; }
.notice > h2 { margin-bottom: 0; }
.glyph { display: inline-block; min-width: 1.1em; text-align: center; font-weight: 700; }
.g-passed { color: var(--vscode-testing-iconPassed); }
.g-failed { color: var(--vscode-testing-iconFailed); }
.g-warning { color: var(--vscode-list-warningForeground); }
.g-running { color: var(--vscode-charts-blue); }
.g-waiting { color: var(--vscode-charts-yellow); }
.g-scheduled { color: var(--vscode-charts-purple); }
.g-manual { color: var(--vscode-charts-purple); }
.g-muted { color: var(--vscode-disabledForeground); }
.inline-error { color: var(--vscode-list-warningForeground, inherit); overflow-wrap: anywhere; }
.ci-summary, .counts { overflow-wrap: anywhere; }
.counts { margin: 2px 0 8px; color: var(--vscode-descriptionForeground); }

.stage { margin: 0 0 4px; }
.stage > summary { min-height: 28px; padding: 3px 0; cursor: pointer; overflow-wrap: anywhere; }
.jobs, .commits, .plain { margin: 0; padding: 0; list-style: none; }
.jobs { padding-left: 20px; }
.job {
  display: flex;
  align-items: baseline;
  gap: 8px;
  width: 100%;
  min-height: 28px;
  padding: 3px 8px;
  font: inherit;
  text-align: left;
  color: inherit;
  cursor: pointer;
  background: none;
  border: 1px solid transparent;
  border-radius: 2px;
}
.job:hover { background: var(--vscode-list-hoverBackground); }
.job-name { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.job-status, .job-time { flex: none; color: var(--vscode-descriptionForeground); }

.commits li { padding: 3px 0; overflow-wrap: anywhere; }
.sha { color: var(--vscode-descriptionForeground); }
.plain li { padding: 2px 0; overflow-wrap: anywhere; }
.labels { display: flex; flex-wrap: wrap; gap: 4px; }
.labels .pill { overflow-wrap: anywhere; }

.description { overflow-wrap: anywhere; }
.description > :first-child { margin-top: 0; }
.description :is(p, ul, ol, dl, blockquote, .scroll, details, hr) { margin: 0 0 8px; }
.description :is(h3, h4, h5, h6) { margin: 12px 0 4px; font-size: 1em; font-weight: 600; }
.description ul, .description ol { padding-left: 24px; }
.description blockquote { padding: 0 12px; border-left: 3px solid var(--vscode-textBlockQuote-border); background: var(--vscode-textBlockQuote-background); }
.description hr { border: 0; border-top: 1px solid var(--vscode-widget-border, var(--vscode-contrastBorder, currentColor)); }
.description code, .description kbd, .description pre { font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); }
.description code, .description kbd { padding: 0 3px; border-radius: 2px; background: var(--vscode-textCodeBlock-background); }
.description kbd { border: 1px solid var(--vscode-widget-border, var(--vscode-contrastBorder, transparent)); }
.description pre { margin: 0; padding: 8px; white-space: pre; background: var(--vscode-textCodeBlock-background); }
.description pre code { padding: 0; background: none; }
.description pre.plain, pre.plain { white-space: pre-wrap; overflow-wrap: anywhere; }
pre.plain { margin: 0; padding: 8px; font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); background: var(--vscode-textCodeBlock-background); }
.description table { border-collapse: collapse; }
.description th, .description td { padding: 4px 8px; text-align: left; vertical-align: top; border: 1px solid var(--vscode-widget-border, var(--vscode-contrastBorder, currentColor)); }
.scroll { max-width: 100%; overflow-x: auto; }
.clamped {
  max-height: 320px;
  overflow: hidden;
  /* A mask uses only the alpha of its colour, so this is not a theme colour. */
  -webkit-mask-image: linear-gradient(to bottom, black calc(100% - 3em), transparent);
  mask-image: linear-gradient(to bottom, black calc(100% - 3em), transparent);
}
[data-clamp-toggle] { margin-top: 8px; }
.notes { margin: 0; padding: 0; list-style: none; }
.notes > li { padding: 8px 0; border-top: 1px solid var(--vscode-widget-border, var(--vscode-contrastBorder, transparent)); }
.notes > li:first-child { border-top: 0; padding-top: 0; }
.note-body { margin-top: 4px; white-space: pre-wrap; overflow-wrap: anywhere; }
.comment-box {
  display: block;
  box-sizing: border-box;
  width: 100%;
  min-height: 6em;
  padding: 6px 8px;
  resize: vertical;
  font: inherit;
  color: var(--vscode-input-foreground);
  background: var(--vscode-input-background);
  border: 1px solid var(--vscode-input-border, var(--vscode-contrastBorder, transparent));
}
.comment-box::placeholder { color: var(--vscode-input-placeholderForeground); }
.comment-box[readonly] { opacity: 0.7; }
.comment-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px; }
`;

// The page script. It is small on purpose; its behaviour is checked in a browser by hand (spec §13) apart from the strings the unit tests read.
// - It sends only {type:'ready'|'refresh'|'updateToken'|'approve'|'unapprove'|'merge'}, {type:'openJobLog', jobId} and
//   {type:'comment', body}, where body is what the user typed in the comment box. No message carries a URL or a command.
// - Sections arrive as strings and are parsed in an inert template, so nothing in them runs or loads while they are compared.
//   Header and banner are replaced as a whole. Main and aside are kept section by section: a section whose HTML did not change
//   is left alone (so a text selection in it, and the focus on it, survive), and a section that did change is swapped for the new one.
// - Focus, scroll and the open stages survive every swap. A focused control is found again by a stable key (data-job, data-action,
//   a stage summary, the Show More button, the comment box, a link by its href inside its section). When it is gone, its section
//   heading gets focus; when that is gone too, the Refresh button in the header, else the h1.
// - The page keeps {scrollY, stages, expanded, draft, postedSeen} with vscode.setState and restores them after the first update, so
//   a tab that was hidden and shown again (the page is rebuilt then) comes back where it was, with the comment being written.
// - The description is clamped here (§9.3): when it is taller than about 320 px, the box is cut and the Show More button
//   (in the HTML, hidden) appears; it reads Show Less once expanded. Expanded or not is kept across updates. Content that gets
//   focus while it is cut off expands the box, so a focused link is never out of sight.
// - The comment box's text lives here (draft), never in the HTML: after every update it is put back into the box. When the box's
//   data-posted goes above postedSeen, a comment was posted, so the draft is emptied. The Comment button is disabled while the
//   draft is blank, and while the HTML marks it busy. Ctrl+Enter or Cmd+Enter in the box posts.
// - Title and announcement are set as text, never as HTML. Selectors built from data-* values go through CSS.escape.
// - aria-busy goes on main from a marker in the update (the wrapper of the sections carries aria-busy), and the Refresh button of the
//   error panel shows "Refreshing..." from the same marker, so the panel's HTML does not depend on a running retry. The Refresh icon
//   in the header is not touched here: it comes from the state (aria-label, title, aria-disabled and the is-busy marker the CSS spins).
const SCRIPT = `
(function () {
  'use strict';
  var vscode = acquireVsCodeApi();
  var NAMES = ['header', 'banner', 'main', 'aside'];
  var mainEl = document.getElementById('mr-main');
  var parts = {
    header: document.getElementById('mr-header'),
    banner: document.getElementById('mr-banner'),
    main: document.getElementById('mr-content'),
    aside: document.getElementById('mr-aside')
  };
  var announceEl = document.getElementById('mr-announce');
  var CLAMP_PX = 320;
  var MAX_STAGES = 200;
  var COMMENT_MAX = ${NOTE_BODY_LIMIT};
  var last = {};
  var applied = { main: new Map(), aside: new Map() };
  var stages = new Map();
  var expanded = false;
  var draft = '';
  var postedSeen = 0;
  var savedScroll = 0;
  var viewRestored = false;
  var firstUpdate = true;
  var focusedOnce = false;
  var saving = 0;

  // What was kept for this tab before it was hidden. Anything that is not the right shape is ignored.
  function readState() {
    var state = vscode.getState();
    if (typeof state !== 'object' || state === null) return;
    if (typeof state.scrollY === 'number' && state.scrollY > 0 && 10000000 > state.scrollY) savedScroll = state.scrollY;
    if (state.expanded === true) expanded = true;
    if (typeof state.draft === 'string') draft = state.draft.slice(0, COMMENT_MAX);
    if (typeof state.postedSeen === 'number' && Number.isSafeInteger(state.postedSeen) && state.postedSeen > 0) postedSeen = state.postedSeen;
    if (Array.isArray(state.stages)) {
      state.stages.slice(0, MAX_STAGES).forEach(function (pair) {
        if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'boolean') stages.set(pair[0], pair[1]);
      });
    }
  }

  function persist() {
    vscode.setState({
      scrollY: viewRestored ? Math.round(window.scrollY) : savedScroll,
      stages: Array.from(stages).slice(-MAX_STAGES),
      expanded: expanded,
      draft: draft,
      postedSeen: postedSeen
    });
  }

  function persistSoon() {
    clearTimeout(saving);
    saving = setTimeout(persist, 200);
  }

  function sel(attr, value) {
    return '[' + attr + '="' + CSS.escape(value) + '"]';
  }

  // A way to find the focused element again after its container is rebuilt: a selector inside root, and which match it was.
  function focusKey(el, root) {
    var s = null;
    if (el.hasAttribute('data-job')) s = sel('data-job', el.getAttribute('data-job'));
    else if (el.hasAttribute('data-action')) s = sel('data-action', el.getAttribute('data-action'));
    else if (el.hasAttribute('data-clamp-toggle')) s = '[data-clamp-toggle]';
    else if (el.hasAttribute('data-comment')) s = 'textarea[data-comment]';
    else if (el.tagName === 'SUMMARY' && el.parentElement && el.parentElement.hasAttribute('data-stage')) s = 'details' + sel('data-stage', el.parentElement.getAttribute('data-stage')) + ' > summary';
    else if (el.tagName === 'A' && el.hasAttribute('href')) s = 'a' + sel('href', el.getAttribute('href'));
    else if (el.classList.contains('scroll')) s = '.scroll';
    if (s === null) return null;
    var nth = Array.prototype.indexOf.call(root.querySelectorAll(s), el);
    return nth === -1 ? null : { sel: s, nth: nth };
  }

  // The focus inside root, to put back after root is replaced, or null when focus is elsewhere.
  function capture(root) {
    var active = document.activeElement;
    if (!active || active === document.body || !root.contains(active)) return null;
    var holder = active.closest('[data-section]');
    return { key: focusKey(active, root), section: holder ? holder.getAttribute('data-section') : null };
  }

  function fallbackFocus() {
    return parts.header.querySelector('[data-action="refresh"]') || parts.header.querySelector('h1');
  }

  function restoreFocus(root, saved, heading) {
    var target = saved.key ? root.querySelectorAll(saved.key.sel)[saved.key.nth] : null;
    if (target && target.hidden) target = null; // a button that is not needed any more cannot take focus
    if (!target && saved.section) {
      var scope = root.getAttribute('data-section') === saved.section ? root : root.querySelector(sel('data-section', saved.section));
      target = scope ? scope.querySelector('h2') : null;
    }
    if (!target) target = root.querySelector(heading);
    if (!target) target = fallbackFocus();
    if (target) target.focus({ preventScroll: true });
  }

  // Open or closed, by stage name: what was on the page, else what was kept, else what the HTML says.
  function recordStages(root) {
    root.querySelectorAll('details[data-stage]').forEach(function (d) { stages.set(d.getAttribute('data-stage'), d.open); });
  }

  function applyStages(root) {
    root.querySelectorAll('details[data-stage]').forEach(function (d) {
      var name = d.getAttribute('data-stage');
      if (stages.has(name)) d.open = stages.get(name);
      else stages.set(name, d.open);
    });
  }

  // Cuts the description at CLAMP_PX when it is taller, and shows the button that undoes it.
  function clampParts() {
    var box = document.getElementById('mr-description');
    var button = document.querySelector('[data-clamp-toggle]');
    return box && button ? { box: box, button: button } : null;
  }

  function applyClamp() {
    var cp = clampParts();
    if (!cp) return;
    cp.box.classList.remove('clamped');
    var tall = cp.box.scrollHeight > CLAMP_PX + 24; // not for a description that is only a few pixels over
    cp.button.hidden = !tall;
    if (!tall) return;
    cp.box.classList.toggle('clamped', !expanded);
    cp.button.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    cp.button.textContent = expanded ? 'Show Less' : 'Show More';
  }

  // The comment box and its button, when the page has them.
  function commentParts() {
    var box = document.querySelector('textarea[data-comment]');
    var button = document.querySelector('button[data-action="comment"]');
    return box && button ? { box: box, button: button } : null;
  }

  // Puts the draft back into a (possibly new) box, empties it once a comment was posted, and sets the button's state.
  function syncComment() {
    var cp = commentParts();
    if (!cp) return;
    var posted = Number(cp.box.getAttribute('data-posted'));
    if (Number.isSafeInteger(posted) && posted > postedSeen) {
      postedSeen = posted;
      draft = '';
      persist();
    }
    if (cp.box.value !== draft) cp.box.value = draft;
    if (cp.button.hasAttribute('data-busy') || draft.trim() === '') cp.button.setAttribute('aria-disabled', 'true');
    else cp.button.removeAttribute('aria-disabled');
  }

  function sendComment() {
    var cp = commentParts();
    if (!cp || cp.button.hasAttribute('data-busy') || draft.trim() === '') return;
    vscode.postMessage({ type: 'comment', body: draft });
  }

  // main is busy while the marker is in it. The panel's Refresh button follows the same marker.
  function syncBusy() {
    var busy = parts.main.querySelector('[aria-busy="true"]') !== null;
    if (busy) mainEl.setAttribute('aria-busy', 'true');
    else mainEl.removeAttribute('aria-busy');
    parts.main.querySelectorAll('[data-section="error"] [data-action="refresh"]').forEach(function (button) {
      button.textContent = busy ? 'Refreshing…' : 'Refresh';
      if (busy) button.setAttribute('aria-disabled', 'true');
      else button.removeAttribute('aria-disabled');
    });
  }

  // A container is "sectioned" when all it holds is sections, possibly inside one wrapper with the class stack.
  function hostOf(root) {
    var first = root.firstElementChild;
    return first !== null && root.children.length === 1 && first.classList.contains('stack') ? first : root;
  }

  function sectioned(host) {
    return host.children.length > 0 && Array.prototype.every.call(host.children, function (child) { return child.hasAttribute('data-section'); });
  }

  function replaceAll(name, fresh, html) {
    var container = parts[name];
    var saved = capture(container);
    recordStages(container);
    var x = window.scrollX;
    var y = window.scrollY;
    if (applied[name]) {
      var map = new Map();
      var host = hostOf(fresh);
      if (sectioned(host)) Array.prototype.forEach.call(host.children, function (child) { map.set(child.getAttribute('data-section'), child.outerHTML); });
      applied[name] = map;
    }
    container.replaceChildren(fresh);
    container.hidden = html.trim() === '';
    applyStages(container);
    if (name === 'main') applyClamp();
    window.scrollTo(x, y);
    if (saved) restoreFocus(container, saved, name === 'header' ? 'h1' : 'h2');
  }

  // Swaps only the sections whose HTML changed. Returns false when the old or the new content is not made of sections.
  function reconcile(name, fresh) {
    var container = parts[name];
    var oldHost = hostOf(container);
    var newHost = hostOf(fresh);
    if (!sectioned(newHost) || !sectioned(oldHost) || (oldHost === container) !== (newHost === fresh)) return false;
    if (oldHost !== container) {
      if (newHost.hasAttribute('aria-busy')) oldHost.setAttribute('aria-busy', newHost.getAttribute('aria-busy'));
      else oldHost.removeAttribute('aria-busy');
    }
    var map = applied[name];
    var existing = new Map();
    Array.prototype.forEach.call(oldHost.children, function (child) { existing.set(child.getAttribute('data-section'), child); });
    var x = window.scrollX;
    var y = window.scrollY;
    var keys = new Set();
    var keep = [];
    var changed = [];
    var lost = null;
    Array.prototype.slice.call(newHost.children).forEach(function (node) {
      var key = node.getAttribute('data-section');
      var html = node.outerHTML;
      var old = existing.get(key);
      keys.add(key);
      if (old && map.get(key) === html) {
        keep.push(old);
        return;
      }
      var saved = null;
      if (old) {
        saved = capture(old);
        recordStages(old);
        oldHost.replaceChild(node, old);
      }
      map.set(key, html);
      changed.push({ node: node, key: key, saved: saved });
      keep.push(node);
    });
    existing.forEach(function (old, key) {
      if (keys.has(key)) return;
      var saved = capture(old);
      if (saved) lost = saved;
      recordStages(old);
      oldHost.removeChild(old);
      map.delete(key);
    });
    var ref = oldHost.firstElementChild;
    keep.forEach(function (node) {
      if (node === ref) ref = ref.nextElementSibling;
      else oldHost.insertBefore(node, ref);
    });
    container.hidden = false;
    changed.forEach(function (change) { applyStages(change.node); });
    if (name === 'main' && changed.some(function (change) { return change.key === 'description'; })) applyClamp();
    if (changed.length > 0 || lost) window.scrollTo(x, y);
    changed.forEach(function (change) {
      if (change.saved) restoreFocus(change.node, change.saved, 'h2');
    });
    if (lost) restoreFocus(container, lost, 'h2');
    return true;
  }

  function swap(name, html) {
    if (last[name] === html) return;
    last[name] = html;
    var template = document.createElement('template');
    template.innerHTML = html;
    var fresh = template.content;
    if (!(applied[name] && reconcile(name, fresh))) replaceAll(name, fresh, html);
    if (name === 'main') syncBusy();
  }

  window.addEventListener('message', function (event) {
    var msg = event.data;
    if (typeof msg !== 'object' || msg === null || msg.type !== 'update') return;
    var sections = msg.sections;
    if (typeof sections !== 'object' || sections === null) return;
    var title = sections.title;
    if (typeof title === 'string') document.title = title;
    NAMES.forEach(function (name) {
      var html = sections[name];
      if (typeof html === 'string') swap(name, html);
    });
    syncComment();
    var note = msg.announce;
    if (typeof note === 'string') announceEl.textContent = note;
    var h1 = parts.header.querySelector('h1[data-loaded]');
    if (!focusedOnce && h1) {
      focusedOnce = true;
      h1.focus({ preventScroll: true });
    }
    if (firstUpdate) {
      firstUpdate = false;
      if (h1 && savedScroll > 0) window.scrollTo(0, savedScroll);
      viewRestored = true;
    }
  });

  document.addEventListener('click', function (event) {
    var target = event.target;
    var button = target instanceof Element ? target.closest('button') : null;
    if (!button || button.getAttribute('aria-disabled') === 'true') return;
    var action = button.getAttribute('data-action');
    if (action === 'refresh') {
      vscode.postMessage({ type: 'refresh' });
    } else if (action === 'updateToken') {
      vscode.postMessage({ type: 'updateToken' });
    } else if (action === 'approve') {
      vscode.postMessage({ type: 'approve' });
    } else if (action === 'unapprove') {
      vscode.postMessage({ type: 'unapprove' });
    } else if (action === 'merge') {
      vscode.postMessage({ type: 'merge' });
    } else if (action === 'comment') {
      sendComment();
    } else if (button.hasAttribute('data-clamp-toggle')) {
      expanded = !expanded;
      applyClamp();
      persist();
    } else if (button.hasAttribute('data-job')) {
      var id = button.getAttribute('data-job');
      if (/^[0-9]{1,15}$/.test(id)) vscode.postMessage({ type: 'openJobLog', jobId: Number(id) });
    }
  });

  // toggle does not bubble, so it is caught on the way down. The stage is read from the element, not the event.
  document.addEventListener('toggle', function (event) {
    var target = event.target;
    if (!(target instanceof Element) || !target.matches('details[data-stage]')) return;
    stages.set(target.getAttribute('data-stage'), target.open);
    persist();
  }, true);

  window.addEventListener('scroll', persistSoon, { passive: true });

  document.addEventListener('focusin', function (event) {
    var cp = clampParts();
    var target = event.target;
    if (!cp || expanded || !cp.box.classList.contains('clamped') || !(target instanceof Element) || !cp.box.contains(target)) return;
    // Only focus that lands in the part that is cut off expands the box; the visible part keeps its clamp.
    // The browser may already have scrolled the cut box to show the target, so its scroll offset is added back.
    var bottom = target.getBoundingClientRect().bottom - cp.box.getBoundingClientRect().top + cp.box.scrollTop;
    if (bottom > CLAMP_PX) {
      expanded = true;
      applyClamp();
      cp.box.scrollTop = 0;
      persist();
    }
  });

  var resizing = 0;
  window.addEventListener('resize', function () {
    if (resizing) return;
    resizing = requestAnimationFrame(function () {
      resizing = 0;
      applyClamp();
    });
  });

  document.addEventListener('input', function (event) {
    var target = event.target;
    if (!(target instanceof Element) || !target.matches('textarea[data-comment]')) return;
    draft = target.value.slice(0, COMMENT_MAX);
    syncComment();
    persistSoon();
  });

  document.addEventListener('keydown', function (event) {
    var target = event.target;
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || !(target instanceof Element) || !target.matches('textarea[data-comment]')) return;
    event.preventDefault();
    sendComment();
  });

  readState();
  vscode.postMessage({ type: 'ready' });
})();
`;

/** The full document: CSP (§8.1), styles, the page script and empty containers the script fills with the sections. */
export function renderShell(nonce: string): string {
  if (!NONCE.test(nonce)) throw new RangeError('The nonce must be base64 text');
  const policy = `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src data:; base-uri 'none'; form-action 'none';`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Merge request</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body>
<header id="mr-header" hidden></header>
<div class="layout">
<main id="mr-main">
<div id="mr-banner" hidden></div>
<div id="mr-content"></div>
<div id="mr-announce" class="visually-hidden" role="status" aria-live="polite"></div>
</main>
<aside id="mr-aside" aria-label="Merge request details" hidden></aside>
</div>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>
`;
}

// ---------------------------------------------------------------------------------------------
// Sections (spec §9.3, §9.4)
// ---------------------------------------------------------------------------------------------

// Merge status copy (§9.5) ------------------------------------------------------------------------

type Tone = 'ok' | 'wait' | 'blocked';

// A Map and not an object: the key comes from the server, and `constructor` or `__proto__` must stay unknown.
const MERGE_STATUS = new Map<string, readonly [string, Tone]>([
  ['mergeable', ['Ready to merge', 'ok']],
  ['approvals_syncing', ['Approvals are syncing', 'wait']],
  ['checking', ['Checking whether it can be merged', 'wait']],
  ['unchecked', ['Not checked yet', 'wait']],
  ['preparing', ['Preparing the diff', 'wait']],
  ['ci_still_running', ['Pipeline is still running', 'wait']],
  ['ci_must_pass', ['Pipeline must pass first', 'blocked']],
  ['commits_status', ['Source branch is missing or has no commits', 'blocked']],
  ['conflict', ['Has conflicts with the target branch', 'blocked']],
  ['need_rebase', ['Needs a rebase', 'blocked']],
  ['discussions_not_resolved', ['Unresolved threads', 'blocked']],
  ['draft_status', ['Draft — mark as ready to merge', 'blocked']],
  ['not_approved', ['Needs approval', 'blocked']],
  ['requested_changes', ['Changes requested', 'blocked']],
  ['blocked_status', ['Blocked by another merge request', 'blocked']],
  ['merge_request_blocked', ['Blocked by another merge request', 'blocked']],
  ['merge_time', ["Can't merge until the scheduled time", 'blocked']],
  ['status_checks_must_pass', ['External status checks must pass', 'blocked']],
  ['security_policy_pipeline_check', ['Security policy: pipelines must pass', 'blocked']],
  ['security_policy_violations', ['Security policies are not satisfied', 'blocked']],
  ['jira_association_missing', ['Needs a Jira issue in the title or description', 'blocked']],
  ['locked_paths', ['Locked paths must be unlocked', 'blocked']],
  ['locked_lfs_files', ['Locked LFS files must be unlocked', 'blocked']],
  ['title_regex', ["Title doesn't match the project's pattern", 'blocked']],
  ['no_conflicts', ['No conflicts', 'ok']],
]);

/**
 * The merge status line for a key from `mergeStatusKey` (§9.5). Plain text: the page escapes it, which matters for the
 * unknown-key line, because the key comes from the server. `not_open` is the override for a merged or closed merge request.
 */
export function mergeStatusLine(key: string, mr: GlMergeRequestDetail): { text: string; tone: Tone } {
  if (key === 'not_open') {
    // A merge is a good outcome (ok); a close is not (blocked).
    return mr.state === 'merged' ? { text: `Merged into ${mr.target_branch}`, tone: 'ok' } : { text: 'Closed without merging', tone: 'blocked' };
  }
  const known = MERGE_STATUS.get(key);
  if (known) return { text: known[0], tone: known[1] };
  return { text: `Unknown merge status (${key}) — check GitLab`, tone: 'blocked' };
}


/** Text from GitLab or from a server, as it goes into the page: escaped. A field that is missing reads as empty. */
const esc = (value: string | number | null | undefined): string => (value == null ? '' : escapeHtml(String(value)));

const clock = (ms: number): string => new Date(ms).toLocaleTimeString('en-GB');

/** "1 job", "2 jobs": the count with its noun. */
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * Inline SVG for the two toolbar icons (the webview has no codicon font and loads no file). Fixed markup, drawn on a 16 px grid
 * with `currentColor`, so the theme colours it and nothing in it comes from GitLab data. It is decoration: the control carries
 * the name. No `style` attribute (the CSP allows none) and nothing that references another resource.
 */
const icon = (paths: string): string =>
  `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;

/** A circular arrow. */
const REFRESH_ICON = icon('<path d="M13.25 8A5.25 5.25 0 1 1 11.71 4.29"/><path d="M11.71 1.5v2.79H8.92"/>');
/** An arrow leaving a box. */
const OPEN_ICON = icon('<path d="M6.75 3H3.75A.75.75 0 0 0 3 3.75v8.5c0 .41.34.75.75.75h8.5c.41 0 .75-.34.75-.75V9.25"/><path d="M9.5 2.75h3.75V6.5"/><path d="M13.25 2.75 7.5 8.5"/>');

/**
 * The Refresh icon button of the header. `busy` is a refresh in flight: the button is aria-disabled, named "Refreshing…", and
 * carries the `is-busy` marker the style sheet spins (not under reduced motion). `disabled` is the placeholder before the first
 * load: aria-disabled, still named "Refresh", and it does not spin. `data-action` is its stable key for the page script.
 */
function refreshIconButton(mode: 'idle' | 'busy' | 'disabled'): string {
  const label = mode === 'busy' ? 'Refreshing…' : 'Refresh';
  return (
    `<button type="button" class="icon-btn${mode === 'busy' ? ' is-busy' : ''}" data-action="refresh"${mode === 'idle' ? '' : ' aria-disabled="true"'} ` +
    `aria-label="${label}" title="${label}">${REFRESH_ICON}</button>`
  );
}

/**
 * The Open in GitLab link of the header, an icon. Without a URL it is a disabled placeholder, so the toolbar keeps its shape.
 * `data-action` is its stable key: the page script finds it again by that after the header is rebuilt, so focus stays on it.
 */
function openInGitLabIcon(href: string | undefined): string {
  const named = 'data-action="openInGitLab" aria-label="Open in GitLab" title="Open in GitLab"';
  return href === undefined
    ? `<a class="icon-btn" role="link" aria-disabled="true" ${named}>${OPEN_ICON}</a>`
    : `<a class="icon-btn" href="${escapeHtml(href)}" ${named}>${OPEN_ICON}</a>`;
}

/** The text buttons of the error panel and banner. Their "Refreshing…" state comes from the page script, from the busy marker. */
const REFRESH_BUTTON = '<button type="button" class="btn" data-action="refresh">Refresh</button>';

/** A text link out to GitLab, for the error panel. `href` has already passed accountHref. */
const openInGitLabButton = (href: string): string => `<a class="btn" href="${escapeHtml(href)}" data-action="openInGitLab">Open in GitLab</a>`;

/** `<name>` as a link when `href` survived accountHref, plain text when it did not. `html` is already escaped. */
const linkOrText = (href: string | undefined, html: string): string => (href === undefined ? html : `<a href="${escapeHtml(href)}">${html}</a>`);

/** Always a pair: the glyph is decoration and the word beside it says the same thing (§9.7). */
interface Glyph {
  char: string;
  tone: string;
}

/** The glyph table of §9.3. The colours are in the style sheet, by `g-<tone>`. */
function glyphOf(status: string, allowFailure = false): Glyph {
  switch (status) {
    case 'success':
      return { char: '✓', tone: 'passed' };
    case 'failed':
      return allowFailure ? { char: '!', tone: 'warning' } : { char: '✕', tone: 'failed' };
    case 'running':
      return { char: '●', tone: 'running' };
    case 'pending':
    case 'created':
    case 'preparing':
    case 'waiting_for_resource':
      return { char: '○', tone: 'waiting' };
    case 'scheduled':
      return { char: '○', tone: 'scheduled' };
    case 'manual':
      return { char: '▷', tone: 'manual' };
    case 'canceling':
    case 'canceled':
      return { char: '⊘', tone: 'muted' };
    case 'skipped':
      return { char: '–', tone: 'muted' };
    default:
      return { char: '○', tone: 'other' };
  }
}

const glyphHtml = (glyph: Glyph): string => `<span class="glyph g-${glyph.tone}" aria-hidden="true">${glyph.char}</span>`;

/** A section of the page: its own heading, which the page script can focus when the element that had focus is gone. */
const section = (name: string, heading: string, body: string): string => `<section data-section="${name}"><h2 tabindex="-1">${heading}</h2>${body}</section>`;

/** An inline line for a part that could not be loaded (§9.4). `message` can carry text from the server. */
const partError = (what: string, message: string): string => `<p class="inline-error"><span aria-hidden="true">⚠</span> Could not load ${what}: ${esc(message)}</p>`;

// Header and toolbar ------------------------------------------------------------------------------

function headerOf(state: OverviewState, detail: MergeRequestDetail): string {
  const { mr } = detail;
  const word = displayState(mr);
  const overline = detail.projectPath ? `${state.accountLabel} · ${detail.projectPath}` : state.accountLabel;

  const age = (iso: string): string => esc(timeAgo(iso, state.now));
  // A 2xx answer without an author (a deleted account is `null` on some instances) still renders; it just has no "By @…".
  const author: GlUser | null | undefined = mr.author;
  const by = typeof author?.username === 'string' && author.username !== '' ? `By @${esc(author.username)}` : '';
  let metaLine =
    `<span class="pill">${word}</span> ${[by, age(mr.created_at)].filter((part) => part !== '').join(' · ')} · <code>${esc(mr.source_branch)}</code> ` +
    `<span aria-hidden="true">→</span><span class="visually-hidden"> into </span> <code>${esc(mr.target_branch)}</code>`;
  if (word === 'merged' || word === 'closed') {
    const at = word === 'merged' ? mr.merged_at : mr.closed_at;
    metaLine += ` · ${word}${at ? ` ${age(at)}` : ''}`;
  }

  const updated = state.lastUpdated ?? detail.fetchedAt;
  return (
    '<div class="topline">' +
    `<p class="overline">${esc(overline)}</p>` +
    `<div class="toolbar">${refreshIconButton(state.refreshing ? 'busy' : 'idle')}${openInGitLabIcon(accountHref(mr.web_url, state.baseUrl))}</div>` +
    '</div>' +
    `<h1 tabindex="-1" data-loaded="true">!${esc(mr.iid)} ${esc(mr.title)}</h1>` +
    `<div class="metarow"><p class="meta">${metaLine}</p><span class="updated">Last updated ${esc(clock(updated))}</span></div>`
  );
}

/** The header before there is anything to show: the iid and, unless the load failed, a toolbar with both icon buttons disabled. */
function placeholderHeader(state: OverviewState, withToolbar: boolean): string {
  return (
    '<div class="topline">' +
    `<p class="overline">${esc(state.accountLabel)}</p>` +
    (withToolbar ? `<div class="toolbar">${refreshIconButton('disabled')}${openInGitLabIcon(undefined)}</div>` : '') +
    '</div>' +
    `<h1 tabindex="-1">!${esc(state.iid)}</h1>`
  );
}

// Errors: the panel (no data) and the banner (data kept) --------------------------------------------

/** What the panel says per cause (spec §9.4). Buttons: Update Token on `auth`, Refresh unless the account is gone. */
const ERROR_VIEW: Record<LoadErrorKind, { hint?: string; updateToken?: boolean; refresh?: boolean; openInGitLab?: boolean }> = {
  auth: { hint: 'Update the token, then refresh', updateToken: true, refresh: true },
  notFound: { hint: "The merge request may have been deleted, or this account can't see it", refresh: true, openInGitLab: true },
  network: { hint: 'Check your connection, then refresh', refresh: true },
  notJson: { hint: 'Open GitLab in your browser to check, then refresh', refresh: true, openInGitLab: true },
  other: { refresh: true },
  removed: {},
};

const UPDATE_TOKEN_BUTTON = '<button type="button" class="btn btn-primary" data-action="updateToken">Update Token</button>';

/**
 * The panel does not depend on `refreshing`: its HTML is the same while a retry runs, so the page keeps its alert node and a
 * screen reader does not hear it again. The retry shows as `aria-busy` on the wrapper (`stack`), and the page script turns the
 * panel's Refresh button into "Refreshing…" from that marker.
 */
function errorPanel(state: OverviewState, error: LoadError): string {
  const view = ERROR_VIEW[error.kind] ?? ERROR_VIEW.other;
  // Open in GitLab needs a URL that survives accountHref; without one there is nowhere to go, so the button is left out.
  const webHref = view.openInGitLab ? accountHref(state.webUrl ?? '', state.baseUrl) : undefined;
  const buttons = (view.updateToken ? UPDATE_TOKEN_BUTTON : '') + (view.refresh ? REFRESH_BUTTON : '') + (webHref === undefined ? '' : openInGitLabButton(webHref));
  return (
    '<section class="notice" role="alert" data-section="error">' +
    `<h2 tabindex="-1"><span aria-hidden="true">⚠</span> Could not load !${esc(state.iid)}</h2>` +
    `<p>[${esc(state.accountLabel)}] ${esc(error.message)}</p>` +
    (view.hint ? `<p class="hint">${esc(view.hint)}</p>` : '') +
    (buttons ? `<div class="actions">${buttons}</div>` : '') +
    '</section>'
  );
}

/**
 * A refresh that failed while data is on the page (§9.4). It depends on the message, the kind and the time of the data
 * only, never on `refreshing` or the clock: the page swaps a section only when its HTML changed, so an unchanged banner
 * is not announced again, and its Refresh button stays as it is while a retry runs (the toolbar shows "Refreshing…").
 */
function banner(state: OverviewState, detail: MergeRequestDetail, error: LoadError): string {
  const at = state.lastUpdated ?? detail.fetchedAt;
  return (
    '<div class="notice" role="alert" data-section="banner">' +
    `<p>Could not refresh: ${esc(error.message)} — showing data from ${esc(clock(at))}</p>` +
    `<div class="actions">${error.kind === 'auth' ? UPDATE_TOKEN_BUTTON : ''}${REFRESH_BUTTON}</div>` +
    '</div>'
  );
}

// Merge status and CI ---------------------------------------------------------------------------------

const TONE_GLYPH: Record<Tone, Glyph> = {
  ok: { char: '✓', tone: 'passed' },
  wait: { char: '○', tone: 'waiting' },
  blocked: { char: '!', tone: 'warning' },
};

const ACTION_LABELS: Record<MergeRequestAction, readonly [string, string]> = {
  approve: ['Approve', 'Approving…'],
  unapprove: ['Revoke Approval', 'Revoking…'],
  merge: ['Merge', 'Merging…'],
};

/** One action button. While any action runs, every one is aria-disabled; the running one says so. `data-action` keeps focus on it across swaps. */
function actionButton(state: OverviewState, action: MergeRequestAction, primary: boolean): string {
  const [label, busy] = ACTION_LABELS[action];
  const disabled = state.acting === undefined ? '' : ' aria-disabled="true"';
  return `<button type="button" class="btn${primary ? ' btn-primary' : ''}" data-action="${action}"${disabled}>${state.acting === action ? busy : label}</button>`;
}

/** What Merge will do with the branch and the commits: the merge request's own settings, which the merge does not override. */
function mergeNote(mr: GlMergeRequestDetail): string {
  const settings = mergeSettings(mr);
  return (
    `<p class="muted merge-note">Merges into <code>${esc(mr.target_branch)}</code>. ` +
    `${settings.deleteSourceBranch ? 'Deletes' : 'Keeps'} the source branch. ${settings.squash ? 'Squashes the commits.' : 'Keeps the commits as they are.'}</p>`
  );
}

/**
 * Approve or Revoke Approval, then Merge, under the merge status line. Nothing when no action is available.
 * Approve and Merge are primary, as on GitLab's page; Revoke Approval undoes something, so it stays secondary.
 */
function actionsOf(state: OverviewState, detail: MergeRequestDetail): string {
  const actions = availableActions(state);
  if (actions.size === 0) return '';
  const buttons = (['approve', 'unapprove', 'merge'] as const).filter((action) => actions.has(action)).map((action) => actionButton(state, action, action !== 'unapprove'));
  return `<div class="merge-actions">${buttons.join('')}</div>${actions.has('merge') ? mergeNote(detail.mr) : ''}`;
}

function statusSection(state: OverviewState, detail: MergeRequestDetail): string {
  const { mr } = detail;
  const line = mergeStatusLine(mergeStatusKey(mr), mr);
  return section('status', 'Merge status', `<p class="status">${glyphHtml(TONE_GLYPH[line.tone])} ${esc(line.text)}</p>${actionsOf(state, detail)}`);
}

/** The pipeline's duration, or the time since it started while it runs; empty when GitLab gave neither. */
function pipelineDuration(pipeline: GlPipelineDetail, now: number): string {
  if (typeof pipeline.duration === 'number' && pipeline.duration > 0) return formatDuration(pipeline.duration);
  if (isActive(pipeline.status) && pipeline.started_at) return formatDuration((now - Date.parse(pipeline.started_at)) / 1000);
  return '';
}

/**
 * "42 jobs — 39 passed, 2 failed, 1 allowed to fail, 1 manual": passed, failed, allowed to fail, running, pending, manual,
 * canceled, skipped, then the others by status name. "failed" counts only the jobs that are not allowed to fail.
 */
function countsLine(jobs: readonly GlJob[]): string {
  const counts = new Map<string, number>();
  let allowedToFail = 0;
  for (const job of jobs) {
    if (job.status === 'failed' && job.allow_failure) allowedToFail += 1;
    else counts.set(job.status, (counts.get(job.status) ?? 0) + 1);
  }
  const listed = (status: string): string[] => (counts.has(status) ? [`${counts.get(status)} ${statusText(status)}`] : []);
  const ordered = ['success', 'failed', 'allowed to fail', 'running', 'pending', 'manual', 'canceled', 'skipped'];
  const others = [...counts.keys()].filter((status) => !ordered.includes(status)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const parts = [
    ...listed('success'),
    ...listed('failed'),
    ...(allowedToFail > 0 ? [`${allowedToFail} allowed to fail`] : []),
    ...['running', 'pending', 'manual', 'canceled', 'skipped'].flatMap(listed),
    ...others.flatMap(listed),
  ];
  return `${plural(jobs.length, 'job', 'jobs')} — ${parts.join(', ')}`;
}

/** The time a running job has run, or the duration of one that finished; nothing for a job that has not started. */
function jobDuration(job: GlJob, now: number): string {
  if (job.status === 'running') return job.started_at ? formatDuration((now - Date.parse(job.started_at)) / 1000) : '';
  if (job.status === 'success' || job.status === 'failed' || job.status === 'canceled') return job.duration ? formatDuration(job.duration) : '';
  return '';
}

function jobRow(job: GlJob, now: number): string {
  const allowedToFail = job.status === 'failed' && job.allow_failure;
  const duration = jobDuration(job, now);
  // The accessible name is the content: name, status word, duration. The glyph is decoration.
  return (
    `<li><button type="button" class="job" data-job="${esc(job.id)}" title="Click to open the log">` +
    `${glyphHtml(glyphOf(job.status, job.allow_failure))} <span class="job-name">${esc(job.name)}</span> ` +
    `<span class="job-status">${allowedToFail ? 'allowed to fail' : esc(statusText(job.status))}</span>` +
    `${duration ? ` <span class="job-time">${esc(duration)}</span>` : ''}</button></li>`
  );
}

const byName = (a: GlJob, b: GlJob): number => a.name.localeCompare(b.name, undefined, { numeric: true });

/** Failed and running jobs first, then the rest by name with numeric collation (§9.3: deliberately not the tree's plain order). */
function inStageOrder(jobs: readonly GlJob[]): GlJob[] {
  const rank = (job: GlJob): number => (job.status === 'failed' || job.status === 'running' ? 0 : 1);
  return [...jobs].sort((a, b) => rank(a) - rank(b) || byName(a, b));
}

function stageHtml(name: string, jobs: readonly GlJob[], now: number): string {
  const status = aggregateStatus(jobs);
  const done = jobs.filter((job) => !isActive(job.status)).length;
  const count = isActive(status) ? `${done}/${plural(jobs.length, 'job', 'jobs')}` : plural(jobs.length, 'job', 'jobs');
  const closed = status === 'success' || status === 'skipped';
  return (
    `<details class="stage" data-stage="${esc(name)}"${closed ? '' : ' open'}>` +
    `<summary>${glyphHtml(glyphOf(status))} ${esc(name)} — ${esc(statusText(status))} · ${count}</summary>` +
    `<ul class="jobs">${inStageOrder(jobs)
      .map((job) => jobRow(job, now))
      .join('')}</ul></details>`
  );
}

function ciSection(state: OverviewState, detail: MergeRequestDetail): string {
  const { pipeline, jobs } = detail;
  if (!pipeline) return section('ci', 'CI', '<p class="muted">No pipeline for this merge request</p>');

  const link = linkOrText(accountHref(pipeline.web_url, state.baseUrl), `Pipeline #${esc(pipeline.iid)}`);
  const summary = [`${glyphHtml(glyphOf(pipeline.status))} ${esc(statusText(pipeline.status))}`, link, esc(pipelineDuration(pipeline, state.now)), esc(timeAgo(pipeline.created_at, state.now))];
  let body = `<p class="ci-summary">${summary.filter((part) => part !== '').join(' · ')}</p>`;

  if (detail.jobsError !== undefined) return section('ci', 'CI', body + partError('jobs', detail.jobsError));
  if (jobs.length === 0) return section('ci', 'CI', body);

  body += `<p class="counts">${esc(countsLine(jobs))}</p>`;
  // GitLab creates jobs stage by stage, so ordering by id recovers the stage order (as the tree does).
  const stages = new Map<string, GlJob[]>();
  for (const job of [...jobs].sort((a, b) => a.id - b.id)) {
    const list = stages.get(job.stage) ?? [];
    list.push(job);
    stages.set(job.stage, list);
  }
  for (const [name, stageJobs] of stages) body += stageHtml(name, stageJobs, state.now);
  return section('ci', 'CI', body);
}

// Description ---------------------------------------------------------------------------------------------

/**
 * Makes the sanitized description fit the page, without changing what it says. The input is the output of
 * `sanitizeDescription`, so its tags are only the allowed ones, balanced, with every `<` in text escaped, and a regex
 * can find them.
 * - A wide `<pre>` or `<table>` scrolls inside a focusable, labelled box (§9.3), so the page itself never scrolls sideways.
 *   Only the outermost one gets a box; a table inside a table is inside the outer box.
 * - A heading moves two levels down (h1 to h3, h5 and h6 to h6): the page has one h1, and each section heading is an h2 (§9.7).
 */
function fitDescription(sanitized: string): string {
  let depth = 0;
  return sanitized.replace(/<(\/?)(pre|table|h[1-6])\b[^>]*>/g, (tag, slash: string, name: string) => {
    if (name.startsWith('h')) return `<${slash}h${Math.min(Number(name.slice(1)) + 2, 6)}>`;
    if (slash === '') {
      depth += 1;
      return depth === 1 ? `<div class="scroll" role="group" tabindex="0" aria-label="${name === 'pre' ? 'Code block' : 'Table'}">${tag}` : tag;
    }
    if (depth === 0) return tag;
    depth -= 1;
    return depth === 0 ? `${tag}</div>` : tag;
  });
}

/** A text description: the markdown source, as it is. Wraps long lines instead of scrolling, because it is prose. */
const plainDescription = (text: string): string => `<pre class="plain">${escapeHtml(text)}</pre>`;

/** The id the Show More button points at. There is one description on the page. */
const DESCRIPTION_ID = 'mr-description';

function descriptionSection(state: OverviewState, mr: GlMergeRequestDetail): string {
  const html = typeof mr.description_html === 'string' ? mr.description_html : '';
  const text = typeof mr.description === 'string' ? mr.description : '';
  const tooLongHtml = html.trim() !== '' && tooBigToParse(html);

  let inner = '';
  let notice = '';
  if (html.trim() !== '' && !tooLongHtml) {
    const sanitized = sanitizeDescription(html, state.baseUrl);
    if (sanitized.trim() !== '') inner = fitDescription(sanitized);
  }
  if (inner === '' && text.trim() !== '') {
    // R13: the page shows the markdown source, cut to the limit, and says where the rest is.
    inner = plainDescription(text.slice(0, DESCRIPTION_LIMIT));
    if (tooLongHtml || text.length > DESCRIPTION_LIMIT) notice = tooLongLine(state, mr);
  } else if (inner === '' && tooLongHtml) {
    notice = tooLongLine(state, mr);
  }
  if (inner === '' && notice === '') return section('description', 'Description', '<p class="muted">No description</p>');

  // Taller than about 320 px is clamped by the page script, which shows the button; without the script the text is all there.
  const clamped =
    inner === ''
      ? ''
      : `<div id="${DESCRIPTION_ID}" class="description" data-clamp>${inner}</div>` +
        `<button type="button" class="btn" data-clamp-toggle aria-expanded="false" aria-controls="${DESCRIPTION_ID}" hidden>Show More</button>`;
  return section('description', 'Description', notice + clamped);
}

function tooLongLine(state: OverviewState, mr: GlMergeRequestDetail): string {
  return `<p>${linkOrText(accountHref(mr.web_url, state.baseUrl), 'Description too long — see it in GitLab')}</p>`;
}

// Commits and comments ---------------------------------------------------------------------------------

/** The merge request's own URL, with a path and a fragment added: `<web_url>/commits`, `<web_url>#notes`. Through accountHref, like every link built from GitLab data. */
function mergeRequestLink(state: OverviewState, mr: GlMergeRequestDetail, extra: { path?: string; hash?: string }): string | undefined {
  const href = accountHref(mr.web_url, state.baseUrl);
  if (href === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  url.search = '';
  url.hash = extra.hash ?? '';
  if (extra.path) url.pathname = `${url.pathname.replace(/\/+$/, '')}${extra.path}`;
  return accountHref(url.href, state.baseUrl);
}

/** The project's web URL, for a commit that came without one: the merge request's URL up to `/-/merge_requests/`, else the instance and the project path. */
function projectUrl(state: OverviewState, detail: MergeRequestDetail): string {
  const fromMergeRequest = /^(.+?)\/-\/merge_requests\/\d+/.exec(detail.mr.web_url)?.[1];
  if (fromMergeRequest) return fromMergeRequest;
  return `${state.baseUrl.replace(/\/+$/, '')}/${detail.projectPath}`;
}

function commitRow(state: OverviewState, detail: MergeRequestDetail, commit: GlCommit): string {
  const href =
    accountHref(commit.web_url ?? '', state.baseUrl) ??
    (typeof commit.id === 'string' ? accountHref(`${projectUrl(state, detail)}/-/commit/${encodeURIComponent(commit.id)}`, state.baseUrl) : undefined);
  const when = commit.authored_date ?? commit.created_at;
  const meta = [`<code class="sha">${esc(commit.short_id)}</code>`, esc(commit.author_name), esc(timeAgo(when, state.now))].filter((part) => part !== '');
  return `<li>${linkOrText(href, esc(commit.title))} <span class="muted">${meta.join(' · ')}</span></li>`;
}

function commitsSection(state: OverviewState, detail: MergeRequestDetail): string {
  if (detail.commitsError !== undefined) return section('commits', 'Commits', partError('commits', detail.commitsError));
  const count = detail.moreCommits ? `${detail.commits.length}+` : String(detail.commits.length);
  let rows = detail.commits.map((commit) => commitRow(state, detail, commit)).join('');
  if (detail.moreCommits) {
    rows += `<li>${linkOrText(mergeRequestLink(state, detail.mr, { path: '/commits' }), 'Showing the 20 most recent commits — see all in GitLab')}</li>`;
  }
  return section('commits', `Commits (${count})`, rows === '' ? '<p class="muted">No commits</p>' : `<ul class="commits">${rows}</ul>`);
}

/** The count and a link to the comments in GitLab: all there is when the comments were not loaded, or could not be. */
function commentsCountLine(state: OverviewState, mr: GlMergeRequestDetail): string {
  const notes = mr.user_notes_count;
  const link = (text: string): string => linkOrText(mergeRequestLink(state, mr, { hash: '#notes' }), text);
  if (typeof notes !== 'number') return `<p>${link('View comments in GitLab')}</p>`;
  if (notes === 0) return `<p>No comments · ${link('Comment in GitLab')}</p>`;
  return `<p>${plural(notes, 'comment', 'comments')} · ${link('View comments in GitLab')}</p>`;
}

/** A comment's text is shown as it was typed (markdown is not rendered), cut here; the rest is in GitLab. */
const NOTE_SHOWN_CHARS = 20_000;

/** The file a comment on the diff is about, when GitLab says. */
function notePath(note: GlNote): string | undefined {
  const position = note.position;
  if (typeof position !== 'object' || position === null) return undefined;
  const path = typeof position.new_path === 'string' && position.new_path !== '' ? position.new_path : position.old_path;
  return typeof path === 'string' && path !== '' ? path : undefined;
}

/** One comment: `@author · <time, linked to the comment in GitLab>`, a pill for an internal one, the file for a diff comment, then the text. */
function noteRow(state: OverviewState, mr: GlMergeRequestDetail, note: GlNote): string {
  const author = note.author;
  const who =
    typeof author === 'object' && author !== null && typeof author.username === 'string'
      ? `<span title="${esc(author.name)}">@${esc(author.username)}</span>`
      : '<span>Someone</span>';
  const href = Number.isSafeInteger(note.id) ? mergeRequestLink(state, mr, { hash: `#note_${note.id}` }) : undefined;
  const when = linkOrText(href, esc(timeAgo(note.created_at, state.now)) || 'comment');
  const internal = note.internal === true || note.confidential === true ? ' <span class="pill">internal</span>' : '';
  const path = notePath(note);
  const on = path === undefined ? '' : ` · on <code>${esc(path)}</code>`;
  const cut = note.body.length > NOTE_SHOWN_CHARS;
  const body = esc(note.body.slice(0, NOTE_SHOWN_CHARS)) + (cut ? '…' : '');
  const rest = cut ? `<p>${linkOrText(href, 'See the whole comment in GitLab')}</p>` : '';
  return `<li><div class="muted">${who} · ${when}${on}${internal}</div><div class="note-body">${body}</div>${rest}</li>`;
}

/** The comments, oldest of the most recent first, like GitLab's Activity with "Show comments only". */
function commentsSection(state: OverviewState, detail: MergeRequestDetail): string {
  const { mr, notes } = detail;
  const count = typeof mr.user_notes_count === 'number' ? ` (${mr.user_notes_count})` : '';
  if (detail.notesError !== undefined) return section('comments', `Comments${count}`, partError('comments', detail.notesError) + commentsCountLine(state, mr));
  if (notes === undefined) return section('comments', 'Comments', commentsCountLine(state, mr));
  if (notes.length === 0) return section('comments', `Comments${count}`, '<p class="muted">No comments</p>');
  const more = detail.moreNotes
    ? `<p>${linkOrText(mergeRequestLink(state, mr, { hash: '#notes' }), `Showing the ${NOTES_SHOWN} most recent comments — see all in GitLab`)}</p>`
    : '';
  return section('comments', `Comments${count}`, `${more}<ol class="notes">${notes.map((note) => noteRow(state, mr, note)).join('')}</ol>`);
}

/**
 * The box to add a comment, its own section so that new comments never rebuild it. It holds no text: the page script
 * keeps what was typed and puts it back after each update. `data-posted` tells the script when to empty it.
 */
function commentBoxSection(state: OverviewState): string {
  const busy = state.commenting === true;
  const posted = state.commentsPosted ?? 0;
  const box =
    `<textarea class="comment-box" data-comment data-posted="${posted}" aria-label="Comment" placeholder="Write a comment" rows="4" maxlength="${NOTE_BODY_LIMIT}"` +
    `${busy ? ' readonly' : ''}></textarea>`;
  const button = `<button type="button" class="btn btn-primary" data-action="comment"${busy ? ' data-busy aria-disabled="true"' : ''}>${busy ? 'Commenting…' : 'Comment'}</button>`;
  const hint = '<span class="muted">Markdown and quick actions work as in GitLab. Ctrl+Enter or Cmd+Enter posts.</span>';
  return `<section data-section="comment-box"><h2 tabindex="-1" class="visually-hidden">Add a comment</h2>${box}<div class="comment-actions">${button}${hint}</div></section>`;
}

// Sidebar ------------------------------------------------------------------------------------------------

const noneLine = '<p class="muted">None</p>';

/** `@username`, with the display name in `title`. A reviewer gets ✓ and a hidden "approved" only when their approval is known. */
function people(users: readonly GlUser[] | undefined, approvedIds?: ReadonlySet<number>): string {
  if (!Array.isArray(users) || users.length === 0) return noneLine;
  const items = users.map((user) => {
    const approved = approvedIds?.has(user.id) === true;
    const mark = approved ? ' <span class="glyph g-passed" aria-hidden="true">✓</span><span class="visually-hidden"> approved</span>' : '';
    return `<li><span title="${esc(user.name)}">@${esc(user.username)}</span>${mark}</li>`;
  });
  return `<ul class="plain">${items.join('')}</ul>`;
}

function labels(names: readonly string[] | undefined): string {
  const shown = Array.isArray(names) ? names.filter((name) => typeof name === 'string') : [];
  if (shown.length === 0) return noneLine;
  return `<ul class="plain labels">${shown.map((name) => `<li><span class="pill">${esc(name)}</span></li>`).join('')}</ul>`;
}

function milestone(state: OverviewState, mr: GlMergeRequestDetail): string {
  const { milestone: m } = mr;
  if (!m || typeof m.title !== 'string') return noneLine;
  return `<p>${linkOrText(m.web_url === undefined ? undefined : accountHref(m.web_url, state.baseUrl), esc(m.title))}</p>`;
}

function asideOf(state: OverviewState, detail: MergeRequestDetail): string {
  const { mr } = detail;
  const approvedIds = detail.approvedBy === undefined ? undefined : new Set(detail.approvedBy.map((user) => user.id));
  // GitLab's order: assignees first.
  return (
    section('assignees', 'Assignees', people(mr.assignees)) +
    section('reviewers', 'Reviewers', people(mr.reviewers, approvedIds)) +
    section('labels', 'Labels', labels(mr.labels)) +
    section('milestone', 'Milestone', milestone(state, mr))
  );
}

// renderSections --------------------------------------------------------------------------------------------

/**
 * What `Sections.main` is made of: one wrapper (`stack`) that holds only sections. While a refresh runs the wrapper carries
 * `aria-busy="true"`; it is a marker, and the page script puts the attribute on the shell's `<main>`, where §9.4 wants it.
 * Refreshing changes nothing else, so the page rebuilds no section for it.
 */
const stack = (busy: boolean, sections: string): string => `<div class="stack"${busy ? ' aria-busy="true"' : ''}>${sections}</div>`;

/** GitLab's order: the description, the pipeline, then what blocks or allows the merge, and the activity at the bottom with the box to comment. */
function mainOf(state: OverviewState, detail: MergeRequestDetail): string {
  const { mr } = detail;
  return stack(
    state.refreshing,
    descriptionSection(state, mr) +
      ciSection(state, detail) +
      statusSection(state, detail) +
      commitsSection(state, detail) +
      commentsSection(state, detail) +
      (canComment(state) ? commentBoxSection(state) : ''),
  );
}

/**
 * The sections of the overview for one state (§9.3, §9.4).
 * - Loaded: header and toolbar, the banner when the last refresh failed, main, aside.
 * - Not loaded: the iid with a loading line, or the error panel when the first load failed.
 * - The account removed: the panel, even when data had been loaded. There is nothing left to refresh.
 */
export function renderSections(state: OverviewState): Sections {
  const { detail, error } = state;
  // The tab keeps the merge request's title as long as it is known, also when the account is gone and the page shows the panel.
  const title = detail ? `!${detail.mr.iid} ${detail.mr.title}` : `!${state.iid}`;
  if (detail && error?.kind !== 'removed') {
    return {
      title,
      banner: error ? banner(state, detail, error) : '',
      header: headerOf(state, detail),
      main: mainOf(state, detail),
      aside: asideOf(state, detail),
    };
  }
  // The retry of a failed load is the wrapper's marker, never a change inside the panel. A removed account never retries.
  if (error) return { title, banner: '', header: placeholderHeader(state, false), main: stack(state.refreshing && error.kind !== 'removed', errorPanel(state, error)), aside: '' };
  return { title, banner: '', header: placeholderHeader(state, true), main: '<p class="muted" role="status">Loading merge request…</p>', aside: '' };
}
