// Unit tests for src/mrPage.ts (the merge request overview page) and src/pipelineStatus.ts.
// Plain Node: the page is built from strings, so the tests read the strings the way a reader or a browser would.
// Expected values come from the spec (docs/specs/merge-request-view.md §7.5, §8.1, §9.3, §9.4), not from the code under test.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GitLabError, NOTE_BODY_LIMIT, type GlCommit, type GlJob, type GlMergeRequestDetail, type GlNote, type GlPipelineDetail, type GlUser } from '../src/gitlab.ts';
import type { MergeRequestDetail } from '../src/mergeRequest.ts';
import { aggregateStatus, isActive, isTerminal, sourceLabel, statusText } from '../src/pipelineStatus.ts';
import sanitizeHtml from 'sanitize-html';
import {
  acceptMessage,
  accountHref,
  availableActions,
  canComment,
  escapeHtml,
  loadErrorFrom,
  mergeStatusLine,
  renderSections,
  renderShell,
  safeHref,
  sanitizeDescription,
  type AcceptedMessage,
  type LoadErrorKind,
  type MergeRequestAction,
  type OverviewState,
} from '../src/mrPage.ts';

// ---------------------------------------------------------------------------------------------
// Fixtures: made-up data only
// ---------------------------------------------------------------------------------------------

const BASE_URL = 'https://gitlab.example.com';
const MR_WEB_URL = `${BASE_URL}/acme/sub/api/-/merge_requests/510`;
const NOW = Date.parse('2026-12-02T12:00:00Z');

const JANE: GlUser = { id: 11, username: 'jane', name: 'Jane Doe', web_url: `${BASE_URL}/jane` };

function mr(over: Partial<GlMergeRequestDetail> = {}): GlMergeRequestDetail {
  return {
    id: 9510,
    iid: 510,
    project_id: 42,
    title: 'Fix retry button state',
    state: 'opened',
    author: JANE,
    source_branch: 'feature/retry-fix',
    target_branch: 'main',
    created_at: '2026-12-02T10:00:00Z',
    updated_at: '2026-12-02T10:30:00Z',
    web_url: MR_WEB_URL,
    ...over,
  };
}

function detail(mrOver: Partial<GlMergeRequestDetail> = {}, over: Partial<MergeRequestDetail> = {}): MergeRequestDetail {
  return { mr: mr(mrOver), projectPath: 'acme/sub/api', pipeline: undefined, jobs: [], commits: [], moreCommits: false, approvedBy: undefined, fetchedAt: NOW - 5_000, ...over };
}

function state(over: Partial<OverviewState> = {}): OverviewState {
  return { accountLabel: 'Acme GitLab', baseUrl: BASE_URL, iid: 510, detail: detail(), refreshing: false, lastUpdated: NOW - 5_000, now: NOW, ...over };
}

const loading = (over: Partial<OverviewState> = {}): OverviewState => state({ detail: undefined, lastUpdated: undefined, ...over });

/** The pipeline ran in a fork (project 99), not in the merge request's project 42. */
const PIPELINE: GlPipelineDetail = {
  id: 5001,
  iid: 1234,
  project_id: 99,
  sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
  ref: 'refs/merge-requests/510/head',
  status: 'failed',
  source: 'merge_request_event',
  created_at: '2026-12-02T09:20:00Z',
  updated_at: '2026-12-02T09:30:40Z',
  started_at: '2026-12-02T09:21:00Z',
  finished_at: '2026-12-02T09:30:40Z',
  duration: 580,
  web_url: `${BASE_URL}/acme/sub/api-fork/-/pipelines/5001`,
};

function job(id: number, name: string, stage: string, status: string, over: Partial<GlJob> = {}): GlJob {
  return {
    id,
    name,
    stage,
    status,
    ref: PIPELINE.ref,
    allow_failure: false,
    duration: 60,
    queued_duration: 1,
    created_at: '2026-12-02T09:20:00Z',
    started_at: '2026-12-02T09:21:00Z',
    finished_at: '2026-12-02T09:22:00Z',
    web_url: `${BASE_URL}/acme/sub/api-fork/-/jobs/${id}`,
    pipeline: { id: PIPELINE.id, project_id: 99, ref: PIPELINE.ref, status: 'failed' },
    ...over,
  };
}

/** n jobs of one status in one stage, ids from `firstId`. */
const jobsOf = (stage: string, status: string, n: number, firstId: number): GlJob[] => Array.from({ length: n }, (_, i) => job(firstId + i, `${stage}-${i + 1}`, stage, status));

/** The spec's sample (§9.3): 42 jobs, 39 passed, 2 failed, 1 manual. */
const JOBS_42: GlJob[] = [
  ...jobsOf('build', 'success', 12, 100),
  ...jobsOf('test', 'success', 22, 200),
  job(7001, 'e2e:chrome', 'test', 'failed', { duration: 182 }),
  job(7002, 'e2e:firefox', 'test', 'failed', { duration: 95 }),
  ...jobsOf('deploy', 'success', 5, 300),
  job(7003, 'deploy:prod', 'deploy', 'manual', { duration: null }),
];

const BOB: GlUser = { id: 12, username: 'bob', name: 'Bob Roe', web_url: `${BASE_URL}/bob` };
const AMY: GlUser = { id: 13, username: 'amy', name: 'Amy Poe', web_url: `${BASE_URL}/amy` };

const COMMIT_A: GlCommit = {
  id: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
  short_id: 'a1b2c3d4',
  title: 'Fix retry state',
  author_name: 'Jane Doe',
  authored_date: '2026-12-02T10:00:00Z',
  created_at: '2026-12-02T10:00:00Z',
  web_url: `${BASE_URL}/acme/sub/api/-/commit/a1b2c3d4e5f60718293a4b5c6d7e8f9012345678`,
};
const COMMIT_B: GlCommit = { ...COMMIT_A, id: 'b2c3d4e5f60718293a4b5c6d7e8f901234567890', short_id: 'b2c3d4e5', title: 'Add regression test', web_url: undefined };

/** A fully loaded merge request, in the shape the spec's sample uses: pipeline, 42 jobs, two commits, a reviewer who approved. */
const full = (mrOver: Partial<GlMergeRequestDetail> = {}, over: Partial<MergeRequestDetail> = {}): MergeRequestDetail =>
  detail(
    {
      references: { short: '!510', relative: '!510', full: 'acme/sub/api!510' },
      user_notes_count: 4,
      detailed_merge_status: 'ci_still_running',
      description: 'Retry no longer resets the button state.',
      description_html: '<p>Retry no longer resets the button state.</p>',
      reviewers: [BOB, AMY],
      assignees: [JANE],
      labels: ['bug', 'backend'],
      milestone: { id: 5, title: 'v1.4', web_url: `${BASE_URL}/acme/sub/api/-/milestones/5` },
      head_pipeline: PIPELINE,
      ...mrOver,
    },
    { pipeline: PIPELINE, jobs: JOBS_42, commits: [COMMIT_A, COMMIT_B], approvedBy: [BOB], ...over },
  );

const loaded = (over: Partial<OverviewState> = {}, mrOver: Partial<GlMergeRequestDetail> = {}, detailOver: Partial<MergeRequestDetail> = {}): OverviewState =>
  state({ detail: full(mrOver, detailOver), ...over });

// ---------------------------------------------------------------------------------------------
// A small reader for the strings
// ---------------------------------------------------------------------------------------------

const decode = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi, (_whole, entity: string) => {
    const e = entity.toLowerCase();
    if (e === 'amp') return '&';
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    const code = e.startsWith('#x') ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
    return String.fromCodePoint(code);
  });

const BLOCK = /<\/?(?:div|p|h[1-6]|header|main|aside|section|button|ul|ol|li|details|summary|pre|table|tr|td|th|blockquote|br|hr)\b[^>]*>/gi;
/** What a reader sees: block tags become spaces, inline tags vanish, entities are decoded, spaces collapse. */
const textOf = (html: string): string => decode(html.replace(BLOCK, ' ').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();

interface Control {
  tag: string;
  attrs: Record<string, string>;
  /** The visible text. Empty for an icon button. */
  text: string;
  /** The accessible name: `aria-label` when there is one, else the visible text. */
  name: string;
}

const attrsOf = (source: string): Record<string, string> =>
  Object.fromEntries([...source.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*"([^"]*)")?/g)].map((m) => [m[1], decode(m[2] ?? '')]));

const controlsOf = (html: string): Control[] =>
  [...html.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/gi)].map((m) => {
    const attrs = attrsOf(m[2]);
    const text = textOf(m[3]);
    return { tag: m[1], attrs, text, name: attrs['aria-label'] ?? text };
  });

/** The control with this accessible name: the text of a text button, the `aria-label` of an icon button. */
function control(html: string, name: string): Control {
  const found = controlsOf(html).find((c) => c.name === name);
  assert.ok(found, `no <a> or <button> named "${name}" in: ${textOf(html)}`);
  return found;
}

const PAGE_TAG_RE = /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>=`]+))?)*)\s*\/?>/g;
const PAGE_ATTR_RE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>=`]+)))?/g;

interface PageTag {
  name: string;
  attrs: Array<{ name: string; quoted: boolean }>;
}

/** Every well-formed tag in `html`, with its attribute names and whether each value is double-quoted. */
const pageTagsOf = (html: string): PageTag[] =>
  [...html.matchAll(PAGE_TAG_RE)].map((m) => ({
    name: m[1].toLowerCase(),
    attrs: [...(m[2] ?? '').matchAll(PAGE_ATTR_RE)].map((a) => ({ name: a[1].toLowerCase(), quoted: a[4] === undefined && a[3] === undefined })),
  }));

/** A tag the tokenizer cannot read is an injection until proven otherwise: nothing may be left after the well-formed tags go. */
function assertWellFormed(html: string, label: string): void {
  const rest = html.replace(PAGE_TAG_RE, '').replace(/<\/[a-zA-Z][a-zA-Z0-9-]*\s*>/g, '');
  assert.ok(!rest.includes('<'), `${label}: stray "<": ${rest.slice(Math.max(0, rest.indexOf('<') - 30), rest.indexOf('<') + 50)}`);
}

/** The meta line of the header, as text. */
const metaOf = (html: string): string => textOf(/<p class="meta">([\s\S]*?)<\/p>/.exec(html)?.[1] ?? '');

const shellParts = (nonce: string): { head: string; style: string; script: string; html: string } => {
  const html = renderShell(nonce);
  return {
    html,
    head: /<head\b[^>]*>([\s\S]*?)<\/head>/i.exec(html)?.[1] ?? '',
    style: /<style\b[^>]*>([\s\S]*?)<\/style>/i.exec(html)?.[1] ?? '',
    script: /<script\b[^>]*>([\s\S]*?)<\/script>/i.exec(html)?.[1] ?? '',
  };
};

/** Spec §8.1, exact. */
const csp = (nonce: string): string => `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src data:; base-uri 'none'; form-action 'none';`;

// ---------------------------------------------------------------------------------------------
// pipelineStatus.ts: the helpers moved out of status.ts keep their behaviour (R9)
// ---------------------------------------------------------------------------------------------

test('statusText names the known statuses and passes an unknown one through', () => {
  assert.equal(statusText('success'), 'passed');
  assert.equal(statusText('waiting_for_resource'), 'waiting for resource');
  assert.equal(statusText('manual'), 'manual');
  assert.equal(statusText('something_new'), 'something_new');
});

test('isActive and isTerminal split the statuses as before', () => {
  for (const s of ['created', 'waiting_for_resource', 'preparing', 'pending', 'running', 'canceling', 'scheduled']) assert.ok(isActive(s) && !isTerminal(s), s);
  for (const s of ['success', 'failed', 'canceled', 'skipped']) assert.ok(isTerminal(s) && !isActive(s), s);
  assert.ok(!isActive('manual') && !isTerminal('manual'));
});

test('aggregateStatus rolls jobs up the way the GitLab UI does', () => {
  const job = (status: string, allow_failure = false) => ({ status, allow_failure });
  assert.equal(aggregateStatus([job('success'), job('running')]), 'running');
  assert.equal(aggregateStatus([job('success'), job('failed')]), 'failed');
  assert.equal(aggregateStatus([job('success'), job('failed', true)]), 'success', 'a failure that is allowed does not fail the stage');
  assert.equal(aggregateStatus([job('success'), job('pending')]), 'pending');
  assert.equal(aggregateStatus([job('success'), job('scheduled')]), 'scheduled');
  assert.equal(aggregateStatus([job('success'), job('manual')]), 'manual');
  assert.equal(aggregateStatus([job('success'), job('canceled')]), 'canceled');
  assert.equal(aggregateStatus([job('skipped'), job('skipped')]), 'skipped');
  assert.equal(aggregateStatus([]), 'success');
});

test('sourceLabel labels the pipeline sources and hides a plain push', () => {
  assert.equal(sourceLabel('push'), undefined);
  assert.equal(sourceLabel(undefined), undefined);
  assert.equal(sourceLabel('merge_request_event'), 'MR');
  assert.equal(sourceLabel('parent_pipeline'), 'child');
  assert.equal(sourceLabel('chat'), 'chat', 'an unknown source is shown as it is');
});

// ---------------------------------------------------------------------------------------------
// escapeHtml
// ---------------------------------------------------------------------------------------------

test('escapeHtml encodes & < > " and \', and decoding gives the input back', () => {
  assert.equal(escapeHtml('plain text 123'), 'plain text 123');
  assert.equal(escapeHtml('a & b'), 'a &amp; b');
  assert.equal(escapeHtml('<b>x</b>'), '&lt;b&gt;x&lt;/b&gt;');
  assert.equal(escapeHtml('say "hi"'), 'say &quot;hi&quot;');
  assert.equal(escapeHtml('&amp;'), '&amp;amp;');
  for (const input of ['"><img src=x onerror=alert(1)>', "' onmouseover='alert(1)", 'a"b\'c<d>e&f']) {
    const out = escapeHtml(input);
    assert.ok(!/[<>"']/.test(out), out);
    assert.equal(decode(out), input);
  }
});

// ---------------------------------------------------------------------------------------------
// renderShell (§8.1)
// ---------------------------------------------------------------------------------------------

test('renderShell: the CSP meta is the first child of head and the policy is exact', () => {
  for (const nonce of ['Zm9vYmFyYmF6cXV4MTIzNA==', 'another-nonce']) {
    const { head } = shellParts(nonce);
    const first = /^\s*(<meta\b[^>]*>)/i.exec(head);
    assert.ok(first, 'a <meta> comes first in <head>');
    const attrs = attrsOf(first[1].replace(/^<meta/i, ''));
    assert.equal(attrs['http-equiv'].toLowerCase(), 'content-security-policy');
    assert.equal(attrs.content, csp(nonce));
  }
});

test('renderShell: one style and one script, both with the nonce, and nothing loads from outside', () => {
  const nonce = 'Zm9vYmFyYmF6cXV4MTIzNA==';
  const { html } = shellParts(nonce);
  const styles = [...html.matchAll(/<style\b([^>]*)>/gi)];
  const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)];
  assert.equal(styles.length, 1);
  assert.equal(scripts.length, 1);
  assert.equal(attrsOf(styles[0][1]).nonce, nonce);
  assert.equal(attrsOf(scripts[0][1]).nonce, nonce);
  assert.equal(attrsOf(scripts[0][1]).src, undefined, 'the script is inline');
  const markup = html.replace(/<style\b[\s\S]*?<\/style>/i, '').replace(/<script\b[\s\S]*?<\/script>/i, '');
  assert.ok(!/\son[a-z]+\s*=/i.test(markup), 'no inline event handler');
  assert.ok(!/<(?:link|iframe|img|object|embed|base|form)\b/i.test(markup), 'no element that loads or submits');
  assert.ok(!/(?:href|src|action)\s*=/i.test(markup), 'no URL in the markup');
  assert.ok(!/https?:\/\//i.test(markup));
});

test('renderShell refuses a nonce that could break out of the policy or the attribute', () => {
  for (const bad of ['', 'a b', "x'; script-src *", 'x"onload="1', 'x;y', 'x\ny', '<b>']) assert.throws(() => renderShell(bad), RangeError, JSON.stringify(bad));
});

test('renderShell: language, title, landmarks for the four sections, a polite status region and no heading of its own', () => {
  const { html } = shellParts('n0nce');
  assert.match(html, /<html\b[^>]*\blang="en"/i);
  assert.match(html, /<title>[^<]+<\/title>/i);
  assert.ok(!/<h1\b/i.test(html), 'the sections bring the <h1>');
  assert.match(html, /<header\b[^>]*\bid="mr-header"/);
  assert.match(html, /<main\b[^>]*\bid="mr-main"/);
  assert.match(html, /<aside\b[^>]*\bid="mr-aside"[^>]*\baria-label="Merge request details"|<aside\b[^>]*\baria-label="Merge request details"[^>]*\bid="mr-aside"/);
  assert.match(html, /<div\b[^>]*\bid="mr-banner"/);
  assert.match(html, /<div\b[^>]*\bid="mr-announce"[^>]*\brole="status"|<div\b[^>]*\brole="status"[^>]*\bid="mr-announce"/);
  // DOM order is tab order: header, main (the banner above its sections, then the live region), aside (§9.3). No CSS reordering.
  const at = ['id="mr-header"', 'id="mr-main"', 'id="mr-banner"', 'id="mr-content"', 'id="mr-announce"', 'id="mr-aside"'].map((needle) => html.indexOf(needle));
  assert.deepEqual([...at].sort((a, b) => a - b), at);
  assert.ok(at.every((i) => i > 0));
});

test('renderShell (F6): the banner and the live region are inside <main>, so no content sits outside a landmark; nothing says busy before the first update', () => {
  const { html } = shellParts('n0nce');
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html)?.[1] ?? '';
  for (const id of ['mr-banner', 'mr-content', 'mr-announce']) assert.ok(main.includes(`id="${id}"`), `${id} is in <main>`);
  const body = html.slice(html.search(/<body\b/i)).replace(/<script\b[\s\S]*?<\/script>/i, '');
  const outside = body.replace(/<header\b[\s\S]*?<\/header>/i, '').replace(/<main\b[\s\S]*?<\/main>/i, '').replace(/<aside\b[\s\S]*?<\/aside>/i, '');
  assert.ok(!/id="mr-(?:banner|announce|content)"/.test(outside), 'no banner or live region outside the landmarks');
  assert.ok(!/aria-busy/.test(html.replace(/<script\b[\s\S]*?<\/script>/i, '')), 'the script sets aria-busy on <main>; the shell does not');
});

test('renderShell: the CSS uses only --vscode-* colours and has no URL', () => {
  const { style } = shellParts('n0nce');
  assert.ok(style.length > 0);
  assert.ok(!/url\s*\(|@import|https?:\/\//i.test(style), 'no URL in the CSS');
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i.test(style), 'no hard-coded colour');
  for (const variable of ['--vscode-editor-background', '--vscode-focusBorder', '--vscode-badge-background', '--vscode-descriptionForeground', '--vscode-widget-border', '--vscode-contrastBorder', '--vscode-textLink-foreground', '--vscode-button-secondaryBackground', '--vscode-inputValidation-warningBorder']) {
    assert.ok(style.includes(variable), variable);
  }
  assert.match(style, /min-width:\s*720px/, 'two columns from 720 px');
  assert.match(style, /260px/, 'the sidebar is 260 px wide');
});

test('renderShell: the script speaks only ready, refresh, openJobLog, updateToken, approve, unapprove, merge and comment, and builds selectors with CSS.escape', () => {
  const { script } = shellParts('n0nce');
  assert.ok(script.length > 0);
  for (const type of ['ready', 'refresh', 'openJobLog', 'updateToken', 'approve', 'unapprove', 'merge', 'comment']) assert.ok(script.includes(`'${type}'`), type);
  const sent = [...script.matchAll(/\btype\s*:\s*'([A-Za-z]+)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(sent)].sort(), ['approve', 'comment', 'merge', 'openJobLog', 'ready', 'refresh', 'unapprove', 'updateToken']);
  assert.equal((script.match(/postMessage\(/g) ?? []).length, sent.length, 'every message has a literal type: none is copied from the page');
  assert.ok(script.includes("'update'"), 'it listens for update');
  assert.ok(script.includes('CSS.escape'));
  assert.ok(script.includes('textContent') && /document\.title\s*=/.test(script), 'title and announce are set as text');
  assert.ok(!/postMessage\([^)]*\b(?:url|href|command|token|uri)\b/i.test(script), 'no message carries a URL, a command or a token');
  assert.ok(!/\beval\s*\(|new\s+Function\b|document\.write|window\.open|location\s*\.\s*(?:href|assign|replace)|\bfetch\s*\(|XMLHttpRequest|WebSocket|importScripts/.test(script), 'the script reaches nowhere');
  assert.ok(!script.includes('</script'), 'cannot end its own element');
  // Sections arrive from the extension as strings: they are set with innerHTML, so the page must never build them from messages it did not validate.
  assert.match(script, /typeof\s+\w+(?:\.\w+)*\s*===\s*'string'/, 'section values are checked to be strings');
});

test('renderShell (F4): a link that looks like a button keeps its button colours on hover, primary after secondary', () => {
  const { style } = shellParts('n0nce');
  const secondary = style.search(/a\.btn,\s*a\.btn:hover\s*\{[^}]*color:\s*var\(--vscode-button-secondaryForeground\)/);
  const primary = style.search(/a\.btn-primary,\s*a\.btn-primary:hover\s*\{[^}]*color:\s*var\(--vscode-button-foreground\)/);
  assert.ok(secondary >= 0, 'a.btn, a.btn:hover use the secondary button foreground');
  assert.ok(primary > secondary, 'a.btn-primary comes later, so it wins over a.btn:hover');
});

test('renderShell: a secondary button has an outline from its own text colour, so it stands out from the page; a primary one does not', () => {
  const { style } = shellParts('n0nce');
  assert.match(style, /\.btn \{[^}]*border: 1px solid var\(--vscode-contrastBorder, color-mix\(in srgb, var\(--vscode-button-secondaryForeground\) 35%, transparent\)\)/);
  assert.match(style, /\.btn-primary \{[^}]*border-color: var\(--vscode-contrastBorder, var\(--vscode-button-border, transparent\)\)/);
});

test('renderShell (F9): a heading focused by script draws no outline box', () => {
  const { style } = shellParts('n0nce');
  assert.match(style, /h1\[tabindex="-1"\]:focus-visible\s*\{[^}]*outline:\s*none/);
});

test('script (F2, F3): a focused control is found again by a stable key, and a section is swapped only when its own HTML changed', () => {
  const { script } = shellParts('n0nce');
  // Keys: data-job, data-action (buttons and the Open in GitLab link), the stage summary, the Show More button, the comment box, and a link by its href in its section.
  for (const needle of ["'data-job'", "'data-action'", "'data-clamp-toggle'", "'data-comment'", 'data-stage', "sel('href'"]) assert.ok(script.includes(needle), needle);
  // Per section: the sections of main and aside are kept when their HTML is unchanged (outerHTML of the new node against the last one swapped in).
  for (const needle of ['data-section', 'outerHTML', 'replaceChild']) assert.ok(script.includes(needle), needle);
  // The nodes come from an inert <template>, so nothing in them runs or loads while they are compared.
  assert.ok(script.includes("createElement('template')"));
});

test('script (F5): scroll, open stages, Show More and the comment being written are saved with vscode.setState and restored from getState', () => {
  const { script } = shellParts('n0nce');
  assert.ok(script.includes('vscode.getState()'), 'reads the saved state once');
  assert.ok(script.includes('vscode.setState('), 'saves it');
  for (const key of ['scrollY', 'stages', 'expanded', 'draft', 'postedSeen']) assert.ok(script.includes(key), key);
  assert.match(script, /addEventListener\('toggle'/, 'a stage opened or closed by the user is saved');
  assert.match(script, /addEventListener\('scroll'/, 'scroll is saved (debounced)');
  assert.ok(script.includes('setTimeout'), 'scroll is debounced');
  const sent = [...script.matchAll(/\btype\s*:\s*'([A-Za-z]+)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(sent)].sort(), ['approve', 'comment', 'merge', 'openJobLog', 'ready', 'refresh', 'unapprove', 'updateToken'], 'saving state sends no message');
});

test('script (F6): when the focused control goes away and its section has no heading, focus falls to the header Refresh button, else the h1', () => {
  const { script } = shellParts('n0nce');
  assert.ok(script.includes('[data-action="refresh"]'), 'the fallback is the header Refresh button');
  assert.match(script, /fallbackFocus/);
});

test('script (F10, F12): <main> gets aria-busy from the marker in the update, and the error panel button shows "Refreshing…" without the panel being rebuilt', () => {
  const { script } = shellParts('n0nce');
  assert.match(script, /getElementById\('mr-main'\)/, 'the <main> element itself');
  assert.match(script, /setAttribute\('aria-busy',\s*'true'\)/);
  assert.match(script, /removeAttribute\('aria-busy'\)/);
  assert.ok(script.includes('[aria-busy="true"]'), 'the marker in the update is read');
  assert.ok(script.includes('[data-section="error"] [data-action="refresh"]'), 'only the panel button is flipped by the script');
  assert.ok(script.includes('Refreshing…'));
});

// ---------------------------------------------------------------------------------------------
// renderSections: header and toolbar (§9.3)
// ---------------------------------------------------------------------------------------------

test('renderSections: the header shows !<iid> and the title, the overline, the state pill and the meta line', () => {
  const s = renderSections(state());
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(s.header);
  assert.ok(h1, 'an <h1>');
  assert.equal(textOf(h1[1]), '!510 Fix retry button state');
  assert.match(s.header, /<h1\b[^>]*\btabindex="-1"/, 'focusable by script');
  assert.equal((s.header.match(/<h1\b/g) ?? []).length, 1, 'one h1');
  const text = textOf(s.header);
  assert.ok(text.includes('Acme GitLab · acme/sub/api'), text);
  assert.match(s.header, /<[a-z]+\b[^>]*>open<\/[a-z]+>/, 'the pill reads "open"');
  assert.match(text, /By @jane · 2h ago · feature\/retry-fix\s*→\s*(?:into\s*)?main/);
  assert.match(s.header, /<code>feature\/retry-fix<\/code>/);
  assert.match(s.header, /<code>main<\/code>/);
  assert.match(s.header, /aria-hidden="true">→</, 'the arrow is aria-hidden');
  assert.match(s.header, /visually-hidden">\s*into\s*</, 'and followed by a hidden "into"');
  assert.equal(s.title, '!510 Fix retry button state');
  assert.equal(s.banner, '');
});

test('renderSections: state pill and meta line for draft, merged and closed', () => {
  const draft = renderSections(state({ detail: detail({ draft: true }) }));
  assert.match(draft.header, />draft<\//);
  assert.ok(!/>open<\//.test(draft.header));
  const wip = renderSections(state({ detail: detail({ work_in_progress: true }) }));
  assert.match(wip.header, />draft<\//, 'the older field counts too');
  const locked = renderSections(state({ detail: detail({ state: 'locked' }) }));
  assert.match(locked.header, />open<\//, 'locked is shown as open');

  const merged = renderSections(state({ detail: detail({ state: 'merged', merged_at: '2026-12-02T09:00:00Z' }) }));
  assert.match(merged.header, />merged<\//);
  assert.match(textOf(merged.header), /By @jane · 2h ago · feature\/retry-fix\s*→\s*(?:into\s*)?main · merged 3h ago/);
  const closed = renderSections(state({ detail: detail({ state: 'closed', closed_at: '2026-12-02T11:00:00Z' }) }));
  assert.match(closed.header, />closed<\//);
  assert.match(textOf(closed.header), /· closed 1h ago/);
  const noDate = renderSections(state({ detail: detail({ state: 'merged', merged_at: null }) }));
  assert.ok(metaOf(noDate.header).endsWith('main · merged'), `no invented time when GitLab sent none: ${metaOf(noDate.header)}`);
});

test('renderSections (F24): a merge request without an author still renders: the meta line leaves out "By @…" and nothing throws', () => {
  for (const author of [undefined, null, {}] as unknown as GlUser[]) {
    const detailWithout = detail({ author });
    const s = renderSections(state({ detail: detailWithout }));
    assert.match(textOf(s.header), /!510 Fix retry button state/);
    assert.ok(!/By @/.test(textOf(s.header)), textOf(s.header));
    assert.match(metaOf(s.header), /^open 2h ago · feature\/retry-fix\s*→\s*(?:into\s*)?main$/, metaOf(s.header));
    const full = renderSections(state({ detail: full0(author) }));
    assert.ok(!/By @/.test(textOf(full.header)));
    assert.ok(textOf(full.main).length > 0 && textOf(full.aside).length > 0, 'the rest renders');
  }
  // With an author nothing changed.
  assert.match(metaOf(renderSections(state()).header), /^open By @jane · 2h ago · feature\/retry-fix/);
  function full0(author: GlUser): MergeRequestDetail {
    return { ...detail({ author }), jobs: [], commits: [], moreCommits: false };
  }
});

test('renderSections: the overline is only the account while the project is unknown', () => {
  const s = renderSections(loading());
  assert.ok(textOf(s.header).startsWith('Acme GitLab'));
  assert.ok(!textOf(s.header).includes('·'));
});

test('renderSections: a title with markup renders as text, in the header and the plain-text title', () => {
  const s = renderSections(state({ detail: detail({ title: '<b>x</b> & "y"' }) }));
  assert.ok(s.header.includes('&lt;b&gt;x&lt;/b&gt; &amp; &quot;y&quot;'), s.header);
  assert.ok(!/<b>/.test(s.header));
  assert.equal(s.title, '!510 <b>x</b> & "y"', 'Sections.title is plain text: the page sets it with document.title');
});

test('renderSections: hostile account label, project, author and branch names are escaped in text and attributes', () => {
  const evil = '"><img src=x onerror=alert(1)>';
  const s = renderSections(
    state({
      accountLabel: evil,
      detail: detail({ author: { ...JANE, username: evil }, source_branch: evil, target_branch: `'${evil}` }, { projectPath: `acme/${evil}` }),
    }),
  );
  const all = [s.banner, s.header, s.main, s.aside].join('\n');
  assert.ok(!/<img\b/i.test(all), all);
  assert.ok(!all.includes(evil));
  assert.ok(textOf(s.header).includes(evil), 'the text is still there, as text');
});

test('renderSections: the header still shows the last-updated time, and the buttons Refresh and Open in GitLab by their accessible names', () => {
  const s = renderSections(state());
  assert.match(textOf(s.header), /Last updated \d{2}:\d{2}:\d{2}/);
  assert.ok(textOf(s.header).includes(`Last updated ${new Date(NOW - 5_000).toLocaleTimeString('en-GB')}`));
  const refresh = control(s.header, 'Refresh');
  assert.equal(refresh.tag, 'button');
  assert.equal(refresh.attrs.type, 'button');
  assert.equal(refresh.attrs['data-action'], 'refresh');
  assert.equal(refresh.attrs['aria-disabled'], undefined);
  const open = control(s.header, 'Open in GitLab');
  assert.equal(open.tag, 'a', 'a link out to GitLab is an <a>');
  assert.equal(open.attrs.href, MR_WEB_URL);
});

test('renderSections: Open in GitLab goes through safeHref, so a hostile web_url gives no href', () => {
  for (const web_url of ['javascript:alert(1)', 'vscode://danglebz.gitlab-pipelines-multi-instance/mr?url=x', 'command:workbench.action.reloadWindow', '//evil.example/x']) {
    const s = renderSections(state({ detail: detail({ web_url }) }));
    const open = control(s.header, 'Open in GitLab');
    assert.equal(open.attrs.href, undefined, web_url);
    assert.equal(open.attrs['aria-disabled'], 'true', web_url);
  }
});

test('renderSections (F2): every control in the header and the banner has a data-action the page script finds it by, Open in GitLab included', () => {
  const s = renderSections(loaded({ error: { kind: 'auth', message: 'x' } }));
  assert.deepEqual(controlsOf(s.header).map((c) => [c.name, c.attrs['data-action']]), [['Refresh', 'refresh'], ['Open in GitLab', 'openInGitLab']]);
  assert.deepEqual(controlsOf(s.banner).map((c) => [c.text, c.attrs['data-action']]), [['Update Token', 'updateToken'], ['Refresh', 'refresh']]);
  assert.equal(control(renderSections(loaded({}, { web_url: 'javascript:x' })).header, 'Open in GitLab').attrs['data-action'], 'openInGitLab', 'the disabled placeholder too');
  assert.equal(control(renderSections(loading()).header, 'Open in GitLab').attrs['data-action'], 'openInGitLab');
  const panel = renderSections(loading({ webUrl: MR_WEB_URL, error: { kind: 'notFound', message: 'x' } }));
  assert.equal(control(panel.main, 'Open in GitLab').attrs['data-action'], 'openInGitLab');
});

test('renderSections (F2, F3): main is one wrapper holding only sections, aside holds only sections, and every control in them sits in a section', () => {
  const s = renderSections(loaded({}, { description_html: '<p>See <a href="/acme/api/-/issues/1">issue 1</a></p>' }));
  const sections = /<section\b[^>]*\bdata-section="[a-z]+"[^>]*>[\s\S]*?<\/section>/g;
  const inner = /^<div class="stack">([\s\S]*)<\/div>$/.exec(s.main)?.[1];
  assert.ok(inner !== undefined, 'main is <div class="stack">…</div>');
  assert.equal(inner.replace(sections, ''), '', 'nothing in the wrapper but sections');
  assert.equal(s.aside.replace(sections, ''), '', 'nothing in the aside but sections');
  assert.ok(controlsOf(s.main).length > 0 && controlsOf(s.aside).length > 0, 'there are controls to find again, in main and in the milestone link of the aside');
  assert.ok(sectionOf(s.main, 'description').includes('issue 1'), 'a description link is inside its section, so the script can key it by section and href');
  const panel = renderSections(loading({ error: { kind: 'other', message: 'x' } }));
  assert.match(panel.main, /^<div class="stack"><section\b[^>]*data-section="error"[\s\S]*<\/section><\/div>$/, 'the panel is a section in the same wrapper');
});

test('renderSections: while refreshing the Refresh icon is named "Refreshing…" and is aria-disabled, with the content kept', () => {
  const s = renderSections(state({ refreshing: true }));
  const refreshing = control(s.header, 'Refreshing…');
  assert.equal(refreshing.tag, 'button');
  assert.equal(refreshing.attrs['aria-disabled'], 'true');
  assert.equal(refreshing.attrs['data-action'], 'refresh');
  assert.equal(refreshing.attrs.title, 'Refreshing…');
  assert.ok(!controlsOf(s.header).some((c) => c.name === 'Refresh'));
  assert.ok(textOf(s.header).includes('!510 Fix retry button state'), 'the header stays');
});

// ---------------------------------------------------------------------------------------------
// renderSections: the icon toolbar and the last-updated time (user request 2026-12-02; spec §9.3 "Toolbar", DESIGN.md)
// ---------------------------------------------------------------------------------------------

/** Where `needle` starts in `html`; fails the test when it is not there. */
function at(html: string, needle: string): number {
  const index = html.indexOf(needle);
  assert.ok(index >= 0, `${needle} is not in: ${html.slice(0, 300)}`);
  return index;
}

/** The first row of the header: the overline and the toolbar. DOM order is topline, h1, metarow. */
const toplineOf = (header: string): string => header.slice(at(header, '<div class="topline">'), at(header, '<h1'));
/** The meta row: the meta line and the time of the last update. */
const metarowOf = (header: string): string => header.slice(at(header, '<div class="metarow">'));
const svgsOf = (html: string): string[] => html.match(/<svg\b[\s\S]*?<\/svg>/g) ?? [];

test('renderSections (toolbar): Refresh and Open in GitLab are the right end of the first row, after the overline, and not in the meta row', () => {
  const s = renderSections(loaded({}));
  const top = toplineOf(s.header);
  assert.match(s.header, /^<div class="topline"><p class="overline">[^<]*<\/p><div class="toolbar">(?:(?!<div)[\s\S])*<\/div><\/div><h1\b/, 'one row: the overline, then the toolbar inside the same row, then the title');
  assert.ok(at(top, '<p class="overline">') < at(top, '<div class="toolbar">'), 'the toolbar follows the overline in the same row');
  assert.equal(textOf(top), 'Acme GitLab · acme/sub/api', 'the row reads the overline and nothing else: the controls are icons');
  assert.deepEqual(controlsOf(top).map((c) => [c.tag, c.name, c.attrs['data-action']]), [['button', 'Refresh', 'refresh'], ['a', 'Open in GitLab', 'openInGitLab']]);
  const toolbar = top.slice(at(top, '<div class="toolbar">'));
  assert.deepEqual(controlsOf(toolbar).map((c) => c.name), ['Refresh', 'Open in GitLab'], 'both controls are inside the toolbar, which is the last thing in the row');
  assert.deepEqual(controlsOf(metarowOf(s.header)), [], 'no control in the meta row');
  assert.ok(!/Last updated/.test(top), 'the time is not in the first row');
  assert.ok(at(s.header, '<div class="topline">') < at(s.header, '<h1') && at(s.header, '<h1') < at(s.header, '<div class="metarow">'), 'DOM (and tab) order: first row, title, meta row');
});

test('renderSections (toolbar): "Last updated HH:MM:SS" is the last item of the meta row, after the pill, author and branches', () => {
  const clock = new Date(NOW - 5_000).toLocaleTimeString('en-GB');
  const row = metarowOf(renderSections(state()).header);
  assert.match(textOf(row), /^open By @jane · 2h ago · feature\/retry-fix\s*→\s*(?:into\s*)?main Last updated \d{2}:\d{2}:\d{2}$/, textOf(row));
  assert.ok(textOf(row).endsWith(`Last updated ${clock}`));
  assert.ok(at(row, '<p class="meta">') < at(row, 'class="updated"'), 'the time follows the meta line');
  assert.match(row, /<span class="updated">Last updated \d{2}:\d{2}:\d{2}<\/span><\/div>$/, 'and ends the row');
  // The time of the last load, not the time the data was fetched; the merged and closed suffixes stay in the meta line.
  const merged = metarowOf(renderSections(state({ detail: detail({ state: 'merged', merged_at: '2026-12-02T09:00:00Z' }), lastUpdated: NOW - 60_000 })).header);
  assert.ok(textOf(merged).endsWith(`· merged 3h ago Last updated ${new Date(NOW - 60_000).toLocaleTimeString('en-GB')}`), textOf(merged));
  assert.equal(metaOf(renderSections(state()).header).includes('Last updated'), false, 'the meta line itself keeps its text');
  assert.equal(renderSections(loading()).header.includes('Last updated'), false, 'nothing is loaded, so there is no time');
});

test('renderSections (toolbar): each button is an icon: aria-label and title are the name, no visible text, one inline svg that is decoration', () => {
  const s = renderSections(state());
  for (const [name, tag] of [['Refresh', 'button'], ['Open in GitLab', 'a']] as const) {
    const c = control(s.header, name);
    assert.equal(c.tag, tag, name);
    assert.equal(c.attrs['aria-label'], name, `${name}: aria-label`);
    assert.equal(c.attrs.title, name, `${name}: title`);
    assert.equal(c.text, '', `${name}: an icon button has no visible text`);
    assert.match(c.attrs.class, /(?:^|\s)icon-btn(?:\s|$)/, name);
    assert.ok(!/(?:^|\s)btn(?:\s|$)/.test(c.attrs.class), `${name}: not a text button`);
  }
  const icons = svgsOf(toplineOf(s.header));
  assert.equal(icons.length, 2, 'one svg per button');
  assert.notEqual(icons[0], icons[1], 'two different drawings');
  for (const icon of icons) {
    assert.match(icon, /^<svg\b[^>]*\baria-hidden="true"/, 'decoration: the name is on the control');
    assert.match(icon, /\bfocusable="false"/);
    assert.match(icon, /\bviewBox="0 0 16 16"/);
    assert.match(icon, /\bstroke="currentColor"/, 'drawn with currentColor, so the theme colours it');
    const paint = [...icon.matchAll(/\b(?:fill|stroke)="([^"]*)"/g)].map((m) => m[1]);
    assert.ok(paint.length > 0 && paint.every((v) => v === 'none' || v === 'currentColor'), `no colour of its own: ${paint.join(', ')}`);
    assert.ok(!/\bstyle\s*=|<style|<title|<desc|<text|<image|<use|<foreignObject|<script|\bhref\s*=|\bon[a-z]+\s*=|url\s*\(|https?:/i.test(icon), 'no style attribute (the CSP has no inline styles), no title, no reference, no handler');
  }
  const open = control(s.header, 'Open in GitLab');
  assert.equal(open.attrs.href, MR_WEB_URL, 'the link is built with accountHref, as before');
  assert.deepEqual(hrefsOf(toplineOf(s.header)), [MR_WEB_URL], 'the only href in the row');
});

test('renderSections (toolbar): the icons are fixed markup: hostile data changes nothing in them, and the page gets no other svg', () => {
  const plain = svgsOf(renderSections(state()).header);
  const evil = '"><svg onload=alert(1)><path d="M0 0"/></svg>';
  const st = loaded({ accountLabel: evil }, { title: evil, source_branch: evil, description_html: `<p>x</p>${evil}`, description: evil, labels: [evil] }, { projectPath: `acme/${evil}` });
  const page = allOf(renderSections(st));
  assert.deepEqual(svgsOf(page), plain, 'exactly the two header icons');
  assert.ok(!/<svg\b[^>]*onload/i.test(page));
  const panel = allOf(renderSections(loading({ error: { kind: 'notFound', message: evil }, webUrl: MR_WEB_URL })));
  assert.deepEqual(svgsOf(panel), [], 'the panel and its text buttons have no icon, and the failed first load has no toolbar');
});

test('renderSections (toolbar): busy marks only the Refresh icon (aria-disabled, "Refreshing…", a spin marker); idle and the disabled placeholder do not spin', () => {
  const idle = renderSections(state()).header;
  const busy = renderSections(state({ refreshing: true })).header;
  const refreshing = control(busy, 'Refreshing…');
  assert.equal(refreshing.attrs['aria-label'], 'Refreshing…');
  assert.equal(refreshing.attrs.title, 'Refreshing…');
  assert.equal(refreshing.attrs['aria-disabled'], 'true');
  assert.equal(refreshing.attrs['data-action'], 'refresh', 'the focus key survives, so focus stays on the button when the header is rebuilt');
  assert.match(refreshing.attrs.class, /(?:^|\s)is-busy(?:\s|$)/, 'the marker the CSS spins');
  const open = control(busy, 'Open in GitLab');
  assert.equal(open.attrs['aria-disabled'], undefined, 'Open in GitLab stays usable while refreshing');
  assert.equal(open.attrs.href, MR_WEB_URL);
  assert.ok(!/is-busy/.test(open.attrs.class));
  assert.equal(svgsOf(busy).length, 2, 'the icon stays the same drawing');
  const idleRefresh = control(idle, 'Refresh');
  assert.ok(!/is-busy/.test(idleRefresh.attrs.class) && idleRefresh.attrs['aria-disabled'] === undefined);
  // Refreshing changes only the Refresh button in the header.
  const withoutRefresh = (header: string): string => header.replace(/<button\b[^>]*data-action="refresh"[\s\S]*?<\/button>/, '');
  assert.equal(withoutRefresh(busy), withoutRefresh(idle));
  assert.notEqual(busy, idle);
  // Before the first load both icons are disabled, and nothing spins: there is no refresh to wait for yet.
  for (const refreshingNow of [false, true]) {
    const header = renderSections(loading({ refreshing: refreshingNow })).header;
    const placeholder = control(header, 'Refresh');
    assert.equal(placeholder.attrs['aria-disabled'], 'true');
    assert.ok(!/is-busy/.test(placeholder.attrs.class), 'the placeholder does not spin');
    const link = control(header, 'Open in GitLab');
    assert.equal(link.attrs['aria-disabled'], 'true');
    assert.equal(link.attrs.role, 'link');
    assert.equal(link.attrs.href, undefined);
    assert.equal(link.attrs.title, 'Open in GitLab');
    assert.deepEqual(controlsOf(toplineOf(header)).map((c) => c.name), ['Refresh', 'Open in GitLab'], 'in the first row too');
    assert.ok(!header.includes('class="metarow"'), 'there is no meta row before the load');
  }
});

test('renderSections (toolbar): the banner and the error panel keep their text buttons, with the visible words Refresh, Update Token and Open in GitLab', () => {
  const withBanner = renderSections(loaded({ error: { kind: 'auth', message: 'Token is invalid or expired (HTTP 401)' } }));
  const panel = renderSections(loading({ webUrl: MR_WEB_URL, error: { kind: 'notFound', message: 'Not found (HTTP 404)' } }));
  for (const [where, html, names] of [['banner', withBanner.banner, ['Update Token', 'Refresh']], ['panel', panel.main, ['Refresh', 'Open in GitLab']]] as const) {
    assert.deepEqual(controlsOf(html).map((c) => c.text), names, `${where}: the words are visible`);
    for (const c of controlsOf(html)) {
      assert.match(c.attrs.class, /(?:^|\s)btn(?:\s|$)/, `${where}: ${c.name} is a text button`);
      assert.equal(c.attrs['aria-label'], undefined, `${where}: ${c.name} needs no extra label`);
    }
    assert.deepEqual(svgsOf(html), [], where);
  }
  assert.equal(control(panel.main, 'Refresh').attrs['data-action'], 'refresh');
  assert.equal(control(panel.main, 'Open in GitLab').attrs['data-action'], 'openInGitLab');
  assert.equal(control(panel.main, 'Open in GitLab').attrs.href, MR_WEB_URL);
  assert.equal(control(withBanner.banner, 'Refresh').attrs['data-action'], 'refresh');
});

/** The body of the rule whose selector is exactly `selector`, from the page style sheet. */
function ruleBody(style: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const found = new RegExp(`(?:^|[};\\s])${escaped}\\s*\\{([^}]*)\\}`, 'm').exec(style);
  assert.ok(found, `no CSS rule for ${selector}`);
  return found[1];
}

test('renderShell (toolbar): an icon button is a 28 px target in theme colours, keeps the focus outline, and its link does not take the link colour on hover', () => {
  const { style } = shellParts('n0nce');
  const base = ruleBody(style, '.icon-btn');
  assert.match(base, /min-height:\s*28px/);
  assert.match(base, /min-width:\s*28px/);
  assert.match(base, /color:\s*var\(--vscode-icon-foreground/, 'the icon colour of the theme');
  assert.ok(!/outline\s*:\s*(?:none|0)/.test(base), 'the focus outline of :focus-visible is not removed');
  assert.match(style, /(?:^|\n):focus-visible\s*\{[^}]*outline:\s*1px solid var\(--vscode-focusBorder\)/, 'the shared 1 px focusBorder outline');
  assert.match(ruleBody(style, '.icon-btn:hover'), /background:\s*var\(--vscode-toolbar-hoverBackground\)/);
  assert.match(ruleBody(style, '.icon-btn svg'), /width:\s*16px[^}]*height:\s*16px|height:\s*16px[^}]*width:\s*16px/);
  const linkRule = style.search(/a\.icon-btn,\s*a\.icon-btn:hover\s*\{[^}]*color:\s*var\(--vscode-icon-foreground/);
  assert.ok(linkRule >= 0, 'a.icon-btn:hover keeps the icon colour (a:hover would repaint it with the link colour)');
  assert.ok(ruleBody(style, '.icon-btn[aria-disabled="true"]').includes('opacity'), 'a disabled icon reads as disabled');
  assert.ok(!/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|url\s*\(/i.test(ruleBody(style, '.icon-btn') + ruleBody(style, '.icon-btn:hover')), 'no colour and no URL of its own');
});

test('renderShell (toolbar): the refresh icon spins only where prefers-reduced-motion is no-preference', () => {
  const { style } = shellParts('n0nce');
  const block = /@media\s*\(prefers-reduced-motion:\s*no-preference\)\s*\{([\s\S]*?\})\s*\}/.exec(style);
  assert.ok(block, 'a no-preference block');
  assert.match(block[1], /\.icon-btn\.is-busy\s+svg\s*\{[^}]*animation:\s*[\w-]+\s+[^;}]*infinite/, 'the spin of a busy icon is inside it');
  assert.match(style, /@keyframes\s+[\w-]+\s*\{[^}]*rotate\(360deg\)/);
  const outside = style.replace(block[0], '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/@keyframes\s+[\w-]+\s*\{[^}]*\}\s*\}/g, '');
  assert.ok(!/animation|transition/.test(outside), 'no animation or transition anywhere else, so reduced motion gets none');
});

test('renderShell (toolbar): the first row and the meta row wrap at 320 px with the buttons and the time kept at the right, and long text breaks inside its box', () => {
  const { style } = shellParts('n0nce');
  const topline = ruleBody(style, '.topline');
  assert.match(topline, /display:\s*flex/);
  assert.match(topline, /flex-wrap:\s*wrap/, 'the row wraps instead of scrolling sideways');
  assert.match(ruleBody(style, '.overline'), /overflow-wrap:\s*anywhere/, 'a long project path breaks (F34)');
  assert.match(ruleBody(style, '.overline'), /min-width:\s*0/, 'and may shrink beside the buttons');
  const toolbar = ruleBody(style, '.toolbar');
  assert.match(toolbar, /display:\s*flex/);
  assert.match(toolbar, /margin-left:\s*auto/, 'the buttons sit at the right end, also when the row wraps');
  const metarow = ruleBody(style, '.metarow');
  assert.match(metarow, /display:\s*flex/);
  assert.match(metarow, /flex-wrap:\s*wrap/);
  assert.match(ruleBody(style, '.updated'), /margin-left:\s*auto/, 'the time sits at the right end of the meta row');
  assert.match(ruleBody(style, '.meta'), /min-width:\s*0/, 'the meta line shrinks and its long branch names break');
  assert.ok(!/white-space:\s*nowrap/.test(topline + metarow + ruleBody(style, '.updated') + ruleBody(style, '.overline')), 'nothing in the two rows refuses to wrap');
  assert.ok(!/\.titlebar/.test(style), 'the old title bar (title beside the toolbar) is gone');
});

// ---------------------------------------------------------------------------------------------
// renderSections: first load (§9.4)
// ---------------------------------------------------------------------------------------------

test('renderSections: before the first load the header is !<iid>, main says "Loading merge request…" in a status region and the buttons are aria-disabled', () => {
  for (const refreshing of [false, true]) {
    const s = renderSections(loading({ refreshing }));
    assert.equal(s.title, '!510');
    const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(s.header);
    assert.ok(h1);
    assert.equal(textOf(h1[1]), '!510');
    assert.ok(!/data-loaded/.test(s.header), 'the h1 takes focus only after a load');
    assert.ok(textOf(s.main).includes('Loading merge request…'), textOf(s.main));
    assert.match(s.main, /role="status"/);
    assert.equal(control(s.header, 'Refresh').attrs['aria-disabled'], 'true');
    assert.equal(control(s.header, 'Refresh').tag, 'button');
    const open = control(s.header, 'Open in GitLab');
    assert.equal(open.attrs['aria-disabled'], 'true');
    assert.equal(open.attrs.href, undefined, 'no merge request URL is known yet');
    assert.ok(!/Last updated/.test(textOf(s.header)));
    assert.equal(s.banner, '');
    assert.equal(s.aside, '');
  }
});

test('renderSections: once loaded the h1 is marked so the page script can focus it', () => {
  assert.match(renderSections(state()).header, /<h1\b[^>]*\bdata-loaded="true"/);
});

// ---------------------------------------------------------------------------------------------
// renderSections: the error panel for a first load that failed (§9.4)
// ---------------------------------------------------------------------------------------------

const PANEL_ROWS: Array<{ kind: LoadErrorKind; message: string; hint: string | undefined; buttons: string[] }> = [
  { kind: 'auth', message: 'Token is invalid or expired (HTTP 401)', hint: 'Update the token, then refresh', buttons: ['Update Token', 'Refresh'] },
  { kind: 'notFound', message: 'Not found (HTTP 404)', hint: "The merge request may have been deleted, or this account can't see it", buttons: ['Refresh', 'Open in GitLab'] },
  { kind: 'network', message: 'gitlab.example.com did not respond (timeout)', hint: 'Check your connection, then refresh', buttons: ['Refresh'] },
  { kind: 'notJson', message: 'Expected JSON but got text/html', hint: 'Open GitLab in your browser to check, then refresh', buttons: ['Refresh', 'Open in GitLab'] },
  { kind: 'other', message: 'GitLab server error (HTTP 500)', hint: undefined, buttons: ['Refresh'] },
  { kind: 'removed', message: 'This account has been removed', hint: undefined, buttons: [] },
];

test('renderSections: a failed first load replaces the sections with an alert panel: heading, [account] message, hint, buttons', () => {
  const hints = PANEL_ROWS.map((r) => r.hint).filter((h): h is string => h !== undefined);
  for (const row of PANEL_ROWS) {
    const s = renderSections(loading({ webUrl: MR_WEB_URL, error: { kind: row.kind, message: row.message } }));
    const text = textOf(s.main);
    assert.match(s.main, /role="alert"/, row.kind);
    assert.match(s.main, /<h2\b[^>]*>/, `${row.kind}: the heading is an h2 under the page's h1`);
    assert.ok(text.includes('Could not load !510'), `${row.kind}: ${text}`);
    assert.ok(text.includes(`[Acme GitLab] ${row.message}`), `${row.kind}: ${text}`);
    assert.ok(!text.includes('Loading merge request…'), row.kind);
    assert.deepEqual(controlsOf(s.main).map((c) => c.text), row.buttons, `${row.kind}: buttons`);
    for (const hint of hints) assert.equal(text.includes(hint), hint === row.hint, `${row.kind}: hint "${hint}"`);
    assert.equal(s.title, '!510', row.kind);
  }
});

test('renderSections: the panel buttons carry the actions the page script sends, and Update Token is the primary one', () => {
  const s = renderSections(loading({ error: { kind: 'auth', message: 'Token is invalid or expired (HTTP 401)' } }));
  const token = control(s.main, 'Update Token');
  assert.equal(token.tag, 'button');
  assert.equal(token.attrs['data-action'], 'updateToken');
  assert.match(token.attrs.class, /\bbtn-primary\b/);
  const refresh = control(s.main, 'Refresh');
  assert.equal(refresh.attrs['data-action'], 'refresh');
  assert.ok(!/btn-primary/.test(refresh.attrs.class));
});

test('renderSections (F10): the error panel is the same HTML while a retry runs or not; the retry shows as aria-busy around it, and the page script flips the button', () => {
  for (const row of PANEL_ROWS.filter((r) => r.kind !== 'removed')) {
    const error = { kind: row.kind, message: row.message };
    const idle = renderSections(loading({ webUrl: MR_WEB_URL, refreshing: false, error }));
    const busy = renderSections(loading({ webUrl: MR_WEB_URL, refreshing: true, error }));
    assert.equal(sectionOf(busy.main, 'error'), sectionOf(idle.main, 'error'), `${row.kind}: the alert node is not rebuilt, so it is not announced again`);
    assert.ok(!/aria-disabled|Refreshing…/.test(sectionOf(busy.main, 'error')), row.kind);
    assert.equal(busy.header, idle.header, row.kind);
    assert.match(busy.main, /^<div class="stack" aria-busy="true">/, `${row.kind}: the marker the script copies to <main>`);
    assert.ok(!idle.main.includes('aria-busy'), row.kind);
    assert.equal(controlsOf(busy.main).filter((c) => c.text === 'Refresh').length, 1, row.kind);
  }
  const removed = renderSections(loading({ refreshing: true, error: { kind: 'removed', message: 'This account has been removed' } }));
  assert.ok(!removed.main.includes('aria-busy'), 'a removed account never retries, so nothing is busy');
});

test('renderSections: an error message with markup is escaped, in the panel and nowhere else', () => {
  const message = '<form action="https://evil.example"><input name="token"></form> "quoted" & \'single\'';
  const s = renderSections(loading({ error: { kind: 'other', message } }));
  assert.ok(!/<form\b|<input\b/i.test(s.main), s.main);
  assert.ok(textOf(s.main).includes(`[Acme GitLab] ${message}`));
  assert.ok(!/evil\.example/.test(s.header + s.banner + s.aside));
});

test('renderSections: Open in GitLab in the panel (notFound, notJson) links to webUrl through safeHref, and is left out when there is no usable URL', () => {
  for (const kind of ['notFound', 'notJson'] as const) {
    const panel = (webUrl: string | undefined): string => renderSections(loading({ webUrl, error: { kind, message: 'x' } })).main;
    const open = control(panel(MR_WEB_URL), 'Open in GitLab');
    assert.equal(open.tag, 'a', 'a link out to GitLab is an <a>');
    assert.equal(open.attrs.href, MR_WEB_URL);
    assert.deepEqual(controlsOf(panel(MR_WEB_URL)).map((c) => c.text), ['Refresh', 'Open in GitLab'], `${kind}: Refresh first`);
    assert.equal(control(panel('/acme/sub/api/-/merge_requests/510'), 'Open in GitLab').attrs.href, MR_WEB_URL, 'a relative URL resolves on the instance');
    for (const bad of [undefined, '', 'javascript:alert(1)', 'vscode://danglebz.gitlab-pipelines-multi-instance/mr?url=x', '//evil.example/x', '/\\evil.example']) {
      const html = panel(bad);
      assert.ok(!controlsOf(html).some((c) => c.text === 'Open in GitLab'), `${kind}: no button for ${String(bad)}`);
      assert.ok(!/javascript:|evil\.example/.test(html), String(bad));
      assert.deepEqual(controlsOf(html).map((c) => c.text), ['Refresh']);
    }
  }
});

test('renderSections: the other panels never get Open in GitLab, whatever webUrl says', () => {
  for (const kind of ['auth', 'network', 'other', 'removed'] as const) {
    const s = renderSections(loading({ webUrl: MR_WEB_URL, error: { kind, message: 'x' } }));
    assert.ok(!controlsOf(s.main).some((c) => c.text === 'Open in GitLab'), kind);
    assert.ok(!s.main.includes(MR_WEB_URL), kind);
  }
});

test('renderSections: webUrl does not change the loading state, where both buttons stay disabled', () => {
  const s = renderSections(loading({ webUrl: MR_WEB_URL }));
  assert.equal(control(s.header, 'Open in GitLab').attrs.href, undefined);
  assert.equal(control(s.header, 'Open in GitLab').attrs['aria-disabled'], 'true');
  assert.ok(!(s.header + s.main).includes(MR_WEB_URL));
});

// ---------------------------------------------------------------------------------------------
// loadErrorFrom (§7.5)
// ---------------------------------------------------------------------------------------------

test('loadErrorFrom: 401 is auth, 403 and 404 are notFound, network is network, notJson, unreadable and redirect are notJson, the rest is other', () => {
  const table: Array<[GitLabError, LoadErrorKind]> = [
    [new GitLabError('Token is invalid or expired (HTTP 401)', 401), 'auth'],
    [new GitLabError('Not allowed (HTTP 403)', 403), 'notFound'],
    [new GitLabError('Not found (HTTP 404)', 404), 'notFound'],
    [new GitLabError('Too many requests (HTTP 429)', 429), 'other'],
    [new GitLabError('GitLab server error (HTTP 500)', 500), 'other'],
    [new GitLabError('Bad gateway (HTTP 502)', 502), 'other'],
    [new GitLabError('gitlab.example.com did not respond (timeout)', undefined), 'network'],
    [new GitLabError('Cannot reach gitlab.example.com', undefined, 'network'), 'network'],
    [new GitLabError('Expected JSON but got text/html', 200, 'notJson'), 'notJson'],
    [new GitLabError('GitLab sent a response that could not be read', 200, 'unreadable'), 'notJson'],
    [new GitLabError('Redirected to sso.example.org — the token is not sent there; SSO or Cloudflare Access may be in the way', 302, 'redirect'), 'notJson'],
    [new GitLabError('Too many redirects', 302, 'redirect'), 'notJson'],
  ];
  for (const [error, kind] of table) {
    assert.deepEqual(loadErrorFrom(error), { kind, message: error.message }, error.message);
  }
});

test('loadErrorFrom: the status decides before the kind, so a 401 or 404 is auth or notFound whatever else it says', () => {
  assert.equal(loadErrorFrom(new GitLabError('x', 401, 'notJson')).kind, 'auth');
  assert.equal(loadErrorFrom(new GitLabError('x', 404, 'unreadable')).kind, 'notFound');
});

test('loadErrorFrom: an error that is not a GitLabError is other, with its message; a value that is not an error is turned into text', () => {
  assert.deepEqual(loadErrorFrom(new Error('something else')), { kind: 'other', message: 'something else' });
  assert.deepEqual(loadErrorFrom(new TypeError('boom')), { kind: 'other', message: 'boom' });
  assert.deepEqual(loadErrorFrom('plain text'), { kind: 'other', message: 'plain text' });
  assert.deepEqual(loadErrorFrom(undefined), { kind: 'other', message: 'undefined' });
  assert.equal(loadErrorFrom({ status: 401 }).kind, 'other', 'only a real GitLabError counts');
});

// ---------------------------------------------------------------------------------------------
// acceptMessage: the gate for messages from the page (§7.6, F16)
// ---------------------------------------------------------------------------------------------

type Gate = Parameters<typeof acceptMessage>[1];
const JOB_IDS: ReadonlySet<number> = new Set([7001, 7002, 7003]);
const gate = (over: Partial<Gate> = {}): Gate => ({ jobIds: JOB_IDS, removed: false, ...over });
/** A label for a value in a failure message; JSON.stringify throws on a bigint and gives nothing for a function or a symbol. */
const show = (value: unknown): string => {
  try {
    return JSON.stringify(value) ?? typeof value;
  } catch {
    return typeof value;
  }
};

test('acceptMessage: a message is accepted only when it is an object whose type is one of ready, refresh, openJobLog, updateToken and the three actions', () => {
  for (const msg of [undefined, null, 'ready', 42, true, 0n, Symbol('x'), [], ['ready'], () => 'ready', {}, { type: undefined }, { type: null }, { type: 1 }, { type: 'unknown' }, { type: 'READY' }, { type: ' ready' }, { type: 'ready ' }, { type: ['ready'] }, { type: { toString: () => 'ready' } }, { type: new String('ready') }, { kind: 'ready' }]) {
    assert.equal(acceptMessage(msg, gate({ errorKind: 'auth' })), undefined, show(msg));
  }
  assert.deepEqual(acceptMessage({ type: 'ready' }, gate()), { type: 'ready' });
  assert.deepEqual(acceptMessage({ type: 'refresh' }, gate()), { type: 'refresh' });
  assert.deepEqual(acceptMessage({ type: 'openJobLog', jobId: 7001 }, gate()), { type: 'openJobLog', jobId: 7001 });
  assert.deepEqual(acceptMessage({ type: 'updateToken' }, gate({ errorKind: 'auth' })), { type: 'updateToken' });
  for (const type of ['approve', 'unapprove', 'merge']) assert.equal(acceptMessage({ type }, gate({ errorKind: 'auth' })), undefined, `${type} without actions`);
});

test('acceptMessage (F32): a type that only looks like refresh, openJobLog, updateToken or an action is ignored, whatever its shape', () => {
  const shapes = (name: string): unknown[] => [
    [name],
    [name, name],
    { toString: () => name },
    { valueOf: () => name, toString: () => name },
    { [Symbol.toPrimitive]: () => name },
    new String(name),
    Object.assign(Object.create(String.prototype) as object, { toString: () => name }),
    { type: name },
    { name },
    [[name]],
    Object.assign([name], { toString: () => name }),
    JSON.parse(`{"toString":"${name}"}`),
    JSON.parse(`["${name}"]`),
    name.toUpperCase(),
    ` ${name}`,
    `${name} `,
    `${name}\n`,
    `${name}\0`,
    `${name}​`,
    name.slice(0, -1),
    `${name}s`,
    Symbol(name),
    () => name,
    function (): string {
      return name;
    },
    class {
      static toString(): string {
        return name;
      }
    },
  ];
  const open = gate({ errorKind: 'auth', actions: new Set<MergeRequestAction>(['approve', 'unapprove', 'merge']) });
  const extra = { jobId: 7001 }; // a valid jobId, an auth error and every action on offer: the type is the only thing wrong
  for (const name of ['refresh', 'openJobLog', 'updateToken', 'ready', 'approve', 'unapprove', 'merge']) {
    for (const type of shapes(name)) {
      assert.equal(acceptMessage({ type, ...extra }, open), undefined, `${name}: ${show(type)}`);
      assert.equal(acceptMessage({ type }, open), undefined, `${name}: ${show(type)}, no jobId`);
    }
  }
  // The literal examples from the finding, written out.
  assert.equal(acceptMessage({ type: ['refresh'] }, gate()), undefined);
  assert.equal(acceptMessage({ type: { toString() { return 'refresh'; } } }, gate()), undefined);
  assert.equal(acceptMessage({ type: ['openJobLog'], jobId: 7001 }, gate()), undefined);
  assert.equal(acceptMessage({ type: { toString() { return 'openJobLog'; } }, jobId: 7001 }, gate()), undefined);
  assert.equal(acceptMessage({ type: ['updateToken'] }, gate({ errorKind: 'auth' })), undefined);
  assert.equal(acceptMessage({ type: { toString() { return 'updateToken'; } } }, gate({ errorKind: 'auth' })), undefined);
  // None of it runs the object's own code: a getter on type is read once as a value, and a toString is never called.
  let called = 0;
  const spy = { toString: (): string => { called += 1; return 'refresh'; }, valueOf: (): string => { called += 1; return 'refresh'; }, [Symbol.toPrimitive]: (): string => { called += 1; return 'refresh'; } };
  assert.equal(acceptMessage({ type: spy }, gate()), undefined);
  assert.equal(called, 0, 'the gate compares with ===, so no conversion hook runs');
  // The real strings still work next to them.
  assert.deepEqual(acceptMessage({ type: 'refresh' }, gate()), { type: 'refresh' });
  assert.deepEqual(acceptMessage({ type: 'openJobLog', jobId: 7001 }, gate()), { type: 'openJobLog', jobId: 7001 });
  assert.deepEqual(acceptMessage({ type: 'updateToken' }, gate({ errorKind: 'auth' })), { type: 'updateToken' });
});

test('acceptMessage: what comes back is a new object with only the validated fields, whatever else the page put in the message', () => {
  const hostile = { type: 'refresh', url: 'https://evil.example', command: 'workbench.action.reloadWindow', token: 'x', jobId: 7001 };
  const out = acceptMessage(hostile, gate());
  assert.deepEqual(out, { type: 'refresh' });
  assert.notEqual(out, hostile);
  assert.deepEqual(acceptMessage({ type: 'ready', url: 'x', jobId: 1 }, gate()), { type: 'ready' });
  assert.deepEqual(acceptMessage({ type: 'updateToken', url: 'x', jobId: 1 }, gate({ errorKind: 'auth' })), { type: 'updateToken' });
  assert.deepEqual(acceptMessage({ type: 'openJobLog', jobId: 7002, project_id: 1, url: 'x', ref: 'main' }, gate()), { type: 'openJobLog', jobId: 7002 });
  assert.deepEqual(acceptMessage(JSON.parse('{"type":"refresh","__proto__":{"type":"updateToken"},"constructor":{"x":1}}'), gate()), { type: 'refresh' });
  const typed: AcceptedMessage | undefined = acceptMessage({ type: 'ready' }, gate());
  assert.equal(typed?.type, 'ready');
});

test('acceptMessage: openJobLog needs a safe integer jobId that is the id of a job on the page', () => {
  const ask = (jobId: unknown, over: Partial<Gate> = {}): AcceptedMessage | undefined => acceptMessage({ type: 'openJobLog', jobId }, gate(over));
  for (const id of JOB_IDS) assert.deepEqual(ask(id), { type: 'openJobLog', jobId: id });
  for (const bad of [7004, 0, -1, 7001.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '7001', ' 7001', '7001.0', '0x1b59', 7001n, true, null, undefined, [7001], { valueOf: () => 7001 }, { id: 7001 }, new Number(7001)]) {
    assert.equal(ask(bad), undefined, show(bad));
  }
  assert.equal(acceptMessage({ type: 'openJobLog' }, gate()), undefined, 'no jobId');
  // A number that is not a safe integer is refused even when it is in the set (a set built from odd data).
  const odd = new Set([2 ** 53, 2 ** 60, 7001.5, -1]);
  for (const bad of [2 ** 53, 2 ** 60, 7001.5]) assert.equal(ask(bad, { jobIds: odd }), undefined, String(bad));
  assert.deepEqual(ask(-1, { jobIds: odd }), { type: 'openJobLog', jobId: -1 }, 'a safe integer that is in the set passes: the set is the allowlist');
  assert.equal(ask(7001, { jobIds: new Set() }), undefined, 'no data on the page, no job');
  assert.equal(ask(7001, { jobIds: new Set([7002]) }), undefined);
  assert.deepEqual(ask(7001, { errorKind: 'other' }), { type: 'openJobLog', jobId: 7001 }, 'a failed refresh keeps the data, so its jobs stay openable');
});

test('acceptMessage: updateToken is honoured only while the error on the page is auth', () => {
  for (const errorKind of [undefined, 'notFound', 'network', 'notJson', 'other', 'removed'] as const) {
    assert.equal(acceptMessage({ type: 'updateToken' }, gate({ errorKind })), undefined, String(errorKind));
  }
  assert.deepEqual(acceptMessage({ type: 'updateToken' }, gate({ errorKind: 'auth' })), { type: 'updateToken' });
  // Whatever the page adds does not stand in for the state.
  assert.equal(acceptMessage({ type: 'updateToken', errorKind: 'auth', kind: 'auth' }, gate({ errorKind: 'other' })), undefined);
});

test('acceptMessage: once the account is removed only ready is accepted', () => {
  const removed = gate({ removed: true, errorKind: 'auth' });
  assert.deepEqual(acceptMessage({ type: 'ready' }, removed), { type: 'ready' }, 'a re-shown tab still gets the removed-account panel');
  for (const msg of [{ type: 'refresh' }, { type: 'openJobLog', jobId: 7001 }, { type: 'updateToken' }]) assert.equal(acceptMessage(msg, removed), undefined, msg.type);
  assert.equal(acceptMessage({ type: 'refresh' }, gate({ removed: false })) !== undefined, true);
  assert.equal(acceptMessage({ type: 'nope' }, removed), undefined);
});

test('acceptMessage: it changes neither the message nor the state it is given', () => {
  const msg = Object.freeze({ type: 'openJobLog', jobId: 7001, url: 'x' });
  const state: Gate = Object.freeze({ jobIds: new Set(JOB_IDS), errorKind: 'auth' as const, removed: false });
  assert.deepEqual(acceptMessage(msg, state), { type: 'openJobLog', jobId: 7001 });
  assert.deepEqual([...state.jobIds], [...JOB_IDS]);
  assert.deepEqual(msg, { type: 'openJobLog', jobId: 7001, url: 'x' });
});

// ---------------------------------------------------------------------------------------------
// mergeStatusLine (§9.5)
// ---------------------------------------------------------------------------------------------

type Tone = 'ok' | 'wait' | 'blocked';

/** The table of §9.5, typed out here from the spec. */
const MERGE_STATUS_TABLE: Array<[string, string, Tone]> = [
  ['mergeable', 'Ready to merge', 'ok'],
  ['approvals_syncing', 'Approvals are syncing', 'wait'],
  ['checking', 'Checking whether it can be merged', 'wait'],
  ['unchecked', 'Not checked yet', 'wait'],
  ['preparing', 'Preparing the diff', 'wait'],
  ['ci_still_running', 'Pipeline is still running', 'wait'],
  ['ci_must_pass', 'Pipeline must pass first', 'blocked'],
  ['commits_status', 'Source branch is missing or has no commits', 'blocked'],
  ['conflict', 'Has conflicts with the target branch', 'blocked'],
  ['need_rebase', 'Needs a rebase', 'blocked'],
  ['discussions_not_resolved', 'Unresolved threads', 'blocked'],
  ['draft_status', 'Draft — mark as ready to merge', 'blocked'],
  ['not_approved', 'Needs approval', 'blocked'],
  ['requested_changes', 'Changes requested', 'blocked'],
  ['blocked_status', 'Blocked by another merge request', 'blocked'],
  ['merge_request_blocked', 'Blocked by another merge request', 'blocked'],
  ['merge_time', "Can't merge until the scheduled time", 'blocked'],
  ['status_checks_must_pass', 'External status checks must pass', 'blocked'],
  ['security_policy_pipeline_check', 'Security policy: pipelines must pass', 'blocked'],
  ['security_policy_violations', 'Security policies are not satisfied', 'blocked'],
  ['jira_association_missing', 'Needs a Jira issue in the title or description', 'blocked'],
  ['locked_paths', 'Locked paths must be unlocked', 'blocked'],
  ['locked_lfs_files', 'Locked LFS files must be unlocked', 'blocked'],
  ['title_regex', "Title doesn't match the project's pattern", 'blocked'],
  ['no_conflicts', 'No conflicts', 'ok'],
];

test('mergeStatusLine: every key of §9.5 gives its text and tone', () => {
  for (const [key, text, tone] of MERGE_STATUS_TABLE) assert.deepEqual(mergeStatusLine(key, mr()), { text, tone }, key);
});

test('mergeStatusLine: not_open reads "Merged into <target>" for a merged merge request and "Closed without merging" otherwise', () => {
  assert.deepEqual(mergeStatusLine('not_open', mr({ state: 'merged', target_branch: 'release/1.4' })), { text: 'Merged into release/1.4', tone: 'ok' }, 'F1: a merge is a good outcome');
  assert.deepEqual(mergeStatusLine('not_open', mr({ state: 'closed' })), { text: 'Closed without merging', tone: 'blocked' });
  assert.deepEqual(mergeStatusLine('not_open', mr({ state: 'something_new' })), { text: 'Closed without merging', tone: 'blocked' });
});

test('mergeStatusLine: an unknown key is named in the text, as it is, and counts as blocked', () => {
  assert.deepEqual(mergeStatusLine('something_new', mr()), { text: 'Unknown merge status (something_new) — check GitLab', tone: 'blocked' });
  assert.deepEqual(mergeStatusLine('<b>new</b>', mr()), { text: 'Unknown merge status (<b>new</b>) — check GitLab', tone: 'blocked' }, 'plain text: the page escapes it');
  assert.deepEqual(mergeStatusLine('', mr()), { text: 'Unknown merge status () — check GitLab', tone: 'blocked' });
});

test('mergeStatusLine: a key that is also an Object.prototype member is unknown, not a function', () => {
  for (const key of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
    assert.deepEqual(mergeStatusLine(key, mr()), { text: `Unknown merge status (${key}) — check GitLab`, tone: 'blocked' }, key);
  }
});

// ---------------------------------------------------------------------------------------------
// renderSections: the sections of a loaded merge request (§9.3)
// ---------------------------------------------------------------------------------------------

/** The `<section data-section="name">…</section>` of a part (the sections are siblings, never nested). */
function sectionOf(html: string, name: string): string {
  const found = new RegExp(`<section\\b[^>]*\\bdata-section="${name}"[^>]*>[\\s\\S]*?</section>`).exec(html);
  assert.ok(found, `no section "${name}" in: ${textOf(html).slice(0, 200)}`);
  return found[0];
}

const h2sOf = (html: string): string[] => [...html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/g)].map((m) => textOf(m[1]));
const allOf = (s: { banner: string; header: string; main: string; aside: string }): string => [s.banner, s.header, s.main, s.aside].join('\n');

test('renderSections: main holds Description, CI, Merge status, Commits and Comments in that order, as GitLab\'s page; aside holds Assignees, Reviewers, Labels and Milestone', () => {
  const s = renderSections(loaded());
  assert.deepEqual(h2sOf(s.main).map((h) => h.replace(/ \(.*\)$/, '')), ['Description', 'CI', 'Merge status', 'Commits', 'Comments']);
  assert.deepEqual(h2sOf(s.aside), ['Assignees', 'Reviewers', 'Labels', 'Milestone']);
  const writable = renderSections(loaded({ canWrite: true }));
  assert.deepEqual(h2sOf(writable.main).map((h) => h.replace(/ \(.*\)$/, '')), ['Description', 'CI', 'Merge status', 'Commits', 'Comments', 'Add a comment'], 'the comment box last');
  assert.equal(s.banner, '');
  assert.equal((allOf(s).match(/<h1\b/g) ?? []).length, 1, 'one h1 on the page');
});

test('renderSections: every section heading is an h2 that script can focus, directly inside its section', () => {
  const s = renderSections(loaded());
  for (const [part, names] of [[s.main, ['status', 'ci', 'description', 'commits', 'comments']], [s.aside, ['reviewers', 'assignees', 'labels', 'milestone']]] as const) {
    for (const name of names) assert.match(sectionOf(part, name), /^<section\b[^>]*>\s*<h2 tabindex="-1">/, name);
  }
  assert.match(sectionOf(renderSections(loading({ error: { kind: 'other', message: 'x' } })).main, 'error'), /<h2 tabindex="-1">/, 'the panel too');
});

test('renderSections: while refreshing, the content stays and main is aria-busy; otherwise nothing says busy', () => {
  const busy = renderSections(loaded({ refreshing: true }));
  assert.match(busy.main, /^<div\b[^>]*\baria-busy="true"/, 'one wrapper around the sections, inside main');
  assert.equal(allOf(busy).split('aria-busy').length - 1, 1);
  assert.deepEqual(h2sOf(busy.main).map((h) => h.replace(/ \(.*\)$/, '')), ['Description', 'CI', 'Merge status', 'Commits', 'Comments']);
  const idle = renderSections(loaded({ refreshing: false }));
  assert.ok(!allOf(idle).includes('aria-busy'));
  assert.equal(textOf(busy.main.replace(/ aria-busy="true"/, '')), textOf(idle.main), 'the same content either way');
});

test('renderSections (F12): refreshing changes only the marker on the wrapper in main, never a section, so a refresh rebuilds nothing', () => {
  const busy = renderSections(loaded({ refreshing: true }));
  const idle = renderSections(loaded({ refreshing: false }));
  assert.equal(busy.main.replace(' aria-busy="true"', ''), idle.main, 'the marker is the whole difference');
  assert.equal(busy.aside, idle.aside);
  assert.equal(busy.banner, idle.banner);
  for (const name of ['status', 'ci', 'description', 'commits', 'comments']) assert.equal(sectionOf(busy.main, name), sectionOf(idle.main, name), name);
  assert.match(busy.main, /^<div class="stack" aria-busy="true">/, 'the script copies this onto <main>, where §9.4 puts it');
});

test('renderSections: Merge status is one line, a glyph and the text of §9.5: ✓ ok, ○ wait, ! blocked', () => {
  const line = (key: string, mrOver: Partial<GlMergeRequestDetail> = {}): string => textOf(sectionOf(renderSections(loaded({}, { detailed_merge_status: key, ...mrOver })).main, 'status'));
  assert.equal(line('mergeable'), 'Merge status ✓ Ready to merge');
  assert.equal(line('ci_still_running'), 'Merge status ○ Pipeline is still running');
  assert.equal(line('need_rebase'), 'Merge status ! Needs a rebase');
  for (const [key, text, tone] of MERGE_STATUS_TABLE) {
    const glyph = { ok: '✓', wait: '○', blocked: '!' }[tone];
    assert.equal(line(key), `Merge status ${glyph} ${text}`, key);
  }
  const html = sectionOf(renderSections(loaded()).main, 'status');
  assert.match(html, /<span class="glyph [^"]*" aria-hidden="true">○<\/span>/, 'the glyph is decoration next to the word');
  assert.equal((html.match(/<p\b/g) ?? []).length, 1, 'one line');
});

test('renderSections: a draft reads "Draft — mark as ready to merge" in Merge status', () => {
  const s = renderSections(loaded({}, { draft: true, detailed_merge_status: 'draft_status' }));
  assert.equal(textOf(sectionOf(s.main, 'status')), 'Merge status ! Draft — mark as ready to merge');
});

test('renderSections: a merged or closed merge request overrides the stale merge status', () => {
  const merged = renderSections(loaded({}, { state: 'merged', detailed_merge_status: 'mergeable' }));
  assert.equal(textOf(sectionOf(merged.main, 'status')), 'Merge status ✓ Merged into main', 'F1: ✓, not the warning glyph');
  const closed = renderSections(loaded({}, { state: 'closed', detailed_merge_status: 'mergeable' }));
  assert.equal(textOf(sectionOf(closed.main, 'status')), 'Merge status ! Closed without merging');
});

test('renderSections: an instance without detailed_merge_status shows the legacy lines', () => {
  const line = (over: Partial<GlMergeRequestDetail>): string => textOf(sectionOf(renderSections(loaded({}, { detailed_merge_status: undefined, ...over })).main, 'status'));
  assert.ok(line({ has_conflicts: true }).endsWith('Has conflicts with the target branch'));
  assert.ok(line({ merge_status: 'can_be_merged' }).endsWith('No conflicts'));
  assert.ok(line({ merge_status: 'cannot_be_merged' }).endsWith('Has conflicts with the target branch'));
  assert.ok(line({ merge_status: 'checking' }).endsWith('Not checked yet'));
  assert.ok(line({}).endsWith('Not checked yet'));
});

test('renderSections: an unknown merge status key is named in the line and escaped', () => {
  const html = sectionOf(renderSections(loaded({}, { detailed_merge_status: '<b>new</b> "x"' })).main, 'status');
  assert.ok(textOf(html).endsWith('Unknown merge status (<b>new</b> "x") — check GitLab'), textOf(html));
  assert.ok(!/<b>/.test(html));
});

// The banner and the removed panel ----------------------------------------------------------------

test('renderSections: a refresh that failed keeps the data and adds a banner above it: "Could not refresh: <message> — showing data from <time>"', () => {
  const at = NOW - 60_000;
  const s = renderSections(loaded({ lastUpdated: at, error: { kind: 'other', message: 'GitLab server error (HTTP 503)' } }));
  assert.equal(textOf(s.banner), `Could not refresh: GitLab server error (HTTP 503) — showing data from ${new Date(at).toLocaleTimeString('en-GB')} Refresh`);
  assert.match(s.banner, /role="alert"/);
  assert.deepEqual(controlsOf(s.banner).map((c) => c.text), ['Refresh']);
  assert.equal(control(s.banner, 'Refresh').attrs['data-action'], 'refresh');
  assert.ok(textOf(s.header).includes('!510 Fix retry button state'), 'the header is kept');
  assert.ok(textOf(sectionOf(s.main, 'status')).includes('Pipeline is still running'), 'so is the data');
  assert.equal(renderSections(loaded()).banner, '', 'no banner without an error');
});

test('renderSections: the banner has Update Token, the primary button, on a 401 only', () => {
  for (const kind of ['auth', 'notFound', 'network', 'notJson', 'other'] as const) {
    const s = renderSections(loaded({ error: { kind, message: 'x' } }));
    const labels = controlsOf(s.banner).map((c) => c.text);
    assert.deepEqual(labels, kind === 'auth' ? ['Update Token', 'Refresh'] : ['Refresh'], kind);
    if (kind === 'auth') {
      assert.equal(control(s.banner, 'Update Token').attrs['data-action'], 'updateToken');
      assert.match(control(s.banner, 'Update Token').attrs.class, /\bbtn-primary\b/);
    }
  }
});

test('renderSections: the banner is the same HTML while refreshing or not, so the page announces it only when its text changes', () => {
  for (const kind of ['auth', 'other'] as const) {
    const error = { kind, message: 'GitLab server error (HTTP 503)' };
    const idle = renderSections(loaded({ refreshing: false, error }));
    const busy = renderSections(loaded({ refreshing: true, error }));
    assert.equal(busy.banner, idle.banner, kind);
    assert.ok(!/aria-disabled/.test(busy.banner), kind);
    assert.ok(!busy.banner.includes('Refreshing…'), kind);
    assert.notEqual(renderSections(loaded({ error: { kind, message: 'another message' } })).banner, idle.banner, 'a new message is new text');
  }
  const same = (over: Partial<OverviewState>): string => renderSections(loaded({ error: { kind: 'other', message: 'x' }, ...over })).banner;
  assert.equal(same({ now: NOW + 5_000 }), same({}), 'and the clock moving does not change it');
  assert.notEqual(same({ lastUpdated: NOW - 120_000 }), same({}), 'the time of the data is part of its text');
});

test('renderSections: the banner message is escaped', () => {
  const message = '<form action="https://evil.example"><input name="token"></form> "q" & \'s\'';
  const s = renderSections(loaded({ error: { kind: 'other', message } }));
  assert.ok(!/<form\b|<input\b/i.test(allOf(s)), s.banner);
  assert.ok(textOf(s.banner).includes(`Could not refresh: ${message} — showing data from`));
  assert.ok(!/evil\.example/.test(s.header + s.main + s.aside));
});

test('renderSections: a removed account replaces the page with the panel and no buttons, even when data was loaded', () => {
  const s = renderSections(loaded({ error: { kind: 'removed', message: 'This account has been removed' } }));
  assert.ok(textOf(s.main).includes('[Acme GitLab] This account has been removed'));
  assert.match(s.main, /role="alert"/);
  assert.deepEqual(controlsOf(s.main), []);
  assert.deepEqual(controlsOf(s.header), [], 'no toolbar either: there is nothing to refresh');
  assert.equal(s.banner, '');
  assert.equal(s.aside, '');
  assert.equal(s.title, '!510 Fix retry button state', 'F14: the tab keeps its title while the page shows the panel');
  assert.equal(renderSections(loading({ error: { kind: 'removed', message: 'This account has been removed' } })).title, '!510', 'with nothing loaded it is the iid');
  assert.equal(renderSections(loaded({ error: { kind: 'other', message: 'x' } })).title, '!510 Fix retry button state');
});

// ---------------------------------------------------------------------------------------------
// CI (§9.3)
// ---------------------------------------------------------------------------------------------

const ciOf = (st: OverviewState): string => sectionOf(renderSections(st).main, 'ci');
const ciText = (st: OverviewState): string => textOf(ciOf(st));
const buttonsIn = (html: string): Control[] => controlsOf(html).filter((c) => c.tag === 'button');

test('CI: the summary row is the glyph and status, a link "Pipeline #<iid>", the duration and the age', () => {
  const html = ciOf(loaded());
  assert.match(textOf(html), /^CI ✕ failed · Pipeline #1234 · 9m 40s · 2h ago/);
  assert.equal(control(html, 'Pipeline #1234').attrs.href, PIPELINE.web_url);
  assert.match(html, /<span class="glyph g-failed" aria-hidden="true">✕<\/span> failed/);
});

test('CI: a pipeline that is running shows the time since it started, and a link that safeHref rejects is plain text', () => {
  const running: GlPipelineDetail = { ...PIPELINE, status: 'running', duration: null, finished_at: null, started_at: '2026-12-02T11:50:00Z', web_url: 'javascript:alert(1)' };
  const html = ciOf(loaded({}, { head_pipeline: running }, { pipeline: running }));
  assert.match(textOf(html), /^CI ● running · Pipeline #1234 · 10m · 2h ago/);
  assert.equal(controlsOf(html).filter((c) => c.tag === 'a').length, 0);
  assert.ok(!html.includes('javascript:'));
  const noTime: GlPipelineDetail = { ...PIPELINE, status: 'created', duration: null, started_at: null, finished_at: null };
  assert.match(ciText(loaded({}, { head_pipeline: noTime }, { pipeline: noTime })), /^CI ○ created · Pipeline #1234 · 2h ago/, 'no duration, no empty separator');
});

test('CI: the counts line lists passed, failed, running, pending, manual, canceled, skipped, then the others by name', () => {
  assert.ok(ciText(loaded()).includes('42 jobs — 39 passed, 2 failed, 1 manual'));
  const mixed = [
    job(1, 'a', 'x', 'skipped'),
    job(2, 'b', 'x', 'canceled'),
    job(3, 'c', 'x', 'manual'),
    job(4, 'd', 'x', 'pending'),
    job(5, 'e', 'x', 'running'),
    job(6, 'f', 'x', 'failed'),
    job(7, 'g', 'x', 'success'),
    job(8, 'h', 'x', 'waiting_for_resource'),
    job(9, 'i', 'x', 'created'),
    job(10, 'j', 'x', 'success'),
  ];
  const text = ciText(loaded({}, {}, { jobs: mixed }));
  assert.ok(text.includes('10 jobs — 2 passed, 1 failed, 1 running, 1 pending, 1 manual, 1 canceled, 1 skipped, 1 created, 1 waiting for resource'), text);
  assert.ok(ciText(loaded({}, {}, { jobs: [job(1, 'a', 'x', 'success')] })).includes('1 job — 1 passed'), 'one job, singular');
});

test('CI (F11): jobs that failed but are allowed to fail are counted apart, after "failed" and before "running", and "failed" counts the others only', () => {
  const jobs = [
    job(1, 'a', 'x', 'success'),
    job(2, 'b', 'x', 'failed'),
    job(3, 'c', 'x', 'failed', { allow_failure: true }),
    job(4, 'd', 'x', 'failed', { allow_failure: true }),
    job(5, 'e', 'x', 'running'),
    job(6, 'f', 'x', 'pending'),
    job(7, 'g', 'x', 'manual'),
    job(8, 'h', 'x', 'canceled'),
    job(9, 'i', 'x', 'skipped'),
    job(10, 'j', 'x', 'created'),
    job(11, 'k', 'x', 'success', { allow_failure: true }),
  ];
  const text = ciText(loaded({}, {}, { jobs }));
  assert.ok(text.includes('11 jobs — 2 passed, 1 failed, 2 allowed to fail, 1 running, 1 pending, 1 manual, 1 canceled, 1 skipped, 1 created'), text);
  const onlyAllowed = ciText(loaded({}, {}, { jobs: [job(1, 'a', 'x', 'failed', { allow_failure: true })] }));
  assert.ok(onlyAllowed.includes('1 job — 1 allowed to fail') && !onlyAllowed.includes('failed,') && !/\b1 failed\b/.test(onlyAllowed), onlyAllowed);
  assert.ok(ciText(loaded({}, {}, { jobs: [job(1, 'a', 'x', 'failed', { allow_failure: true }), job(2, 'b', 'x', 'success')] })).includes('2 jobs — 1 passed, 1 allowed to fail'));
  assert.ok(ciText(loaded()).includes('42 jobs — 39 passed, 2 failed, 1 manual'), 'no allowed-to-fail job, no such part');
});

test('CI: each stage is a details element named after the stage; passed and skipped stages start closed, the others open', () => {
  const html = ciOf(loaded());
  const stages = [...html.matchAll(/<details\b([^>]*)>/g)].map((m) => ({ name: attrsOf(m[1])['data-stage'], open: /\sopen(?:\s|$)/.test(m[1]) }));
  assert.deepEqual(stages, [
    { name: 'build', open: false },
    { name: 'test', open: true },
    { name: 'deploy', open: true },
  ]);
  const text = textOf(html);
  assert.ok(text.includes('✓ build — passed · 12 jobs'), text);
  assert.ok(text.includes('✕ test — failed · 24 jobs'), text);
  assert.ok(text.includes('▷ deploy — manual · 6 jobs'), text);
  const skipped = ciOf(loaded({}, {}, { jobs: jobsOf('lint', 'skipped', 2, 400) }));
  assert.match(skipped, /<details\b(?![^>]*\sopen)[^>]*data-stage="lint"/, 'skipped: closed');
  assert.ok(textOf(skipped).includes('– lint — skipped · 2 jobs'));
});

test('CI: an active stage reads <done>/<n> jobs, with "job" singular for one', () => {
  const jobs = [...jobsOf('integration', 'success', 2, 500), job(510, 'it-running', 'integration', 'running'), job(511, 'it-pending', 'integration', 'pending'), job(520, 'ship', 'deploy', 'running')];
  const text = ciText(loaded({}, {}, { jobs }));
  assert.ok(text.includes('integration — running · 2/4 jobs'), text);
  const mixed = [job(530, 'a', 'mix', 'success'), job(531, 'b', 'mix', 'failed'), job(532, 'c', 'mix', 'manual'), job(533, 'd', 'mix', 'canceled'), job(534, 'e', 'mix', 'skipped'), job(535, 'f', 'mix', 'running')];
  assert.ok(ciText(loaded({}, {}, { jobs: mixed })).includes('mix — running · 5/6 jobs'), 'every job that is not active counts as done, as in the tree');
  assert.ok(text.includes('deploy — running · 0/1 job'), text);
  assert.ok(!text.includes('0/1 jobs'));
});

test('CI: stages are in job id order, as in the tree, whatever their names', () => {
  const jobs = [job(30, 'z', 'deploy', 'success'), job(10, 'a', 'zeta-first', 'success'), job(20, 'b', 'alpha-second', 'success')];
  const names = [...ciOf(loaded({}, {}, { jobs })).matchAll(/data-stage="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(names, ['zeta-first', 'alpha-second', 'deploy']);
});

test('CI: in a stage failed and running jobs come first, then the others by name with numeric collation', () => {
  const jobs = [
    job(11, 'unit-10', 'test', 'success'),
    job(12, 'lint', 'test', 'success'),
    job(13, 'zeta-failed', 'test', 'failed'),
    job(14, 'unit-2', 'test', 'success'),
    job(15, 'a-running', 'test', 'running'),
    job(16, 'beta-failed', 'test', 'failed'),
  ];
  const order = [...ciOf(loaded({}, {}, { jobs })).matchAll(/data-job="(\d+)"/g)].map((m) => Number(m[1]));
  assert.deepEqual(order, [15, 16, 13, 12, 14, 11], 'a-running, beta-failed, zeta-failed (by name), then lint, unit-2, unit-10');
});

test('CI: a job is a button with data-job, glyph, name, status word and duration, and the title "Click to open the log"', () => {
  const jobs = [job(7001, 'e2e:chrome', 'test', 'failed', { duration: 182 }), job(7010, 'flaky', 'test', 'failed', { allow_failure: true, duration: 5 }), job(7011, 'ship', 'test', 'manual', { duration: null })];
  const found = buttonsIn(ciOf(loaded({}, {}, { jobs })));
  assert.equal(found.length, 3);
  const failed = found.find((c) => c.attrs['data-job'] === '7001');
  assert.ok(failed);
  assert.equal(failed.attrs.title, 'Click to open the log');
  assert.equal(failed.attrs.type, 'button');
  assert.equal(failed.text, '✕ e2e:chrome failed 3m 2s');
  const allowed = found.find((c) => c.attrs['data-job'] === '7010');
  assert.equal(allowed?.text, '! flaky allowed to fail 5s');
  assert.equal(found.find((c) => c.attrs['data-job'] === '7011')?.text, '▷ ship manual', 'no duration for a job that has not run');
});

test('CI: a running job shows the time since it started', () => {
  const jobs = [job(1, 'build', 'x', 'running', { started_at: '2026-12-02T11:57:30Z', duration: null }), job(2, 'wait', 'x', 'running', { started_at: null, duration: null })];
  const found = buttonsIn(ciOf(loaded({}, {}, { jobs })));
  assert.equal(found.find((c) => c.attrs['data-job'] === '1')?.text, '● build running 2m 30s');
  assert.equal(found.find((c) => c.attrs['data-job'] === '2')?.text, '● wait running');
});

test('CI: the glyph and colour of every status follow the table of §9.3', () => {
  const table: Array<[string, boolean, string, string]> = [
    ['success', false, '✓', 'passed'],
    ['failed', false, '✕', 'failed'],
    ['failed', true, '!', 'warning'],
    ['running', false, '●', 'running'],
    ['pending', false, '○', 'waiting'],
    ['created', false, '○', 'waiting'],
    ['preparing', false, '○', 'waiting'],
    ['waiting_for_resource', false, '○', 'waiting'],
    ['scheduled', false, '○', 'scheduled'],
    ['manual', false, '▷', 'manual'],
    ['canceled', false, '⊘', 'muted'],
    ['canceling', false, '⊘', 'muted'],
    ['skipped', false, '–', 'muted'],
    ['something_new', false, '○', 'other'],
  ];
  for (const [status, allow_failure, char, tone] of table) {
    const html = ciOf(loaded({}, {}, { jobs: [job(1, 'j', 'x', status, { allow_failure })] }));
    const button = /<button\b[\s\S]*?<\/button>/.exec(html)?.[0] ?? '';
    assert.ok(button.includes(`<span class="glyph g-${tone}" aria-hidden="true">${char}</span>`), `${status}${allow_failure ? ' (allowed)' : ''}: ${button}`);
  }
  // Every glyph is decoration: it is aria-hidden, and the word is next to it.
  const html = renderSections(loaded()).main;
  assert.equal((html.match(/class="glyph /g) ?? []).length, (html.match(/class="glyph [^"]*" aria-hidden="true"/g) ?? []).length);
});

test('CI: the style sheet colours each glyph tone with a --vscode variable of §9.3', () => {
  const { style } = shellParts('n0nce');
  const colour = (tone: string): string => new RegExp(`\\.g-${tone}\\s*\\{\\s*color:\\s*var\\((--vscode-[A-Za-z-]+)`).exec(style)?.[1] ?? '';
  assert.equal(colour('passed'), '--vscode-testing-iconPassed');
  assert.equal(colour('failed'), '--vscode-testing-iconFailed');
  assert.equal(colour('warning'), '--vscode-list-warningForeground');
  assert.equal(colour('running'), '--vscode-charts-blue');
  assert.equal(colour('waiting'), '--vscode-charts-yellow');
  assert.equal(colour('scheduled'), '--vscode-charts-purple');
  assert.equal(colour('manual'), '--vscode-charts-purple');
  assert.equal(colour('muted'), '--vscode-disabledForeground');
});

test('CI: 45 jobs in one stage read "45 jobs" and have a button each', () => {
  const st = loaded({}, {}, { jobs: jobsOf('test', 'success', 45, 2000) });
  assert.ok(ciText(st).includes('45 jobs — 45 passed'));
  assert.ok(ciText(st).includes('test — passed · 45 jobs'));
  assert.equal(buttonsIn(ciOf(st)).filter((c) => c.attrs['data-job'] !== undefined).length, 45);
});

test('CI: with no head pipeline the section reads "No pipeline for this merge request"', () => {
  const html = ciOf(loaded({}, { head_pipeline: null }, { pipeline: undefined, jobs: [] }));
  assert.equal(textOf(html), 'CI No pipeline for this merge request');
  assert.equal(controlsOf(html).length, 0);
});

test('CI: a pipeline with no jobs shows its summary and nothing more', () => {
  const html = ciOf(loaded({}, {}, { jobs: [] }));
  assert.match(textOf(html), /^CI ✕ failed · Pipeline #1234/);
  assert.ok(!/job/.test(textOf(html)));
});

test('CI: when the jobs could not be loaded the summary stays, with an inline "Could not load jobs: <message>" and no stages', () => {
  const html = ciOf(loaded({}, {}, { jobs: [], jobsError: 'Not allowed (HTTP 403): <b>x</b>' }));
  assert.match(textOf(html), /^CI ✕ failed · Pipeline #1234 · 9m 40s · 2h ago ⚠ Could not load jobs: Not allowed \(HTTP 403\): <b>x<\/b>$/);
  assert.ok(!/<b>/.test(html), 'the server text is escaped');
  assert.ok(!/<details/.test(html));
  assert.ok(!textOf(renderSections(loaded({}, {}, { jobs: [], jobsError: 'x' })).banner), 'it is not a banner');
  assert.ok(textOf(sectionOf(renderSections(loaded({}, {}, { jobs: [], jobsError: 'x' })).main, 'status')).includes('Pipeline is still running'), 'the rest renders');
});

test('CI: a stage name, a job name and a status that came from .gitlab-ci.yml are escaped, in text and in attributes', () => {
  const jobs = [job(901, 'j"><x-injected>', 'a"><b>x', 'failed'), job(902, "n'ame", "it's", 'weird<status>')];
  const html = ciOf(loaded({}, {}, { jobs }));
  assert.ok(html.includes('data-stage="a&quot;&gt;&lt;b&gt;x"'), html);
  assert.ok(html.includes('data-stage="it&#39;s"'), html);
  assert.ok(!/<x-injected|<b>|<status>/.test(html), html);
  assert.ok(textOf(html).includes('weird<status>'), 'a status we do not know is shown as it is, as text');
  assert.equal(attrsOf(/<details\b([^>]*)>/.exec(html)?.[1] ?? '')['data-stage'], 'a"><b>x', 'it round-trips');
});

// ---------------------------------------------------------------------------------------------
// Description (§9.3, §8.2, R13)
// ---------------------------------------------------------------------------------------------

const descOf = (st: OverviewState): string => sectionOf(renderSections(st).main, 'description');
const withDescription = (html: string | null | undefined, text?: string | null): OverviewState => loaded({}, { description_html: html, description: text });

test('Description: the sanitized description_html, in a box the script can clamp, with a Show More button that is hidden until it is needed', () => {
  const html = descOf(loaded());
  assert.ok(html.includes('<p>Retry no longer resets the button state.</p>'));
  const box = /<div\b([^>]*\bdata-clamp\b[^>]*)>/.exec(html);
  assert.ok(box, 'a clamp target');
  const id = attrsOf(box[1]).id;
  assert.ok(id, 'it has an id');
  const toggle = /<button\b([^>]*\bdata-clamp-toggle\b[^>]*)>([\s\S]*?)<\/button>/.exec(html);
  assert.ok(toggle, 'the Show More button is in the HTML');
  assert.equal(textOf(toggle[2]), 'Show More');
  assert.match(toggle[1], /\bhidden\b/);
  assert.equal(attrsOf(toggle[1])['aria-expanded'], 'false');
  assert.equal(attrsOf(toggle[1])['aria-controls'], id);
  assert.equal(attrsOf(toggle[1]).type, 'button');
  assert.equal(countOf(renderSections(loaded()).main, `id="${id}"`), 1, 'the id is unique on the page');
  const long = descOf(withDescription(Array.from({ length: 400 }, (_, i) => `<p>Line ${i}</p>`).join('')));
  assert.equal(countOf(long, '<p>Line '), 400, 'every line of a long description is in the HTML: only the script cuts the box');
});

test('Description: the description goes through sanitizeDescription: links are rewritten, images become links, scripts are gone', () => {
  const html = descOf(withDescription('<p><a href="/acme/api/-/issues/1" onclick="x()">issue</a> <img src="/u/a.png" alt="shot"><script>alert(1)</script></p>'));
  assert.ok(html.includes(`href="${BASE_URL}/acme/api/-/issues/1"`));
  assert.ok(html.includes('rel="noopener noreferrer"'));
  assert.ok(textOf(html).includes('Image: shot'));
  assert.ok(!/<script|<img|onclick/.test(html), html);
});

test('Description: without description_html the description is shown escaped in a <pre>; with neither, "No description"', () => {
  const plain = descOf(withDescription(null, 'Plain <b>text</b> & more'));
  assert.match(plain, /<pre\b[^>]*>Plain &lt;b&gt;text&lt;\/b&gt; &amp; more<\/pre>/);
  assert.ok(!/<b>/.test(plain));
  assert.ok(plain.includes('class="description" data-clamp><pre'), 'in the same box as rendered HTML, clamped too');
  assert.ok(!textOf(plain).includes('too long'));
  for (const empty of [[null, null], ['', ''], [undefined, undefined], ['  \n', ' '], [null, undefined]] as const) {
    const html = descOf(withDescription(empty[0], empty[1]));
    assert.equal(textOf(html), 'Description No description', JSON.stringify(empty));
    assert.ok(!html.includes('class="description"'), 'no empty box');
    assert.ok(!/data-clamp/.test(html), 'nothing to clamp');
  }
});

test('Description: html that sanitizes to nothing falls back to the description text, and to "No description" without one', () => {
  assert.match(descOf(withDescription('<script>alert(1)</script>', 'the source')), /<pre\b[^>]*>the source<\/pre>/);
  assert.equal(textOf(descOf(withDescription('<script>alert(1)</script>', null))), 'Description No description');
});

test('Description: a wide <pre> or <table> scrolls inside a focusable, labelled box, and only the outermost one gets a box', () => {
  const html = descOf(withDescription('<pre lang="js">' + 'x'.repeat(300) + '</pre><table><tbody><tr><td>cell</td></tr></tbody></table><p>after</p>'));
  const boxes = [...html.matchAll(/<div\b([^>]*\bclass="scroll"[^>]*)>/g)].map((m) => attrsOf(m[1]));
  assert.deepEqual(boxes.map((b) => [b.tabindex, b.role, b['aria-label']]), [['0', 'group', 'Code block'], ['0', 'group', 'Table']]);
  assert.match(html, /<div class="scroll"[^>]*><pre lang="js">x+<\/pre><\/div><div class="scroll"[^>]*><table>[\s\S]*<\/table><\/div><p>after<\/p>/);

  const nested = descOf(withDescription('<table><tbody><tr><td><table><tbody><tr><td>in</td></tr></tbody></table><pre>code</pre></td></tr></tbody></table><p>after</p>'));
  assert.equal(countOf(nested, 'class="scroll"'), 1, 'one box for the outer table');
  assert.equal(countOf(nested, '<div'), countOf(nested, '</div>') + 0 - 0, 'balanced');
  assert.ok(nested.indexOf('</div>') > nested.lastIndexOf('</table>') && nested.indexOf('</div>') < nested.indexOf('<p>after</p>'), 'the box closes after the outer table');
});

test('Description: a <pre> or <table> written as text or inside an attribute does not get a box', () => {
  const html = descOf(withDescription('<p>text &lt;pre&gt; &lt;table&gt;</p><a href="/x" title="a <pre> b <table> c">t</a><pre>real</pre>'));
  assert.equal(countOf(html, 'class="scroll"'), 1, 'only the real <pre>');
  assert.ok(html.includes('title="a &lt;pre&gt; b &lt;table&gt; c"'));
  assert.match(html, /<div class="scroll"[^>]*><pre>real<\/pre><\/div>/);
});

test('Description: headings in the description move two levels down, so the page keeps one h1 and an h2 per section', () => {
  const box = /data-clamp>([\s\S]*)<\/div><button/.exec(descOf(withDescription('<h1>One</h1><h2>Two</h2><h3>Three</h3><h4>Four</h4><h5>Five</h5><h6>Six</h6>')))?.[1] ?? '';
  assert.deepEqual(
    [...box.matchAll(/<\/?(h[1-6])>/g)].map((m) => m[0]),
    ['<h3>', '</h3>', '<h4>', '</h4>', '<h5>', '</h5>', '<h6>', '</h6>', '<h6>', '</h6>', '<h6>', '</h6>'],
    'h1 to h3, h2 to h4, h3 to h5, and h4, h5, h6 stop at h6',
  );
  assert.deepEqual(h2sOf(renderSections(withDescription('<h1>x</h1><h2>in the text</h2>')).main).map((h) => h.replace(/ \(.*\)$/, '')), ['Description', 'CI', 'Merge status', 'Commits', 'Comments'], 'no extra h2');
  assert.equal(((allOf(renderSections(withDescription('<h1>x</h1>'))).match(/<h1\b/g)) ?? []).length, 1, 'only the title is an h1');
});

test('Description: over 262,144 characters the HTML is not parsed: the escaped description, cut to the limit, in a <pre>, and a link to GitLab', () => {
  const defaults = sanitizeHtml.defaults as { textFilter?: (text: string) => string };
  let runs = 0;
  defaults.textFilter = (text) => {
    runs += 1;
    return text;
  };
  try {
    const html = descOf(withDescription(`<p>${'h'.repeat(LIMIT + 1)}</p>`, `<b>${'y'.repeat(LIMIT + 100)}`));
    assert.equal(runs, 0, 'the sanitizer never ran');
    const pre = /<pre\b[^>]*>([^<]*)<\/pre>/.exec(html);
    assert.ok(pre, 'a <pre> with escaped text');
    assert.equal(decode(pre[1]).length, LIMIT, 'cut to 262,144 characters');
    assert.ok(pre[1].startsWith('&lt;b&gt;yyy'), 'escaped, not parsed');
    assert.ok(!html.includes('hhhh'), 'the HTML was not shown');
    assert.equal(control(html, 'Description too long — see it in GitLab').attrs.href, MR_WEB_URL);
    assert.ok(textOf(html).startsWith('Description Description too long — see it in GitLab'), 'the reason comes first');
  } finally {
    delete defaults.textFilter;
  }
});

test('Description: more than 20,000 "<" takes the same plain path, however short the HTML is', () => {
  const dense = `<p>${'<i>'.repeat(20_000)}x</p>`;
  assert.ok(dense.length < LIMIT);
  const html = descOf(withDescription(dense, 'the markdown <source>'));
  assert.match(html, /<pre\b[^>]*>the markdown &lt;source&gt;<\/pre>/);
  assert.equal(control(html, 'Description too long — see it in GitLab').attrs.href, MR_WEB_URL);
  assert.ok(!html.includes('<i>'));
});

test('Description: exactly 262,144 characters, and exactly 20,000 "<", are still sanitized and shown', () => {
  const atSize = descOf(withDescription(`<p>${'h'.repeat(LIMIT - '<p></p>'.length)}</p>`));
  assert.ok(atSize.includes('hhhh') && !textOf(atSize).includes('too long'));
  const atMarkup = descOf(withDescription('<p>x</p>'.repeat(10_000), 'source'));
  assert.ok(atMarkup.includes('<p>x</p>') && !textOf(atMarkup).includes('too long'));
  assert.ok(!atMarkup.includes('<pre'));
});

test('Description: too long, with no description text, shows the link and nothing to clamp; with a web_url safeHref rejects, plain text', () => {
  const noText = descOf(withDescription(`<p>${'h'.repeat(LIMIT + 1)}</p>`, null));
  assert.equal(textOf(noText), 'Description Description too long — see it in GitLab');
  assert.equal(control(noText, 'Description too long — see it in GitLab').attrs.href, MR_WEB_URL);
  assert.ok(!/data-clamp|<pre/.test(noText));
  const rejected = sectionOf(renderSections(loaded({}, { web_url: 'javascript:alert(1)', description_html: `<p>${'h'.repeat(LIMIT + 1)}</p>`, description: 'src' })).main, 'description');
  assert.ok(textOf(rejected).includes('Description too long — see it in GitLab'));
  assert.ok(!rejected.includes('javascript:') && !/<a\b/.test(rejected));
});

test('Description: a plain description over the limit is cut and says so too', () => {
  const html = descOf(withDescription(null, 'z'.repeat(LIMIT + 5)));
  assert.equal(decode(/<pre\b[^>]*>([^<]*)<\/pre>/.exec(html)?.[1] ?? '').length, LIMIT);
  assert.ok(textOf(html).includes('Description too long — see it in GitLab'));
});

// ---------------------------------------------------------------------------------------------
// Commits and comments (§9.3, R2)
// ---------------------------------------------------------------------------------------------

const commitsOf = (st: OverviewState): string => sectionOf(renderSections(st).main, 'commits');
const commentsOf = (st: OverviewState): string => sectionOf(renderSections(st).main, 'comments');
const commitN = (n: number): GlCommit => ({ ...COMMIT_A, id: `${String(n).padStart(2, '0')}${'0'.repeat(38)}`, short_id: `${String(n).padStart(2, '0')}000000`, title: `Commit number ${n}`, web_url: undefined });

test('Commits (<n>): each row is the title as a link, the short id in the editor font, the author and the age', () => {
  const html = commitsOf(loaded());
  assert.match(textOf(html), /^Commits \(2\) Fix retry state a1b2c3d4 · Jane Doe · 2h ago Add regression test b2c3d4e5 · Jane Doe · 2h ago$/);
  assert.match(html, /<code class="sha">a1b2c3d4<\/code>/);
  assert.equal(control(html, 'Fix retry state').attrs.href, COMMIT_A.web_url);
  assert.equal(control(html, 'Add regression test').attrs.href, `${BASE_URL}/acme/sub/api/-/commit/${COMMIT_B.id}`, 'built from the merge request URL when the commit has none');
  assert.ok(!textOf(html).includes('see all in GitLab'), 'no overflow link under 20');
});

test('Commits: a commit without web_url links through the instance and project path when the merge request URL has no /-/ part, and a hostile web_url falls back too', () => {
  const odd = loaded({}, { web_url: `${BASE_URL}/acme/sub/api/merge_requests/510` }, { commits: [COMMIT_B] });
  assert.equal(control(commitsOf(odd), 'Add regression test').attrs.href, `${BASE_URL}/acme/sub/api/-/commit/${COMMIT_B.id}`);
  const hostile = loaded({}, {}, { commits: [{ ...COMMIT_A, web_url: 'javascript:alert(1)' }] });
  assert.equal(control(commitsOf(hostile), 'Fix retry state').attrs.href, `${BASE_URL}/acme/sub/api/-/commit/${COMMIT_A.id}`);
  assert.ok(!commitsOf(hostile).includes('javascript:'));
  const subPath = renderSections(loaded({ baseUrl: `${BASE_URL}/gitlab` }, { web_url: `${BASE_URL}/gitlab/acme/sub/api/-/merge_requests/510` }, { commits: [COMMIT_B] }));
  assert.equal(control(sectionOf(subPath.main, 'commits'), 'Add regression test').attrs.href, `${BASE_URL}/gitlab/acme/sub/api/-/commit/${COMMIT_B.id}`);
});

test('Commits (20+): with more commits the heading says so and the last row links to <web_url>/commits', () => {
  const twenty = Array.from({ length: 20 }, (_, i) => commitN(i + 1));
  const html = commitsOf(loaded({}, {}, { commits: twenty, moreCommits: true }));
  assert.ok(textOf(html).startsWith('Commits (20+)'), textOf(html));
  assert.equal(control(html, 'Showing the 20 most recent commits — see all in GitLab').attrs.href, `${MR_WEB_URL}/commits`);
  assert.equal(countOf(html, '<li>'), 21);
  assert.ok(html.lastIndexOf('see all in GitLab') > html.lastIndexOf('Commit number 20'), 'the link is the last row');
  assert.ok(textOf(commitsOf(loaded({}, {}, { commits: [] }))).startsWith('Commits (0)'));
});

test('Commits (F7): with none and no error the section says "No commits" in muted text, and an error or a row never shows it', () => {
  const none = commitsOf(loaded({}, {}, { commits: [] }));
  assert.equal(textOf(none), 'Commits (0) No commits');
  assert.match(none, /<p class="muted">No commits<\/p>/);
  assert.ok(!none.includes('<ul'), 'no empty list');
  assert.ok(!textOf(commitsOf(loaded())).includes('No commits'));
  assert.ok(!textOf(commitsOf(loaded({}, {}, { commits: [], commitsError: 'x' }))).includes('No commits'), 'a failed load is not "no commits"');
  assert.ok(!textOf(commitsOf(loaded({}, {}, { commits: [], moreCommits: true }))).includes('No commits'), 'more commits than were fetched is not none');
});

test('Commits: when they could not be loaded the heading has no count and an inline "Could not load commits: <message>" follows', () => {
  const html = commitsOf(loaded({}, {}, { commits: [], commitsError: 'GitLab server error (HTTP 500): <i>boom</i>' }));
  assert.equal(textOf(html), 'Commits ⚠ Could not load commits: GitLab server error (HTTP 500): <i>boom</i>');
  assert.ok(!/<i>/.test(html));
  assert.ok(textOf(sectionOf(renderSections(loaded({}, {}, { commits: [], commitsError: 'x' })).main, 'comments')).includes('4 comments'), 'the rest renders');
});

test('Comments: the count with a link to <web_url>#notes, "1 comment" in the singular, "No comments" with "Comment in GitLab"', () => {
  assert.equal(textOf(commentsOf(loaded())), 'Comments 4 comments · View comments in GitLab');
  assert.equal(control(commentsOf(loaded()), 'View comments in GitLab').attrs.href, `${MR_WEB_URL}#notes`);
  assert.equal(textOf(commentsOf(loaded({}, { user_notes_count: 1 }))), 'Comments 1 comment · View comments in GitLab');
  const none = commentsOf(loaded({}, { user_notes_count: 0 }));
  assert.equal(textOf(none), 'Comments No comments · Comment in GitLab');
  assert.equal(control(none, 'Comment in GitLab').attrs.href, `${MR_WEB_URL}#notes`);
  assert.equal(textOf(commentsOf(loaded({}, { user_notes_count: undefined }))), 'Comments View comments in GitLab', 'no count, no invented zero');
  const rejected = commentsOf(loaded({}, { web_url: 'javascript:alert(1)' }));
  assert.ok(!rejected.includes('javascript:') && !/<a\b/.test(rejected));
});

// ---------------------------------------------------------------------------------------------
// Sidebar (§9.3)
// ---------------------------------------------------------------------------------------------

const asideSection = (st: OverviewState, name: string): string => sectionOf(renderSections(st).aside, name);

test('Sidebar: people are @username with the display name in title; a reviewer gets ✓ and a hidden "approved" only for a known approval', () => {
  const reviewers = asideSection(loaded(), 'reviewers');
  assert.equal(textOf(reviewers), 'Reviewers @bob ✓ approved @amy');
  assert.ok(reviewers.includes('<span title="Bob Roe">@bob</span>'));
  assert.ok(reviewers.includes('<span title="Amy Poe">@amy</span>'));
  assert.match(reviewers, /<span class="glyph g-passed" aria-hidden="true">✓<\/span><span class="visually-hidden"> approved<\/span>/);
  assert.equal(countOf(reviewers, '✓'), 1);
  assert.equal(textOf(asideSection(loaded(), 'assignees')), 'Assignees @jane');
  assert.ok(asideSection(loaded(), 'assignees').includes('title="Jane Doe"'));
  const unknown = asideSection(loaded({}, {}, { approvedBy: undefined }), 'reviewers');
  assert.equal(textOf(unknown), 'Reviewers @bob @amy', 'approvals could not be read: no ✓, no message');
  assert.ok(!/approv/i.test(renderSections(loaded({}, {}, { approvedBy: undefined })).aside));
  assert.equal(textOf(asideSection(loaded({}, {}, { approvedBy: [] }), 'reviewers')), 'Reviewers @bob @amy', 'read, and nobody has approved');
  assert.equal(countOf(asideSection(loaded({}, {}, { approvedBy: [BOB, AMY] }), 'reviewers'), '✓'), 2);
  assert.equal(countOf(asideSection(loaded({}, { reviewers: [AMY] }, { approvedBy: [BOB] }), 'reviewers'), '✓'), 0, 'an approver who is not a reviewer is not shown');
});

test('Sidebar: labels are neutral pills, and the milestone is a link only when it has a web_url', () => {
  assert.equal(textOf(asideSection(loaded(), 'labels')), 'Labels bug backend');
  assert.equal(countOf(asideSection(loaded(), 'labels'), 'class="pill"'), 2);
  const milestone = asideSection(loaded(), 'milestone');
  assert.equal(textOf(milestone), 'Milestone v1.4');
  assert.equal(control(milestone, 'v1.4').attrs.href, `${BASE_URL}/acme/sub/api/-/milestones/5`);
  const plain = asideSection(loaded({}, { milestone: { id: 5, title: 'v1.4' } }), 'milestone');
  assert.equal(textOf(plain), 'Milestone v1.4');
  assert.equal(controlsOf(plain).length, 0, 'no link without a web_url');
  const hostile = asideSection(loaded({}, { milestone: { id: 5, title: 'v1.4', web_url: 'javascript:alert(1)' } }), 'milestone');
  assert.equal(controlsOf(hostile).length, 0);
  assert.ok(!hostile.includes('javascript:'));
});

test('Sidebar: an empty part reads "None"', () => {
  const st = loaded({}, { reviewers: [], assignees: undefined, labels: [], milestone: null });
  for (const [name, heading] of [['reviewers', 'Reviewers'], ['assignees', 'Assignees'], ['labels', 'Labels'], ['milestone', 'Milestone']]) {
    assert.equal(textOf(asideSection(st, name)), `${heading} None`, name);
  }
  assert.equal(countOf(textOf(renderSections(st).aside), 'None'), 4);
});

// ---------------------------------------------------------------------------------------------
// RF-2 / AC-8 on the whole page: escaping, hrefs, no token
// ---------------------------------------------------------------------------------------------

const ALLOWED_HREF = /^(?:https?:\/\/|mailto:[^?]*$|#)/;
const hrefsOf = (html: string): string[] => [...html.matchAll(/\shref=("[^"]*"|[^\s>]*)/g)].map((m) => decode(m[1].replace(/^"|"$/g, '')));

test('RF-2: hostile titles, labels, branches, users, stages, jobs, commits, milestones and errors are escaped, in text and in attributes', () => {
  const breakout = '"><x-injected onfocus=alert(1) autofocus>';
  const user = (id: number, username: string, name: string): GlUser => ({ id, username, name, web_url: `${BASE_URL}/u${id}` });
  const hostileReviewer = user(22, 'bob<x-injected>', 'Bob" onmouseover="alert(1)');
  const st = loaded(
    {},
    {
      title: '<img src=x onerror=alert(1)>',
      source_branch: breakout,
      target_branch: `'${breakout}`,
      author: user(21, 'jane"><x-injected>', 'Jane" onmouseover="alert(1)'),
      labels: ['<script>alert(1)</script>', breakout],
      reviewers: [hostileReviewer],
      assignees: [user(23, "amy'><x-injected>", "Amy' onmouseover='alert(1)")],
      milestone: { id: 6, title: '<marquee>m</marquee>', web_url: 'javascript:alert(1)' },
      description_html: null,
      description: '<script>alert(1)</script>',
      head_pipeline: { ...PIPELINE, web_url: 'javascript:alert(1)' },
    },
    {
      pipeline: { ...PIPELINE, web_url: 'javascript:alert(1)' },
      jobs: [job(901, 'j"><x-injected>', 'a"><b>x', 'failed')],
      commits: [{ ...COMMIT_A, title: '<script>alert(1)</script>', author_name: 'x" onclick="alert(1)', web_url: 'javascript:alert(1)' }],
      approvedBy: [hostileReviewer],
    },
  );
  const s = renderSections({ ...st, accountLabel: breakout });
  const html = allOf(s);
  const page = html.replace(/<style[\s\S]*?<\/style>/g, '');
  assertWellFormed(page, 'page');
  // The two header icons are the only svg the page has (fixed markup, checked in the toolbar tests); nothing else in it may come from the data.
  const withoutIcons = page.replace(/<svg\b[\s\S]*?<\/svg>/g, '');
  assert.equal(svgsOf(page).length, 2, 'the two toolbar icons');
  for (const tag of pageTagsOf(withoutIcons)) {
    assert.ok(!['script', 'img', 'iframe', 'form', 'input', 'svg', 'path', 'object', 'embed', 'textarea', 'video', 'audio', 'marquee', 'x-injected', 'base', 'meta', 'link', 'style'].includes(tag.name), `<${tag.name}> came from the data`);
    for (const attr of tag.attrs) {
      assert.ok(!attr.name.startsWith('on') && !['autofocus', 'srcdoc', 'formaction'].includes(attr.name), `${attr.name} on <${tag.name}> came from the data`);
      assert.ok(attr.quoted, `${attr.name} on <${tag.name}> is not double-quoted`);
    }
  }
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'title escaped');
  assert.ok(html.includes('data-stage="a&quot;&gt;&lt;b&gt;x"'), 'stage name escaped inside the attribute');
  assert.ok(html.includes('title="Bob&quot; onmouseover=&quot;alert(1)"'), 'display name escaped inside title');
  assert.ok(textOf(s.aside).includes('<marquee>m</marquee>'), 'shown as text');
  assert.ok(textOf(s.main).includes('<script>alert(1)</script>'), 'the commit title and the description are text');
  assert.ok(!html.includes('javascript:'), 'a javascript: URL never becomes an href');
  assert.ok(textOf(s.header).includes(breakout), 'the account label is text');
  for (const href of hrefsOf(html)) assert.match(href, ALLOWED_HREF, href);
});

test('RF-2: server text in the banner, the jobs line and the commits line is escaped', () => {
  const evil = 'Oops <form action="https://evil.example"><input name="token"></form>';
  const s = renderSections(loaded({ error: { kind: 'other', message: evil } }, {}, { jobs: [], jobsError: evil, commits: [], commitsError: evil }));
  const html = allOf(s);
  assert.ok(!/<form\b|<input\b/i.test(html), html);
  assert.equal(countOf(textOf(html), evil), 3, 'shown three times, as text');
  assert.ok(!html.includes('evil.example"'), 'never as an attribute value');
});

test('AC-8: every href on the page is absolute http(s), a query-less mailto or a #fragment, whatever the data holds', () => {
  const evilLinks = ['<a href="javascript:alert(1)">j</a>', '<a href="//evil.example/x">p</a>', '<a href="/\\evil.example">b</a>', '<a href="\\\\evil.example">u</a>', '<a href="mailto:x@y.example?attach=/etc/passwd">m</a>', '<a href="/acme/api/-/issues/1">ok</a>', '<a href="#note_1">frag</a>'].join(' ');
  const st = loaded(
    {},
    { description_html: evilLinks, milestone: { id: 5, title: 'v1.4', web_url: '//evil.example/m' }, web_url: MR_WEB_URL },
    { commits: [{ ...COMMIT_A, web_url: '\\\\evil.example\\c' }, COMMIT_B], pipeline: { ...PIPELINE, web_url: '/\\evil.example' } },
  );
  const hrefs = hrefsOf(allOf(renderSections(st)));
  assert.ok(hrefs.length >= 5, 'there are links to check');
  for (const href of hrefs) assert.match(href, ALLOWED_HREF, href);
  assert.ok(hrefs.includes(`${BASE_URL}/acme/api/-/issues/1`));
  assert.ok(!hrefs.some((h) => /evil\.example/.test(h)));
});

test('AC-12: the page never holds a token or a header name, and nothing in the state could', () => {
  const html = JSON.stringify(renderSections(loaded({ error: { kind: 'auth', message: 'Token is invalid or expired (HTTP 401)' } })));
  assert.ok(!/PRIVATE-TOKEN|glpat-|Bearer /i.test(html));
  assert.ok(!/PRIVATE-TOKEN/i.test(renderShell('n0nce')));
});

// ---------------------------------------------------------------------------------------------
// The page script: the clamp (§9.3) and the comment box
// ---------------------------------------------------------------------------------------------

test('script: the description clamp is handled by the script: Show More and Show Less, aria-expanded, 320 px, kept across updates, expanded when focus reaches hidden content', () => {
  const { script, style } = shellParts('n0nce');
  for (const needle of ['Show More', 'Show Less', 'aria-expanded', 'data-clamp-toggle', 'mr-description', '320']) assert.ok(script.includes(needle), needle);
  assert.match(style, /\.clamped\s*\{[^}]*max-height:\s*320px/, 'the clamp is 320 px');
  assert.match(style, /\.clamped\s*\{[^}]*overflow:\s*hidden/);
  assert.ok(script.includes('focusin'), 'content that gets focus while clipped is shown');
  assert.match(script, /hasAttribute\('data-clamp-toggle'\)\) s = '\[data-clamp-toggle\]'/, 'the toggle is found again after an update, so focus stays on it');
  assert.ok(!/innerHTML\s*=\s*[^;]*(?:Show|clamp)/i.test(script), 'the button text is set as text');
  assert.match(script, /if \(state\.expanded === true\) expanded = true;/, 'Show Less survives a hidden tab');
  assert.match(script, /change\.key === 'description'; \}\)\) applyClamp\(\);/, 'a new description is measured again');
  const sent = [...script.matchAll(/\btype\s*:\s*'([A-Za-z]+)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(sent)].sort(), ['approve', 'comment', 'merge', 'openJobLog', 'ready', 'refresh', 'unapprove', 'updateToken'], 'the clamp sends nothing');
});

test('script: the comment box keeps the draft in the script, puts it back after every update, empties it when data-posted goes up, and posts with a literal type', () => {
  const { script } = shellParts('n0nce');
  assert.match(script, /postMessage\(\{ type: 'comment', body: draft \}\)/, 'the only message with page text: what the user typed');
  assert.ok(script.includes("textarea[data-comment]") && script.includes("button[data-action=\"comment\"]"));
  assert.ok(script.includes("getAttribute('data-posted')") && /posted > postedSeen/.test(script), 'a posted comment empties the box');
  assert.match(script, /if \(cp\.box\.value !== draft\) cp\.box\.value = draft;/, 'the draft goes back as a value, never as HTML');
  assert.ok(!/innerHTML\s*=\s*[^;]*draft/.test(script), 'the draft is never parsed as HTML');
  assert.match(script, /draft\.trim\(\) === ''/, 'a blank draft is not sent, and its button is disabled');
  assert.match(
    script,
    /function sendComment\(\) \{\s*var cp = commentParts\(\);\s*if \(!cp \|\| cp\.button\.hasAttribute\('data-busy'\) \|\| draft\.trim\(\) === ''\) return;/,
    'sending checks the box, the busy marker and a blank draft first (Ctrl+Enter skips the button)',
  );
  assert.ok(script.includes("hasAttribute('data-busy')"), 'nothing is sent while a comment is being posted');
  assert.ok(/event\.key !== 'Enter' \|\| !\(event\.ctrlKey \|\| event\.metaKey\)/.test(script), 'Ctrl+Enter or Cmd+Enter posts');
  assert.ok(script.includes('COMMENT_MAX = 1000000'), 'the draft is cut to GitLab\'s limit');
  assert.match(script, /syncComment\(\);\s*var note = msg\.announce/, 'after the sections of an update are in place');
});

// ---------------------------------------------------------------------------------------------
// safeHref (§7.5, §8.2)
// ---------------------------------------------------------------------------------------------

test('safeHref keeps absolute http(s) URLs, resolves relative ones on the instance, keeps #fragments and a query-less mailto', () => {
  assert.equal(safeHref('https://example.org/a?b=1#c', BASE_URL), 'https://example.org/a?b=1#c');
  assert.equal(safeHref('http://example.org', BASE_URL), 'http://example.org/');
  assert.equal(safeHref('  https://example.org/a  ', BASE_URL), 'https://example.org/a');
  assert.equal(safeHref('/acme/api/-/issues/1', BASE_URL), `${BASE_URL}/acme/api/-/issues/1`);
  assert.equal(safeHref('relative/page', BASE_URL), `${BASE_URL}/relative/page`);
  assert.equal(safeHref('#note_12', BASE_URL), '#note_12');
  assert.equal(safeHref('mailto:x@y.example', BASE_URL), 'mailto:x@y.example');
  assert.equal(safeHref('mailto:x@y.example?attach=/etc/passwd', BASE_URL), 'mailto:x@y.example');
  assert.equal(safeHref('mailto:x@y.example#?attach=/etc/passwd', BASE_URL), 'mailto:x@y.example');
});

test('safeHref follows a sub-path install and a base URL with a trailing slash', () => {
  assert.equal(safeHref('relative/page', `${BASE_URL}/gitlab`), `${BASE_URL}/gitlab/relative/page`);
  assert.equal(safeHref('/gitlab/acme/api', `${BASE_URL}/gitlab/`), `${BASE_URL}/gitlab/acme/api`);
});

test('safeHref rejects other schemes, and addresses that leave the instance without naming a scheme', () => {
  for (const raw of [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    '  javascript:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
    'vbscript:msgbox(1)',
    'command:workbench.action.reloadWindow',
    'file:///etc/passwd',
    'vscode://danglebz.gitlab-pipelines-multi-instance/mr?url=x',
    'vscode-insiders://danglebz.gitlab-pipelines-multi-instance/mr?url=x',
    'ftp://example.org/x',
    '//evil.example/x',
    '/\\evil.example/x',
    '\\\\evil.example\\x',
    '',
    '   ',
  ]) {
    assert.equal(safeHref(raw, BASE_URL), undefined, JSON.stringify(raw));
  }
});

/** Spec §7.5, §8.2, RF-2: the only shapes an href on the page may have. */
const SAFE_HREF = /^(https?:\/\/|mailto:[^?]*$|#)/;

test('safeHref serialises a #fragment so it holds no quote, angle bracket or space', () => {
  assert.equal(safeHref('#', BASE_URL), '#');
  assert.equal(safeHref('#note_12', BASE_URL), '#note_12');
  assert.equal(safeHref('  #a b  ', BASE_URL), '#a%20b');
  assert.equal(safeHref('#"><x>', BASE_URL), '#%22%3E%3Cx%3E');
});

test('safeHref drops the query and the fragment of a mailto: link, even an empty one', () => {
  for (const raw of ['mailto:x@y.example?', 'mailto:x@y.example#', 'mailto:x@y.example?#', 'MAILTO:x@y.example?cc=a@b.example&body=x', 'mailto:x@y.example?attach=/etc/passwd#x']) {
    assert.equal(safeHref(raw, BASE_URL), 'mailto:x@y.example', JSON.stringify(raw));
  }
});

test('safeHref (F23): a mailto: whose address holds a percent-encoded ? or & is rejected, in any case, so a mail client cannot decode it into a header or a body', () => {
  for (const raw of [
    'mailto:x%3Fcc=a@b.example',
    'mailto:x%3fcc=a@b.example',
    'mailto:x@y.example%3Fbcc=evil@z.example',
    'mailto:x@y.example%26bcc=evil@z.example',
    'mailto:x@y.example%26',
    'MAILTO:x%3F@y.example',
    'mailto:x@y.example%3f',
    'mailto:%3F',
    'mailto:a@b.example,x%26bcc=c@d.example',
  ]) {
    assert.equal(safeHref(raw, BASE_URL), undefined, raw);
  }
  // Other escapes and the plain forms still pass.
  assert.equal(safeHref('mailto:x%2By@y.example', BASE_URL), 'mailto:x%2By@y.example');
  assert.equal(safeHref('mailto:x@y.example', BASE_URL), 'mailto:x@y.example');
  assert.equal(safeHref('mailto:Jane%20Doe@y.example', BASE_URL), 'mailto:Jane%20Doe@y.example');
  // ... and the same rule holds in a description link: the text stays, the href goes.
  const out = sanitizeDescription('<p><a href="mailto:x%3Fcc=a@b.example">mail</a> <a href="mailto:ok@y.example">ok</a></p>', BASE_URL);
  assert.ok(!/%3f|%26/i.test(out), out);
  assert.deepEqual(linksOf(out), [
    { href: undefined, text: 'mail' },
    { href: 'mailto:ok@y.example', text: 'ok' },
  ]);
});

test('safeHref (F30): a mailto: whose address holds a percent-encoded CR or LF is rejected, in any case, wherever it sits in the address', () => {
  for (const raw of [
    'mailto:x@y.example%0D%0ABcc:evil@z.example',
    'mailto:x@y.example%0d%0abcc:evil@z.example',
    'mailto:x@y.example%0D',
    'mailto:x@y.example%0A',
    'mailto:x@y.example%0a',
    'mailto:x@y.example%0dBcc:evil@z.example',
    'mailto:%0Ax@y.example',
    'mailto:x%0D@y.example',
    'MAILTO:x@y.example%0D%0A',
    'mailto:a@b.example,x%0Ac@d.example',
    'mailto:x@y.example%0D%0A?subject=x',
    'mailto:x@y.example%0D%0A#x',
    '  mailto:x@y.example%0d  ',
  ]) {
    assert.equal(safeHref(raw, BASE_URL), undefined, JSON.stringify(raw));
  }
  // Other control-looking escapes that are not CR or LF, and the plain forms, still pass.
  assert.equal(safeHref('mailto:x%09y@y.example', BASE_URL), 'mailto:x%09y@y.example');
  assert.equal(safeHref('mailto:x%2520y@y.example', BASE_URL), 'mailto:x%2520y@y.example');
  assert.equal(safeHref('mailto:x%2By@y.example', BASE_URL), 'mailto:x%2By@y.example');
  assert.equal(safeHref('mailto:x@y.example', BASE_URL), 'mailto:x@y.example');
  // A raw (unencoded) CR or LF is dropped by the URL parser, so the address stays on one line.
  assert.equal(safeHref('mailto:x@y.example\r\nBcc:evil@z.example', BASE_URL), 'mailto:x@y.exampleBcc:evil@z.example');
  // The same rule holds in a description link: the text stays, the href goes.
  const out = sanitizeDescription('<p><a href="mailto:x@y.example%0D%0ABcc:evil@z.example">mail</a> <a href="mailto:x@y.example%0a">lf</a> <a href="mailto:ok@y.example">ok</a></p>', BASE_URL);
  assert.ok(!/%0[ad]/i.test(out), out);
  assert.deepEqual(linksOf(out), [
    { href: undefined, text: 'mail' },
    { href: undefined, text: 'lf' },
    { href: 'mailto:ok@y.example', text: 'ok' },
  ]);
});

test('safeHref judges the parsed URL: control characters and odd slashes in front cannot hide a scheme or another host', () => {
  const prefixes = ['', ' ', '\t', '\n', '\r\n', '\u0001', '\u001f', ' ', ' ', '﻿'];
  const bodies = [
    'javascript:alert(1)',
    'data:text/html,x',
    'vbscript:x',
    'command:x',
    'vscode://x/y',
    'file:///etc/passwd',
    '//evil.example/x',
    '///evil.example/x',
    '/\\evil.example/x',
    '\\/evil.example/x',
    '\\\\evil.example\\x',
    '/\t/evil.example/x',
  ];
  for (const prefix of prefixes) {
    for (const body of bodies) {
      const out = safeHref(prefix + body, BASE_URL);
      assert.ok(out === undefined || out.startsWith(`${BASE_URL}/`), `${JSON.stringify(prefix + body)} gave ${String(out)}`);
    }
  }
  // Only the explicit schemes and the plain relative forms are accepted, so these are the whole list of what leaves the instance.
  for (const raw of ['java\u0000script:alert(1)', 'jav\tascript:alert(1)', '&#106;avascript:alert(1)', 'javascript&colon;alert(1)']) {
    const out = safeHref(raw, BASE_URL);
    assert.ok(out === undefined || out.startsWith(`${BASE_URL}/`), `${JSON.stringify(raw)} gave ${String(out)}`);
  }
});

test('safeHref only ever returns absolute http(s), a query-less mailto: or a #fragment', () => {
  const inputs = [
    'https://example.org/a?b=1#c',
    'HTTP://EXAMPLE.ORG',
    'http:evil.example',
    'https:///evil.example',
    'https://user:pw@example.org/',
    '/acme/api/-/issues/1',
    '/a b?c d#e f',
    'relative',
    '../up/../../x',
    '/.//x',
    "/it's?q='1'#'2'",
    '/"><x>',
    '?q=1',
    '#frag',
    'mailto:x@y.example?cc=z',
    'java\u0000script:alert(1)',
    '',
    ' ',
    'javascript:alert(1)',
    '//evil.example',
  ];
  for (const raw of inputs) {
    const out = safeHref(raw, BASE_URL);
    if (out === undefined) continue;
    assert.match(out, SAFE_HREF, JSON.stringify(raw));
    assert.ok(!/["<>\s]/.test(out), `no quote, angle bracket or space in ${out}`);
  }
});

test('safeHref never throws on a base URL or a value that does not parse', () => {
  assert.equal(safeHref('/x', 'not a url'), undefined);
  assert.equal(safeHref('http://', BASE_URL), undefined);
  assert.equal(safeHref('https://example.org/a', 'not a url'), 'https://example.org/a');
  for (const raw of [undefined, null, 42, {}]) assert.equal(safeHref(raw as unknown as string, BASE_URL), undefined, JSON.stringify(raw));
});


// ---------------------------------------------------------------------------------------------
// accountHref (F29): safeHref, and the result must be on the account's own origin
// ---------------------------------------------------------------------------------------------

test('accountHref keeps an absolute URL on the account origin, and resolves a relative one on it', () => {
  assert.equal(accountHref(MR_WEB_URL, BASE_URL), MR_WEB_URL);
  assert.equal(accountHref('https://gitlab.example.com/', BASE_URL), 'https://gitlab.example.com/');
  assert.equal(accountHref('https://gitlab.example.com', BASE_URL), 'https://gitlab.example.com/');
  assert.equal(accountHref('  https://gitlab.example.com/acme/api  ', BASE_URL), 'https://gitlab.example.com/acme/api');
  assert.equal(accountHref('/acme/api/-/merge_requests/1', BASE_URL), `${BASE_URL}/acme/api/-/merge_requests/1`);
  assert.equal(accountHref('relative/page', BASE_URL), `${BASE_URL}/relative/page`);
  assert.equal(accountHref('https://gitlab.example.com/acme/api/-/commit/abc?x=1#y', BASE_URL), 'https://gitlab.example.com/acme/api/-/commit/abc?x=1#y');
  // The host is compared the way the URL parser reads it: case, a default port and a trailing dot-free spelling do not matter.
  assert.equal(accountHref('https://GITLAB.EXAMPLE.COM/x', BASE_URL), 'https://gitlab.example.com/x');
  assert.equal(accountHref('https://gitlab.example.com:443/x', BASE_URL), 'https://gitlab.example.com/x');
  assert.equal(accountHref('https://gitlab.example.com/x', 'https://GitLab.Example.com/'), 'https://gitlab.example.com/x');
});

test('accountHref refuses a URL on another origin: another host, a look-alike host, a subdomain, user-info, or a backslash trick', () => {
  for (const raw of [
    'https://evil.example/acme/api',
    'https://gitlab.example.org/x',
    'https://gitlab.example.com.evil.example/x',
    'https://evil.gitlab.example.com/x',
    'https://example.com/x',
    'https://gitlab.example.com@evil.example/x',
    'https://gitlab.example.com:pw@evil.example/x',
    'https://evil.example\\@gitlab.example.com/x',
    'https://evil.example#@gitlab.example.com/',
    '//evil.example/x',
    '/\\evil.example/x',
    '\\\\evil.example\\x',
    '//gitlab.example.com.evil.example/x',
  ]) {
    assert.equal(accountHref(raw, BASE_URL), undefined, raw);
  }
});

test('accountHref refuses the same host on another port', () => {
  assert.equal(accountHref('https://gitlab.example.com:8443/x', BASE_URL), undefined);
  assert.equal(accountHref('https://gitlab.example.com:444/x', BASE_URL), undefined);
  assert.equal(accountHref('https://gitlab.example.com:8080/x', 'https://gitlab.example.com:8443'), undefined);
  assert.equal(accountHref('https://gitlab.example.com/x', 'https://gitlab.example.com:8443'), undefined, 'no port is not the base port');
  assert.equal(accountHref('https://gitlab.example.com:8443/x', 'https://gitlab.example.com:8443/'), 'https://gitlab.example.com:8443/x');
  assert.equal(accountHref('/acme/api', 'https://gitlab.example.com:8443'), 'https://gitlab.example.com:8443/acme/api', 'a relative URL keeps the base port');
});

test('accountHref refuses the other scheme: http for an https account and https for an http account', () => {
  assert.equal(accountHref('http://gitlab.example.com/x', BASE_URL), undefined);
  assert.equal(accountHref('https://gitlab.example.com/x', 'http://gitlab.example.com'), undefined);
  assert.equal(accountHref('http://gitlab.example.com/x', 'http://gitlab.example.com'), 'http://gitlab.example.com/x');
  assert.equal(accountHref('http://gitlab.example.com:80/x', 'http://gitlab.example.com'), 'http://gitlab.example.com/x', 'the default port of http');
  assert.equal(accountHref('http://gitlab.example.com:443/x', 'https://gitlab.example.com'), undefined);
  assert.equal(accountHref('/acme/api', 'http://gitlab.example.com'), 'http://gitlab.example.com/acme/api');
});

test('accountHref follows a sub-path install: the origin decides, and a relative URL resolves under the sub-path', () => {
  const base = `${BASE_URL}/gitlab`;
  assert.equal(accountHref(`${BASE_URL}/gitlab/acme/api`, base), `${BASE_URL}/gitlab/acme/api`);
  assert.equal(accountHref('relative/page', base), `${BASE_URL}/gitlab/relative/page`);
  assert.equal(accountHref('/gitlab/acme/api', `${base}/`), `${BASE_URL}/gitlab/acme/api`);
  assert.equal(accountHref('/acme/api', base), `${BASE_URL}/acme/api`, 'a root-relative URL stays on the origin, as safeHref resolves it');
  assert.equal(accountHref(`${BASE_URL}/other/path`, base), `${BASE_URL}/other/path`, 'same origin, outside the sub-path: the origin is the rule');
  assert.equal(accountHref('https://evil.example/gitlab/acme/api', base), undefined, 'the right path on the wrong host');
  assert.equal(accountHref(`${BASE_URL}:8443/gitlab/acme/api`, base), undefined);
});

test('accountHref relative to the base: a query, a fragment and dot segments stay on the account', () => {
  assert.equal(accountHref('?page=2', BASE_URL), `${BASE_URL}/?page=2`);
  assert.equal(accountHref('../../acme/api', `${BASE_URL}/gitlab/x`), `${BASE_URL}/acme/api`);
  assert.equal(accountHref('./a/./b/../c', BASE_URL), `${BASE_URL}/a/c`);
});

test('accountHref refuses mailto, a #fragment, javascript: and every other scheme, which have no account origin', () => {
  for (const raw of [
    'mailto:x@y.example',
    'mailto:jane@gitlab.example.com',
    'MAILTO:x@y.example',
    '#note_12',
    '#',
    '  #a b  ',
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'java\tscript:alert(1)',
    'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
    'vbscript:msgbox(1)',
    'command:workbench.action.reloadWindow',
    'file:///etc/passwd',
    'vscode://danglebz.gitlab-pipelines-multi-instance/mr?url=x',
    'vscode-insiders://danglebz.gitlab-pipelines-multi-instance/mr?url=x',
    'ftp://gitlab.example.com/x',
    '',
    '   ',
  ]) {
    assert.equal(accountHref(raw, BASE_URL), undefined, JSON.stringify(raw));
  }
});

test('accountHref refuses what safeHref refuses, and a value that is not a string, and a base URL that is not a URL', () => {
  for (const raw of [undefined, null, 42, {}, [], ['https://gitlab.example.com/x']]) {
    assert.equal(accountHref(raw as unknown as string, BASE_URL), undefined, show(raw));
  }
  for (const base of ['', 'not a url', 'gitlab.example.com', '/gitlab', 'mailto:x@y.example', 'javascript:alert(1)']) {
    assert.equal(accountHref('https://gitlab.example.com/x', base), undefined, `base ${JSON.stringify(base)}`);
    assert.equal(accountHref('/x', base), undefined, `base ${JSON.stringify(base)}, relative`);
  }
  // Whatever it returns is exactly what safeHref returns for that input: it only ever narrows.
  for (const raw of [MR_WEB_URL, '/acme/api', 'https://evil.example/x', 'mailto:x@y.example', '#x', 'javascript:1', 'https://gitlab.example.com:8443/x']) {
    const out = accountHref(raw, BASE_URL);
    assert.ok(out === undefined || out === safeHref(raw, BASE_URL), raw);
    if (out !== undefined) assert.equal(new URL(out).origin, new URL(BASE_URL).origin, raw);
  }
});

test('renderSections (F29): every link built from GitLab data is refused when it leaves the account origin, and the text stays', () => {
  const other = 'https://evil.example';
  const st = loaded(
    {},
    { web_url: `${other}/acme/sub/api/-/merge_requests/510`, milestone: { id: 5, title: 'v1.4', web_url: `${other}/acme/api/-/milestones/5` } },
    { pipeline: { ...PIPELINE, web_url: `${other}/acme/api/-/pipelines/5001` }, commits: [{ ...COMMIT_A, web_url: `${other}/acme/api/-/commit/${COMMIT_A.id}` }, COMMIT_B], moreCommits: true },
  );
  const s = renderSections(st);
  const all = s.banner + s.header + s.main + s.aside;
  assert.ok(!all.includes('evil.example'), 'no link to another origin anywhere on the page');
  const open = control(s.header, 'Open in GitLab');
  assert.equal(open.attrs.href, undefined);
  assert.equal(open.attrs['aria-disabled'], 'true');
  assert.deepEqual(linksOf(all).filter((l) => l.href !== undefined), [], 'no href is left at all: the pipeline, the commits (also the ones built from the merge request URL), the comments, the milestone');
  assert.match(ciText(st), /^CI ✕ failed · Pipeline #1234/, 'the pipeline stays as text');
  assert.ok(textOf(commitsOf(st)).includes('Fix retry state a1b2c3d4'));
  assert.ok(textOf(commitsOf(st)).includes('Showing the 20 most recent commits — see all in GitLab'));
  assert.ok(textOf(commentsOf(st)).includes('4 comments · View comments in GitLab'));
  assert.equal(textOf(asideSection(st, 'milestone')), 'Milestone v1.4');
  // The same data on the account origin links as before.
  assert.equal(control(renderSections(loaded()).header, 'Open in GitLab').attrs.href, MR_WEB_URL);
});

test('renderSections (F29): each kind of link is judged on its own, by origin, port and scheme', () => {
  // Another host, another port, and http for an https account all give a plain pipeline name, and the other links stay.
  for (const web_url of ['https://evil.example/p/1', `${BASE_URL}:8443/acme/api/-/pipelines/5001`, 'http://gitlab.example.com/acme/api/-/pipelines/5001', 'mailto:x@y.example', '#pipeline']) {
    const st = loaded({}, {}, { pipeline: { ...PIPELINE, web_url } });
    assert.ok(!controlsOf(ciOf(st)).some((c) => c.tag === 'a'), web_url);
    assert.equal(control(renderSections(st).header, 'Open in GitLab').attrs.href, MR_WEB_URL, `${web_url}: the merge request link is not affected`);
  }
  for (const web_url of ['https://evil.example/m/5', `${BASE_URL}:8443/m/5`, 'http://gitlab.example.com/m/5', 'mailto:x@y.example', '#m']) {
    const aside = asideSection(loaded({}, { milestone: { id: 5, title: 'v1.4', web_url } }), 'milestone');
    assert.equal(textOf(aside), 'Milestone v1.4');
    assert.ok(!/<a\b/.test(aside), web_url);
  }
  // A commit link on another origin is replaced by the one built from the account's own merge request URL.
  const commit = commitsOf(loaded({}, {}, { commits: [{ ...COMMIT_A, web_url: 'https://evil.example/c/1' }] }));
  assert.equal(control(commit, 'Fix retry state').attrs.href, `${BASE_URL}/acme/sub/api/-/commit/${COMMIT_A.id}`);
  assert.ok(!commit.includes('evil.example'));
  // Comments, the commits link and Open in GitLab follow the merge request URL.
  for (const web_url of ['https://evil.example/acme/sub/api/-/merge_requests/510', `${BASE_URL}:8443/acme/sub/api/-/merge_requests/510`, 'http://gitlab.example.com/acme/sub/api/-/merge_requests/510']) {
    const st = loaded({}, { web_url }, { commits: [COMMIT_A], moreCommits: true });
    assert.ok(!/<a\b/.test(commentsOf(st)), web_url);
    assert.equal(control(renderSections(st).header, 'Open in GitLab').attrs.href, undefined, web_url);
    assert.equal(control(renderSections(st).header, 'Open in GitLab').attrs['aria-disabled'], 'true', web_url);
    assert.ok(!controlsOf(commitsOf(st)).some((c) => c.text.startsWith('Showing the 20 most recent commits')), web_url);
    const long = sectionOf(renderSections(loaded({}, { web_url, description_html: `<p>${'h'.repeat(LIMIT + 1)}</p>`, description: 'src' })).main, 'description');
    assert.ok(textOf(long).includes('Description too long — see it in GitLab') && !/<a\b/.test(long), `${web_url}: the "too long" link`);
  }
  // A relative URL resolves on the account, so it passes; a sub-path account keeps its own origin too.
  assert.equal(control(renderSections(loaded({}, { web_url: '/acme/sub/api/-/merge_requests/510' })).header, 'Open in GitLab').attrs.href, MR_WEB_URL);
  const subPath = loaded({ baseUrl: `${BASE_URL}/gitlab` }, { web_url: `${BASE_URL}/gitlab/acme/sub/api/-/merge_requests/510` });
  assert.equal(control(renderSections(subPath).header, 'Open in GitLab').attrs.href, `${BASE_URL}/gitlab/acme/sub/api/-/merge_requests/510`);
});

test('renderSections (F29): the Open in GitLab button in the error panel needs webUrl on the account origin', () => {
  for (const kind of ['notFound', 'notJson'] as const) {
    const panel = (webUrl: string): string => renderSections(loading({ webUrl, error: { kind, message: 'x' } })).main;
    for (const bad of ['https://evil.example/acme/sub/api/-/merge_requests/510', `${BASE_URL}:8443/acme/sub/api/-/merge_requests/510`, 'http://gitlab.example.com/acme/sub/api/-/merge_requests/510']) {
      const html = panel(bad);
      assert.ok(!controlsOf(html).some((c) => c.text === 'Open in GitLab'), `${kind}: ${bad}`);
      assert.ok(!/evil\.example|:8443|http:\/\//.test(html), bad);
    }
    assert.equal(control(panel(MR_WEB_URL), 'Open in GitLab').attrs.href, MR_WEB_URL, kind);
  }
});

test('renderSections (F29): links inside the sanitized description keep safeHref, so an external link there still works', () => {
  const html = '<p><a href="https://docs.example.org/guide">docs</a> <a href="http://gitlab.example.com/a">http</a> <a href="mailto:ok@y.example">mail</a> <a href="#top">top</a> <a href="/acme/api/-/issues/1">issue</a></p>';
  const hrefs = linksOf(descOf(withDescription(html))).map((l) => l.href);
  assert.deepEqual(hrefs, ['https://docs.example.org/guide', 'http://gitlab.example.com/a', 'mailto:ok@y.example', '#top', `${BASE_URL}/acme/api/-/issues/1`]);
});

// ---------------------------------------------------------------------------------------------
// sanitizeDescription (§8.2, AC-8, RF-2, R13)
// ---------------------------------------------------------------------------------------------

/** Spec §8.2 allowlists. `rel` is the one attribute the sanitizer adds itself. */
const ALLOWED_TAGS = new Set([
  ...['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'del', 's', 'ins', 'sub', 'sup', 'blockquote', 'code', 'pre', 'kbd'],
  ...['ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a', 'span', 'details', 'summary'],
]);
const ALLOWED_ATTRS: Record<string, readonly string[]> = {
  a: ['href', 'title', 'rel'],
  th: ['align', 'colspan', 'rowspan'],
  td: ['align', 'colspan', 'rowspan'],
  ol: ['start'],
  code: ['lang'],
  pre: ['lang'],
  details: ['open'],
};
const VOID_TAGS = new Set(['br', 'hr']);

interface OutTag {
  closing: boolean;
  name: string;
  attrs: Record<string, string>;
}

const TAG_IN_OUTPUT = /<(\/?)([a-z][a-z0-9-]*)((?:\s+[^\s"'<>/=]+(?:="[^"]*")?)*)\s*\/?>/gi;
const tagsOf = (out: string): OutTag[] => [...out.matchAll(TAG_IN_OUTPUT)].map((m) => ({ closing: m[1] === '/', name: m[2].toLowerCase(), attrs: attrsOf(m[3]) }));
const countOf = (out: string, needle: string): number => out.split(needle).length - 1;
const linksOf = (out: string): Array<{ href: string | undefined; text: string }> => controlsOf(out).filter((c) => c.tag === 'a').map((c) => ({ href: c.attrs.href, text: c.text }));

/** What every sanitized string must satisfy: only allowed tags and attributes, safe hrefs, balanced, no link in a link, no stray `<`. */
function assertInert(out: string, label: string): void {
  assert.ok(!out.replace(TAG_IN_OUTPUT, '').includes('<'), `${label}: a raw < outside a tag in ${out.slice(0, 200)}`);
  const open: string[] = [];
  for (const tag of tagsOf(out)) {
    assert.ok(ALLOWED_TAGS.has(tag.name), `${label}: <${tag.name}> is not allowed`);
    if (tag.closing) {
      assert.equal(open.pop(), tag.name, `${label}: </${tag.name}> closes the wrong element`);
      continue;
    }
    for (const attr of Object.keys(tag.attrs)) assert.ok((ALLOWED_ATTRS[tag.name] ?? []).includes(attr), `${label}: ${attr} is not allowed on <${tag.name}>`);
    if (tag.attrs.href !== undefined) assert.match(tag.attrs.href, SAFE_HREF, `${label}: href ${tag.attrs.href}`);
    if (tag.name === 'a') {
      assert.equal(tag.attrs.rel, 'noopener noreferrer', `${label}: every link gets rel`);
      assert.ok(!open.includes('a'), `${label}: a link inside a link`);
    }
    if (!VOID_TAGS.has(tag.name)) open.push(tag.name);
  }
  assert.deepEqual(open, [], `${label}: unclosed elements`);
}

test('sanitizeDescription keeps the allowed tags and the allowed attributes, with their values', () => {
  const tags = [...ALLOWED_TAGS].filter((t) => !VOID_TAGS.has(t));
  const out = sanitizeDescription(tags.map((t) => `<${t}>x</${t}>`).join('') + '<br><hr>', BASE_URL);
  assertInert(out, 'every allowed tag');
  assert.deepEqual(
    new Set(tagsOf(out).map((t) => t.name)),
    ALLOWED_TAGS,
    'every allowed tag survives',
  );

  const table = '<table><thead><tr><th align="left" colspan="2">h</th></tr></thead><tbody><tr><td rowspan="2" align="right">c</td></tr></tbody></table>';
  assert.equal(sanitizeDescription(table, BASE_URL), table);
  assert.equal(sanitizeDescription('<ol start="3"><li>i</li></ol>', BASE_URL), '<ol start="3"><li>i</li></ol>');
  assert.equal(sanitizeDescription('<pre lang="js"><code lang="js">x</code></pre>', BASE_URL), '<pre lang="js"><code lang="js">x</code></pre>');
  assert.match(sanitizeDescription('<details open><summary>s</summary>x</details>', BASE_URL), /^<details open(?:="")?><summary>s<\/summary>x<\/details>$/);
  assert.equal(sanitizeDescription('<p>a<br>b</p>', BASE_URL).replace(' />', '>'), '<p>a<br>b</p>');
});

test('sanitizeDescription drops every other attribute, class, style, id, data-* and event handler included', () => {
  assert.equal(
    sanitizeDescription('<p class="x" style="color:red" id="y" data-z="1" onclick="alert(1)" align="center">t</p><span class="a" style="b" title="t">s</span>', BASE_URL),
    '<p>t</p><span>s</span>',
  );
  assert.equal(sanitizeDescription('<ol type="a" reversed class="c"><li value="4" id="i">i</li></ol>', BASE_URL), '<ol><li>i</li></ol>');
  assert.equal(sanitizeDescription('<th style="x" bgcolor="red" width="9">h</th>', BASE_URL), '<th>h</th>');
  assert.equal(sanitizeDescription('<code class="language-js" data-lang="js">c</code><pre class="code highlight" v-pre="true">p</pre>', BASE_URL), '<code>c</code><pre>p</pre>');
  assert.equal(sanitizeDescription('<details class="d" id="i" ontoggle="alert(1)"><summary class="s">s</summary></details>', BASE_URL), '<details><summary>s</summary></details>');
});

test('sanitizeDescription drops a tag that is not allowed and keeps its text', () => {
  assert.equal(sanitizeDescription('<div class="a"><u>u</u> <mark>m</mark> <font color="red">f</font><center>c</center></div>', BASE_URL), 'u m fc');
  assert.equal(sanitizeDescription('<p>ok <gl-emoji data-name="smile">😄</gl-emoji></p>', BASE_URL), '<p>ok 😄</p>');
  assert.equal(sanitizeDescription('<ul class="task-list"><li><input type="checkbox" disabled> todo</li></ul>', BASE_URL), '<ul><li> todo</li></ul>');
});

test('sanitizeDescription keeps text as text: entities stay escaped, and markup written as entities does not become markup', () => {
  const out = sanitizeDescription('<p>&lt;script&gt;alert(1)&lt;/script&gt; &amp; "q" \'s\'</p>', BASE_URL);
  assertInert(out, 'entities');
  assert.ok(!out.includes('<script'), out);
  assert.equal(textOf(out), '<script>alert(1)</script> & "q" \'s\'');
});

test('sanitizeDescription gives an empty string for an empty description', () => {
  assert.equal(sanitizeDescription('', BASE_URL), '');
});

// Links ---------------------------------------------------------------------------------------

test('sanitizeDescription rewrites every link through safeHref, keeps only href and title, and adds rel="noopener noreferrer"', () => {
  const out = sanitizeDescription(
    '<a href="https://example.org/a?x=1&amp;y=2" title="T" target="_blank" onclick="alert(1)" class="c" id="i" name="n">ext</a> ' +
      '<a href="/acme/api/-/issues/1">rel</a> <a href="#note_1">frag</a> <a href="mailto:x@y.example?attach=/etc/passwd">mail</a>',
    BASE_URL,
  );
  assertInert(out, 'links');
  assert.deepEqual(linksOf(out), [
    { href: 'https://example.org/a?x=1&y=2', text: 'ext' },
    { href: `${BASE_URL}/acme/api/-/issues/1`, text: 'rel' },
    { href: '#note_1', text: 'frag' },
    { href: 'mailto:x@y.example', text: 'mail' },
  ]);
  assert.equal(controlsOf(out)[0].attrs.title, 'T');
  assert.ok(!/target|onclick|class=|\sid=|name=/.test(out), out);
});

test('sanitizeDescription follows a sub-path install for relative links', () => {
  const out = sanitizeDescription('<a href="/gitlab/acme/api">r</a> <a href="page">p</a>', `${BASE_URL}/gitlab`);
  assert.deepEqual(linksOf(out), [
    { href: `${BASE_URL}/gitlab/acme/api`, text: 'r' },
    { href: `${BASE_URL}/gitlab/page`, text: 'p' },
  ]);
});

test('sanitizeDescription keeps the text of a link whose href safeHref rejects, without an href and still with rel', () => {
  const out = sanitizeDescription('<a href="javascript:alert(1)">j</a><a>none</a><a href="" title="">empty</a>', BASE_URL);
  assertInert(out, 'rejected links');
  assert.deepEqual(linksOf(out), [
    { href: undefined, text: 'j' },
    { href: undefined, text: 'none' },
    { href: undefined, text: 'empty' },
  ]);
  assert.ok(!/title/.test(out), 'an empty title is dropped');
});

test('sanitizeDescription never leaves a link inside a link: the parser closes an <a> when another opens, so they end up side by side', () => {
  const nested = sanitizeDescription('<a href="/a">1<a href="/b">2</a>3</a>', BASE_URL);
  assertInert(nested, 'nested links');
  assert.deepEqual(linksOf(nested), [
    { href: `${BASE_URL}/a`, text: '1' },
    { href: `${BASE_URL}/b`, text: '2' },
  ]);
  const deeper = sanitizeDescription('<a href="/a"><b>x<a href="/b"><i>y</i></a></b></a>', BASE_URL);
  assertInert(deeper, 'deeper nested links');
  assert.ok(textOf(deeper).includes('x') && textOf(deeper).includes('y'));
});

// Images --------------------------------------------------------------------------------------

test('sanitizeDescription turns an image into a link "Image: <alt or file name>"', () => {
  const alt = sanitizeDescription('<img src="/uploads/aa/shot.png" alt="Screenshot">', BASE_URL);
  assertInert(alt, 'image with alt');
  assert.deepEqual(linksOf(alt), [{ href: `${BASE_URL}/uploads/aa/shot.png`, text: 'Image: Screenshot' }]);
  assert.ok(!alt.includes('<img'));

  assert.deepEqual(linksOf(sanitizeDescription('<img src="/uploads/aa/shot.png">', BASE_URL)), [{ href: `${BASE_URL}/uploads/aa/shot.png`, text: 'Image: shot.png' }]);
  assert.deepEqual(linksOf(sanitizeDescription('<img src="/uploads/aa/my%20shot.png?width=40#x" alt="  ">', BASE_URL)), [{ href: `${BASE_URL}/uploads/aa/my%20shot.png?width=40#x`, text: 'Image: my shot.png' }]);
  assert.deepEqual(linksOf(sanitizeDescription('<img src="https://tracker.example/pixel.gif" alt="">', BASE_URL)), [{ href: 'https://tracker.example/pixel.gif', text: 'Image: pixel.gif' }]);
  assert.deepEqual(linksOf(sanitizeDescription('<img src="https://example.org/">', BASE_URL)), [{ href: 'https://example.org/', text: 'Image' }]);
});

test('sanitizeDescription escapes the alt text of an image', () => {
  const out = sanitizeDescription('<img src="/x.png" alt="a &lt;b&gt; &amp; &quot;c&quot;\n d">', BASE_URL);
  assertInert(out, 'alt text');
  assert.deepEqual(linksOf(out), [{ href: `${BASE_URL}/x.png`, text: 'Image: a <b> & "c" d' }]);
  assert.ok(!out.includes('<b>'));
});

test('sanitizeDescription uses data-src for a lazy-loaded image whose src is a data: placeholder', () => {
  const out = sanitizeDescription(
    '<img class="lazy" data-src="/uploads/abc/screen.png" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" alt="screen">',
    BASE_URL,
  );
  assertInert(out, 'lazy image');
  assert.deepEqual(linksOf(out), [{ href: `${BASE_URL}/uploads/abc/screen.png`, text: 'Image: screen' }]);
  assert.ok(!out.includes('data:') && !out.includes('<img'), out);
});

test('sanitizeDescription gives plain text, no link, when the image URL is rejected', () => {
  for (const [input, text] of [
    ['<img src="javascript:alert(1)" alt="x">', 'Image: x'],
    ['<img src="data:image/png;base64,AAAA" alt="pixel">', 'Image: pixel'],
    ['<img src="data:image/png;base64,AAAA">', 'Image'],
    ['<img src="//evil.example/p.png" alt="p">', 'Image: p'],
    ['<img src="vscode://x/y" alt="v">', 'Image: v'],
    ['<img alt="no source">', 'Image: no source'],
  ] as const) {
    const out = sanitizeDescription(input, BASE_URL);
    assertInert(out, input);
    assert.equal(textOf(out), text, input);
    assert.ok(!out.includes('<a') && !out.includes('data:') && !out.includes('javascript') && !out.includes('evil.example'), out);
  }
});

test('sanitizeDescription keeps the text around an image, whether the image became a link or plain text', () => {
  for (const src of ['/x.png', 'javascript:alert(1)']) {
    const out = sanitizeDescription(`<p>before <img src="${src}" alt="i"> after</p>`, BASE_URL);
    assertInert(out, src);
    assert.equal(textOf(out), 'before Image: i after', src);
  }
});

test('sanitizeDescription unwraps an <a> whose only child is an image, so one "Image: …" link remains', () => {
  const lazy = sanitizeDescription(
    '<a class="no-attachment-icon" href="/uploads/abc/screen.png" target="_blank" rel="noopener noreferrer" data-canonical-src="/uploads/abc/screen.png">' +
      '<img class="lazy" data-src="/uploads/abc/screen.png" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" alt="screen" data-canonical-src="/uploads/abc/screen.png"></a>',
    BASE_URL,
  );
  assertInert(lazy, 'lazy image in a link');
  assert.equal(countOf(lazy, '<a'), 1, lazy);
  assert.deepEqual(linksOf(lazy), [{ href: `${BASE_URL}/uploads/abc/screen.png`, text: 'Image: screen' }]);
  assert.ok(!lazy.includes('<img') && !lazy.includes('data:'));

  // The link is unwrapped first, so the target is the image, not the old link.
  const badge = sanitizeDescription('<a href="https://ci.example.com/pipelines/1">\n  <img src="/badge.svg" alt="build">\n</a>', BASE_URL);
  assertInert(badge, 'badge');
  assert.deepEqual(linksOf(badge), [{ href: `${BASE_URL}/badge.svg`, text: 'Image: build' }]);

  // Unwrapped first, then the image is judged on its own: a rejected image URL leaves plain text and no link at all.
  const rejected = sanitizeDescription('<a href="/acme/api"><img src="javascript:alert(1)" alt="x"></a>', BASE_URL);
  assertInert(rejected, 'rejected image in a link');
  assert.equal(textOf(rejected), 'Image: x');
  assert.ok(!rejected.includes('<a'), rejected);
});

test('sanitizeDescription closes every tag that follows an unwrapped link with its own name', () => {
  const mixed = sanitizeDescription(
    '<a href="/a"><img src="/1.png" alt="one"></a><a href="/b"><img src="/2.png" alt="two"></a> mid <a href="/c">t</a><p>x</p><a href="/d">u</a>' +
      '<ul><li><a href="/e"><img src="/3.png" alt="three"></a></li><li><a href="/f">v</a></li></ul><p><b>bold</b></p>',
    BASE_URL,
  );
  assertInert(mixed, 'mixed');
  assert.deepEqual(linksOf(mixed), [
    { href: `${BASE_URL}/1.png`, text: 'Image: one' },
    { href: `${BASE_URL}/2.png`, text: 'Image: two' },
    { href: `${BASE_URL}/c`, text: 't' },
    { href: `${BASE_URL}/d`, text: 'u' },
    { href: `${BASE_URL}/3.png`, text: 'Image: three' },
    { href: `${BASE_URL}/f`, text: 'v' },
  ]);
  assert.ok(!mixed.includes('x-removed'), mixed);
  assert.ok(mixed.endsWith('<p><b>bold</b></p>'), mixed);
});

test('sanitizeDescription keeps the outer link and writes the image as plain text when the link holds more than the image', () => {
  for (const input of [
    '<a href="/acme/api">see <img src="/x.png" alt="i"> here</a>',
    '<a href="/acme/api"><img src="/x.png" alt="i"><img src="/y.png" alt="j"></a>',
    '<a href="/acme/api"><span><img src="/x.png" alt="i"></span></a>',
    '<a href="/acme/api"><b>bold</b><img src="/x.png" alt="i"></a>',
  ]) {
    const out = sanitizeDescription(input, BASE_URL);
    assertInert(out, input);
    assert.equal(countOf(out, '<a'), 1, out);
    assert.deepEqual(
      linksOf(out).map((l) => l.href),
      [`${BASE_URL}/acme/api`],
      input,
    );
    assert.ok(textOf(out).includes('Image: i'), out);
  }
});

test('sanitizeDescription drops a <picture> and everything in it, images included', () => {
  const out = sanitizeDescription('<p>a</p><picture><source srcset="https://evil.example/p"><img src="/x.png" alt="inner"></picture><p>b</p>', BASE_URL);
  assert.equal(out, '<p>a</p><p>b</p>');
});

// Dropped with their content ---------------------------------------------------------------

test('sanitizeDescription drops each of these tags with its content and keeps what is around them', () => {
  const withContent = ['script', 'style', 'iframe', 'object', 'form', 'button', 'textarea', 'select', 'svg', 'math', 'video', 'audio', 'picture', 'noscript'];
  const withoutContent = ['embed', 'input', 'source', 'link', 'meta', 'base'];
  for (const tag of withContent) {
    for (const name of [tag, tag.toUpperCase()]) {
      const out = sanitizeDescription(`<p>a</p><${name} src="https://evil.example/x" onload="alert(1)">SECRET <b>bold</b> <a href="/x">link</a></${name}><p>b</p>`, BASE_URL);
      assert.equal(out, '<p>a</p><p>b</p>', name);
    }
  }
  for (const tag of withoutContent) {
    const out = sanitizeDescription(`<p>a</p><${tag} src="https://evil.example/x" href="https://evil.example/y" content="x" http-equiv="refresh"><p>b</p>`, BASE_URL);
    assert.equal(out, '<p>a</p><p>b</p>', tag);
  }
});

test('sanitizeDescription drops the content of an unclosed script, and of markup nested in a dropped tag', () => {
  const unclosed = sanitizeDescription('<p>unclosed <b>bold <script>alert(1)', BASE_URL);
  assertInert(unclosed, 'unclosed');
  assert.equal(unclosed, '<p>unclosed <b>bold </b></p>');
  const nested = sanitizeDescription('<form><select><option>SEL</option></select><div><p>P-TEXT</p></div></form><p>after</p>', BASE_URL);
  assert.equal(nested, '<p>after</p>');
  const svg = sanitizeDescription('<svg onload=alert(1)><circle r="5"></circle><style>*{}</style></svg><math><mi>M</mi></math><p>s</p>', BASE_URL);
  assert.equal(svg, '<p>s</p>');
});

// RF-2: the hostile list ----------------------------------------------------------------------

test('RF-2: a hostile description renders inert, input by input', () => {
  const corpus: Array<{ name: string; input: string; check: (out: string) => void }> = [
    { name: '<script>', input: '<p>before</p><script>alert(1)</script><p>after</p>', check: (out) => assert.equal(out, '<p>before</p><p>after</p>') },
    {
      name: 'onerror on an image',
      input: '<img src=x onerror=alert(1)>',
      check: (out) => {
        assert.deepEqual(linksOf(out), [{ href: `${BASE_URL}/x`, text: 'Image: x' }]);
        assert.ok(!/onerror|<img/.test(out));
      },
    },
    { name: 'javascript: link', input: '<a href="javascript:alert(1)">click</a>', check: (out) => assert.deepEqual(linksOf(out), [{ href: undefined, text: 'click' }]) },
    {
      name: 'javascript: link written with a tab, a newline, upper case, entities or leading control characters',
      input:
        '<a href="java&#9;script:alert(1)">t</a><a href="jav&#x0A;ascript:alert(1)">n</a><a href="JaVaScRiPt:alert(1)">u</a><a href="&#106;avascript:alert(1)">e</a>' +
        '<a href="&#1;javascript:alert(1)">c</a><a href=" \tjavascript:alert(1)">w</a><a href="javascript&colon;alert(1)">k</a>',
      check: (out) => {
        assert.ok(!/javascript/i.test(out), out);
        for (const link of linksOf(out)) assert.ok(link.href === undefined || link.href.startsWith(`${BASE_URL}/`), `${link.text}: ${String(link.href)}`);
      },
    },
    { name: '<iframe>', input: '<p>a</p><iframe src="https://evil.example/x">FRAME-TEXT</iframe><p>b</p>', check: (out) => assert.equal(out, '<p>a</p><p>b</p>') },
    { name: '<iframe srcdoc>', input: '<iframe srcdoc="<script>alert(1)</script>"></iframe><iframe>&lt;img src=x onerror=alert(1)&gt;</iframe><p>t</p>', check: (out) => assert.equal(out, '<p>t</p>') },
    {
      name: '<form> with an input and a button',
      input: '<form action="https://evil.example/steal"><input name="token" value="x"><button>PRESS-ME</button></form><p>t</p>',
      check: (out) => assert.equal(out, '<p>t</p>'),
    },
    { name: '<style>', input: '<style>body{background:url(https://evil.example/px)}</style><p>t</p>', check: (out) => assert.equal(out, '<p>t</p>') },
    { name: '<svg onload>', input: '<svg onload=alert(1)><circle r="5"></circle></svg><p>s</p>', check: (out) => assert.equal(out, '<p>s</p>') },
    { name: 'command: link', input: '<a href="command:workbench.action.reloadWindow">run</a>', check: (out) => assert.deepEqual(linksOf(out), [{ href: undefined, text: 'run' }]) },
    { name: 'vscode: link', input: '<a href="vscode://danglebz.gitlab-pipelines-multi-instance/mr?url=x">v</a><a href="vscode-insiders://x/y">i</a>', check: (out) => assert.deepEqual(linksOf(out), [{ href: undefined, text: 'v' }, { href: undefined, text: 'i' }]) },
    { name: 'data: link', input: '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">d</a>', check: (out) => assert.deepEqual(linksOf(out), [{ href: undefined, text: 'd' }]) },
    { name: 'other schemes', input: '<a href="vbscript:msgbox(1)">v</a><a href="file:///etc/passwd">f</a><a href="ftp://example.org/x">t</a><a href="blob:https://example.org/x">b</a>', check: (out) => assert.deepEqual(linksOf(out).map((l) => l.href), [undefined, undefined, undefined, undefined]) },
    { name: '<base>', input: '<base href="https://evil.example/"><a href="/x">x</a>', check: (out) => assert.deepEqual(linksOf(out), [{ href: `${BASE_URL}/x`, text: 'x' }]) },
    { name: '<meta http-equiv>', input: '<meta http-equiv="refresh" content="0;url=https://evil.example"><p>t</p>', check: (out) => assert.equal(out, '<p>t</p>') },
    { name: '//evil.example', input: '<a href="//evil.example/x">p</a>', check: (out) => assert.deepEqual(linksOf(out), [{ href: undefined, text: 'p' }]) },
    { name: '/\\evil.example', input: '<a href="/\\evil.example/x">b</a>', check: (out) => assert.deepEqual(linksOf(out), [{ href: undefined, text: 'b' }]) },
    { name: '\\\\evil.example', input: '<a href="\\\\evil.example\\x">u</a>', check: (out) => assert.deepEqual(linksOf(out), [{ href: undefined, text: 'u' }]) },
    {
      name: 'mailto: with a query',
      input: '<a href="mailto:x@y.example?attach=/etc/passwd">m</a>',
      check: (out) => {
        assert.deepEqual(linksOf(out), [{ href: 'mailto:x@y.example', text: 'm' }]);
        assert.ok(!out.includes('/etc/passwd') && !out.includes('attach'));
      },
    },
    {
      name: 'elements that load or run: object, embed, video, audio, source, picture, link, textarea, select, math',
      input:
        '<object data="https://evil.example/o"></object><embed src="https://evil.example/e"><video src="https://evil.example/v"></video><audio src="https://evil.example/a"></audio>' +
        '<picture><source srcset="https://evil.example/p"></picture><link rel="stylesheet" href="https://evil.example/x.css"><textarea>TA-TEXT</textarea><select><option>SEL-TEXT</option></select><math><mi>M-TEXT</mi></math><p>t</p>',
      check: (out) => assert.equal(out, '<p>t</p>'),
    },
    {
      name: 'event handlers and styling attributes on allowed tags',
      input: '<p onclick="alert(1)" style="color:red" class="x" id="y" data-z="1" onmouseover="alert(2)">t</p><a href="/x" onfocus="alert(1)" autofocus style="x">a</a>',
      check: (out) => assert.deepEqual(linksOf(out), [{ href: `${BASE_URL}/x`, text: 'a' }]),
    },
    {
      name: 'a quote in an attribute value',
      input: '<a href="/x" title="&quot; onmouseover=&quot;alert(1)">q</a>',
      check: (out) => assert.equal(controlsOf(out)[0].attrs.title, '" onmouseover="alert(1)', 'the quote stays inside the title'),
    },
    { name: 'a quote in an attribute name or in an unquoted value', input: '<p "onclick=alert(1)" a=\'b" onmouseover=alert(1) x="\'>t</p>', check: (out) => assert.ok(out.startsWith('<p>t</p>'), out) },
    { name: 'noscript with a breakout', input: '<noscript><p title="</noscript><img src=x onerror=alert(1)>">x</p></noscript><p>t</p>', check: (out) => assert.ok(!/onerror|<img/.test(out), out) },
    { name: 'a style element inside svg', input: '<svg><style><img src=x onerror=alert(1)></style></svg><p>t</p>', check: (out) => assert.equal(out, '<p>t</p>') },
    { name: 'tags written as entities', input: '<p>&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(1)&gt;</p>', check: (out) => assert.ok(!out.includes('<script') && !out.includes('<img'), out) },
    { name: 'unclosed markup', input: '<p>unclosed <b>bold <script>alert(1)', check: (out) => assert.ok(!out.includes('alert(1)') && !out.includes('<script'), out) },
    { name: 'a relative link on the instance', input: '<a href="/acme/api/-/issues/1">i</a>', check: (out) => assert.deepEqual(linksOf(out), [{ href: `${BASE_URL}/acme/api/-/issues/1`, text: 'i' }]) },
    { name: 'a link with a user name in the URL', input: '<a href="https://gitlab.example.com@evil.example/x">u</a>', check: (out) => assert.ok(linksOf(out)[0].href?.startsWith('https://')) },
  ];
  for (const { name, input, check } of corpus) {
    const out = sanitizeDescription(input, BASE_URL);
    assertInert(out, name);
    check(out);
  }
});

test('RF-2: a description of unclosed tags, 19,999 deep (the most R13 lets through), is cut at 100 levels and does not throw', () => {
  const out = sanitizeDescription(`${'<b>'.repeat(19_999)}deep`, BASE_URL);
  assertInert(out, 'unclosed');
  assert.ok(out.includes('deep'));
  assert.equal(countOf(out, '<b>'), 100);
});

test('RF-2: a description nested far beyond 100 levels is cut at 100 levels and does not throw', () => {
  for (const [open, close, name] of [['<blockquote>', '</blockquote>', 'blockquote'], ['<b>', '</b>', 'b'], ['<span>', '</span>', 'span'], ['<details>', '</details>', 'details']] as const) {
    const depth = 9_999; // 19,998 "<": under R13's 20,000, so the sanitizer really runs
    const input = open.repeat(depth) + 'deep' + close.repeat(depth);
    assert.ok(input.length <= 262_144 && countOf(input, '<') <= 20_000);
    const out = sanitizeDescription(input, BASE_URL);
    assert.ok(out.includes('deep'), name);
    assert.ok(countOf(out, `<${name}`) <= 100, `${name}: nestingLimit 100, got ${countOf(out, `<${name}`)} levels`);
    assertInert(out, name);
  }
});

// R13: the size cap and the memo -----------------------------------------------------------------

const LIMIT = 262_144;

test('R13: a description over 262,144 characters is not parsed: it comes back as escaped text, cut to the limit, in a <pre>', () => {
  const input = `<p onclick="alert(1)">${'<b>y'.repeat(LIMIT)}</p>`;
  const out = sanitizeDescription(input, BASE_URL);
  const pre = /^<pre>([^<]*)<\/pre>$/.exec(out);
  assert.ok(pre, 'one <pre> with escaped text only');
  assert.equal(decode(pre[1]).length, LIMIT);
  assert.ok(decode(pre[1]).startsWith('<p onclick="alert(1)"><b>y'), 'the markup is shown as text, not parsed');
});

test('R13: a description with more than 20,000 "<" is not parsed either, however short it is', () => {
  const input = `<p>${'<b>'.repeat(10_000)}x</p>`; // 10,001 "<" plus the closing tag's: under the limit, still parsed
  assert.ok(sanitizeDescription(input, BASE_URL).startsWith('<p><b>'));

  const dense = `<p onclick="alert(1)">${'<i>'.repeat(20_000)}`; // 20,001 "<"
  assert.equal(countOf(dense, '<'), 20_001);
  const out = sanitizeDescription(dense, BASE_URL);
  const pre = /^<pre>([^<]*)<\/pre>$/.exec(out);
  assert.ok(pre, 'one <pre> with escaped text only');
  assert.equal(decode(pre[1]), dense, 'the text is shown whole (it is under the size limit) and as text');
});

test('R13: exactly 20,000 "<" is still sanitized, and 20,001 is not', () => {
  const rows = (n: number): string => '<p>x</p>'.repeat(n / 2); // two "<" per row
  const at = rows(20_000);
  assert.equal(countOf(at, '<'), 20_000);
  assert.ok(at.length < LIMIT);
  assert.ok(sanitizeDescription(at, BASE_URL).startsWith('<p>x</p>'), 'parsed');
  const over = `${rows(20_000)}<`;
  assert.equal(countOf(over, '<'), 20_001);
  assert.ok(sanitizeDescription(over, BASE_URL).startsWith('<pre>'), 'plain');
});

test('R13: a description over the "<" limit is not kept in the memo and never reaches the sanitizer', () => {
  const defaults = sanitizeHtml.defaults as { textFilter?: (text: string) => string };
  let runs = 0;
  defaults.textFilter = (text) => {
    runs += 1;
    return text;
  };
  try {
    for (let n = 0; n < 3; n++) sanitizeDescription(`${'<i>'.repeat(20_001)}${n}`, BASE_URL);
    assert.equal(runs, 0);
  } finally {
    delete defaults.textFilter;
  }
});

test('R13: exactly 262,144 characters is still sanitized', () => {
  const input = `<p>${'h'.repeat(LIMIT - '<p></p>'.length)}</p>`;
  assert.equal(input.length, LIMIT);
  const out = sanitizeDescription(input, BASE_URL);
  assert.ok(out.startsWith('<p>hhhh') && out.endsWith('</p>'), out.slice(0, 20));
});

test('R13: sanitizeDescription is memoized by (html, baseUrl) and keeps the last 20 entries', () => {
  // Counts the real sanitizer runs: sanitize-html applies its `defaults` to every call that does not set the option itself, and each text node reaches `textFilter` once.
  const defaults = sanitizeHtml.defaults as { textFilter?: (text: string) => string };
  let runs = 0;
  defaults.textFilter = (text) => {
    runs += 1;
    return text;
  };
  try {
    const tag = Math.random().toString(36).slice(2);
    const page = (n: number): string => `<p>memo ${tag} ${n}</p>`;

    const first = sanitizeDescription(page(0), BASE_URL);
    assert.equal(runs, 1);
    assert.equal(sanitizeDescription(page(0), BASE_URL), first);
    assert.equal(runs, 1, 'the same (html, baseUrl) comes from the memo');
    sanitizeDescription(page(0), `${BASE_URL}/other`);
    assert.equal(runs, 2, 'the same html under another base URL is another entry');
    assert.deepEqual(linksOf(sanitizeDescription('<a href="/x">x</a>', `${BASE_URL}/one`)), [{ href: `${BASE_URL}/x`, text: 'x' }]);
    runs = 0;

    for (let n = 1; n <= 20; n++) sanitizeDescription(page(n), BASE_URL);
    assert.equal(runs, 20, '20 new entries');
    for (let n = 1; n <= 20; n++) sanitizeDescription(page(n), BASE_URL);
    assert.equal(runs, 20, 'all 20 are still in the memo');
    sanitizeDescription(page(21), BASE_URL);
    assert.equal(runs, 21, 'a 21st entry');
    sanitizeDescription(page(1), BASE_URL);
    assert.equal(runs, 22, 'the oldest entry was dropped, so it runs again');
    sanitizeDescription(page(21), BASE_URL);
    assert.equal(runs, 22, 'the newest is still there');
  } finally {
    delete defaults.textFilter;
  }
});

test('R13: a description over the limit is not kept in the memo', () => {
  const defaults = sanitizeHtml.defaults as { textFilter?: (text: string) => string };
  let runs = 0;
  defaults.textFilter = (text) => {
    runs += 1;
    return text;
  };
  try {
    const small = `<p>keep ${Math.random().toString(36).slice(2)}</p>`;
    sanitizeDescription(small, BASE_URL);
    for (let n = 0; n < 25; n++) sanitizeDescription(`${'x'.repeat(LIMIT)}${n}`, BASE_URL);
    const before = runs;
    sanitizeDescription(small, BASE_URL);
    assert.equal(runs, before, 'oversized inputs did not push the small one out');
    assert.equal(runs, 1, 'and none of them ran the sanitizer');
  } finally {
    delete defaults.textFilter;
  }
});

// ---------------------------------------------------------------------------------------------
// Approve, Revoke Approval and Merge: which the page offers, how they look, and what the gate lets through
// ---------------------------------------------------------------------------------------------

const HEAD = 'c'.repeat(40);
/** A merge request the token's user can approve and merge: open, ready to merge, with a head SHA, on an `api` account. */
const actionable = (over: Partial<OverviewState> = {}, mrOver: Partial<GlMergeRequestDetail> = {}, detailOver: Partial<MergeRequestDetail> = {}): OverviewState =>
  loaded({ canWrite: true, ...over }, { sha: HEAD, detailed_merge_status: 'mergeable', ...mrOver }, { userCanApprove: true, userHasApproved: false, ...detailOver });
const actionsFor = (st: OverviewState): string[] => [...availableActions(st)].sort();

test('availableActions: an api account sees Approve and Merge on an open merge request that is ready to merge', () => {
  assert.deepEqual(actionsFor(actionable()), ['approve', 'merge']);
});

test('availableActions: nothing without write access, while nothing is loaded, or after a failed load', () => {
  for (const canWrite of [undefined, false]) assert.deepEqual(actionsFor(actionable({ canWrite })), [], `canWrite ${String(canWrite)}`);
  assert.deepEqual(actionsFor({ ...actionable(), detail: undefined }), [], 'nothing loaded');
  for (const kind of ['auth', 'notFound', 'network', 'other'] as const) {
    assert.deepEqual(actionsFor(actionable({ error: { kind, message: 'x' } })), [], `error ${kind}: the page may be stale`);
  }
});

test('availableActions: nothing on a merged or closed merge request', () => {
  for (const state of ['merged', 'closed']) {
    assert.deepEqual(actionsFor(actionable({}, { state }, { userHasApproved: true })), [], state);
  }
});

test('availableActions: Revoke Approval instead of Approve once the user has approved, and it needs no SHA', () => {
  assert.deepEqual(actionsFor(actionable({}, {}, { userHasApproved: true })), ['merge', 'unapprove']);
  assert.deepEqual(actionsFor(actionable({}, { sha: undefined }, { userHasApproved: true, userCanApprove: true })), ['unapprove']);
});

test('availableActions: no Approve unless GitLab says the user can approve', () => {
  for (const userCanApprove of [false, undefined]) {
    assert.deepEqual(actionsFor(actionable({}, {}, { userCanApprove })), ['merge'], `userCanApprove ${String(userCanApprove)}`);
  }
  assert.deepEqual(actionsFor(actionable({}, {}, { userCanApprove: undefined, userHasApproved: undefined })), ['merge'], 'an instance that says nothing');
});

test('availableActions: Merge only when the merge status is mergeable; every other status, legacy ones included, keeps it off', () => {
  for (const key of ['ci_still_running', 'ci_must_pass', 'need_rebase', 'conflict', 'discussions_not_resolved', 'not_approved', 'checking', 'unchecked', 'blocked_status', 'draft_status', 'something_new', '']) {
    assert.deepEqual(actionsFor(actionable({}, { detailed_merge_status: key })), ['approve'], key);
  }
  assert.deepEqual(actionsFor(actionable({}, { detailed_merge_status: undefined, merge_status: 'can_be_merged' })), ['approve'], 'an instance without detailed_merge_status');
});

test('availableActions: a draft can be approved but not merged, and a locked merge request (a merge under way) is not merged again', () => {
  assert.deepEqual(actionsFor(actionable({}, { draft: true })), ['approve']);
  assert.deepEqual(actionsFor(actionable({}, { work_in_progress: true })), ['approve']);
  assert.deepEqual(actionsFor(actionable({}, { state: 'locked' })), ['approve']);
});

test('availableActions: Approve and Merge need a head SHA of 40 or 64 lower-case hex digits', () => {
  for (const sha of [undefined, '', 'abc1234', HEAD.toUpperCase(), 'g'.repeat(40), `${HEAD}0`, ` ${HEAD}`]) {
    assert.deepEqual(actionsFor(actionable({}, { sha })), [], show(sha));
  }
  assert.deepEqual(actionsFor(actionable({}, { sha: 'd'.repeat(64) })), ['approve', 'merge'], 'SHA-256');
});

/** The action buttons of the Merge status section. */
const actionButtonsOf = (st: OverviewState): Control[] => controlsOf(sectionOf(renderSections(st).main, 'status'));

test('renderSections: Merge status shows Approve, then Merge, both primary as on GitLab\'s page, under the status line; nothing without write access', () => {
  const buttons = actionButtonsOf(actionable());
  assert.deepEqual(buttons.map((b) => [b.tag, b.name, b.attrs['data-action'], b.attrs.type]), [
    ['button', 'Approve', 'approve', 'button'],
    ['button', 'Merge', 'merge', 'button'],
  ]);
  assert.deepEqual(buttons.map((b) => b.attrs.class), ['btn btn-primary', 'btn btn-primary']);
  assert.ok(buttons.every((b) => !('aria-disabled' in b.attrs)));
  const status = sectionOf(renderSections(actionable()).main, 'status');
  assert.ok(at(status, '<p class="status">') < at(status, 'data-action="approve"'), 'the buttons come after the status line');
  assert.equal(textOf(sectionOf(renderSections(actionable({ canWrite: false })).main, 'status')), 'Merge status ✓ Ready to merge', 'read-only: only the line');
});

test('renderSections: Revoke Approval replaces Approve once the user has approved', () => {
  const buttons = actionButtonsOf(actionable({}, {}, { userHasApproved: true }));
  assert.deepEqual(buttons.map((b) => b.name), ['Revoke Approval', 'Merge']);
  assert.deepEqual(buttons.map((b) => b.attrs.class), ['btn', 'btn btn-primary'], 'Revoke Approval undoes something, so it stays secondary');
});

test('renderSections: while an action runs, its button names the work and every action button is aria-disabled', () => {
  const cases: Array<[MergeRequestAction, Partial<MergeRequestDetail>, string[]]> = [
    ['approve', {}, ['Approving…', 'Merge']],
    ['unapprove', { userHasApproved: true }, ['Revoking…', 'Merge']],
    ['merge', {}, ['Approve', 'Merging…']],
  ];
  for (const [acting, detailOver, names] of cases) {
    const buttons = actionButtonsOf(actionable({ acting }, {}, detailOver));
    assert.deepEqual(buttons.map((b) => b.name), names, acting);
    assert.ok(buttons.every((b) => b.attrs['aria-disabled'] === 'true'), `${acting}: all disabled`);
  }
});

test('renderSections: the note under Merge says what the merge request\'s own settings will do with the branch and the commits', () => {
  const note = (mrOver: Partial<GlMergeRequestDetail>): string => textOf(/<p class="muted merge-note">[\s\S]*?<\/p>/.exec(sectionOf(renderSections(actionable({}, mrOver)).main, 'status'))?.[0] ?? '');
  assert.equal(note({}), 'Merges into main. Keeps the source branch. Keeps the commits as they are.');
  assert.equal(note({ force_remove_source_branch: true, squash_on_merge: true }), 'Merges into main. Deletes the source branch. Squashes the commits.');
  assert.equal(note({ squash: true }), 'Merges into main. Keeps the source branch. Squashes the commits.', 'squash, from an instance without squash_on_merge');
  assert.equal(note({ squash: true, squash_on_merge: false }), 'Merges into main. Keeps the source branch. Keeps the commits as they are.', 'squash_on_merge wins');
  assert.equal(note({ force_remove_source_branch: null }), 'Merges into main. Keeps the source branch. Keeps the commits as they are.');
  assert.equal(note({ target_branch: '<img src=x onerror=alert(1)>' }), 'Merges into <img src=x onerror=alert(1)>. Keeps the source branch. Keeps the commits as they are.', 'as text');
  assert.ok(!sectionOf(renderSections(actionable({}, { target_branch: '<img src=x>' })).main, 'status').includes('<img'), 'escaped');
  assert.ok(!sectionOf(renderSections(actionable({}, { draft: true })).main, 'status').includes('merge-note'), 'no note without Merge');
});

test('acceptMessage: approve, unapprove and merge pass only when the page offers them, and come back as { type } alone', () => {
  const offered = new Set<MergeRequestAction>(['approve', 'merge']);
  assert.deepEqual(acceptMessage({ type: 'approve', sha: 'x', url: 'https://evil.example' }, gate({ actions: offered })), { type: 'approve' });
  assert.deepEqual(acceptMessage({ type: 'merge', squash: true, should_remove_source_branch: true }, gate({ actions: offered })), { type: 'merge' });
  assert.equal(acceptMessage({ type: 'unapprove' }, gate({ actions: offered })), undefined, 'not offered');
  assert.equal(acceptMessage({ type: 'merge' }, gate({ actions: new Set() })), undefined);
  assert.equal(acceptMessage({ type: 'merge' }, gate({ actions: offered, removed: true })), undefined, 'the account is gone');
});

test('acceptMessage and availableActions together: a read-only page lets no action through', () => {
  for (const st of [actionable({ canWrite: false }), actionable({ error: { kind: 'network', message: 'x' } }), actionable({}, { state: 'merged' })]) {
    for (const type of ['approve', 'unapprove', 'merge']) assert.equal(acceptMessage({ type }, gate({ actions: availableActions(st) })), undefined, type);
  }
});

// ---------------------------------------------------------------------------------------------
// Comments: the list, the box, and what the gate lets through
// ---------------------------------------------------------------------------------------------

const note = (id: number, body: string, over: Partial<GlNote> = {}): GlNote => ({ id, body, author: BOB, created_at: '2026-12-02T11:00:00Z', system: false, ...over });
const withNotes = (notes: GlNote[] | undefined, over: Partial<MergeRequestDetail> = {}, st: Partial<OverviewState> = {}): OverviewState =>
  loaded(st, {}, { notes, moreNotes: false, ...over });
const listOf = (st: OverviewState): string => sectionOf(renderSections(st).main, 'comments');

test('Comments: each comment shows @author with the name in title, the time linked to the comment in GitLab, and the text as typed', () => {
  const html = listOf(withNotes([note(901, 'Why the retry?'), note(903, 'Looks good\n\n- one\n- two', { author: AMY })]));
  assert.match(html, /<h2 tabindex="-1">Comments \(4\)<\/h2>/, 'the count GitLab gives');
  assert.equal(textOf(html), 'Comments (4) @bob · 1h ago Why the retry? @amy · 1h ago Looks good - one - two');
  assert.ok(html.includes('<span title="Bob Roe">@bob</span>'));
  assert.equal(control(html, '1h ago').attrs.href, `${MR_WEB_URL}#note_901`);
  assert.match(html, /<div class="note-body">Looks good\n\n- one\n- two<\/div>/, 'line breaks kept for pre-wrap, markdown not rendered');
  assert.ok(html.indexOf('Why the retry?') < html.indexOf('Looks good'), 'in the order given: oldest first');
});

test('Comments: the text is escaped, never rendered: markup and links in a comment are only text', () => {
  const html = listOf(withNotes([note(1, '<img src=x onerror=alert(1)> [link](javascript:alert(1)) <a href="https://evil.example">x</a>', { author: { ...BOB, name: '"><script>' } })]));
  assert.ok(!/<img|<script|<a href="https:\/\/evil|<a href="javascript/i.test(html), html);
  assert.ok(textOf(html).includes('<img src=x onerror=alert(1)> [link](javascript:alert(1))'));
  assert.ok(html.includes('title="&quot;&gt;&lt;script&gt;"'));
});

test('Comments: an internal comment gets a pill, a comment on the diff names its file, and an author-less one reads Someone', () => {
  const html = listOf(withNotes([
    note(1, 'secret', { internal: true }),
    note(2, 'older secret', { confidential: true }),
    note(3, 'nit', { type: 'DiffNote', position: { new_path: 'src/<a>.ts', old_path: 'src/old.ts' } }),
    note(4, 'removed line', { position: { old_path: 'src/gone.ts' } }),
    note(5, 'ghost', { author: undefined }),
  ]));
  const rows = [...html.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => textOf(m[1]));
  assert.deepEqual(rows, [
    '@bob · 1h ago internal secret',
    '@bob · 1h ago internal older secret',
    '@bob · 1h ago · on src/<a>.ts nit',
    '@bob · 1h ago · on src/gone.ts removed line',
    'Someone · 1h ago ghost',
  ]);
  assert.ok(html.includes('<code>src/&lt;a&gt;.ts</code>'));
});

test('Comments: a very long comment is cut at 20,000 characters with a link to the whole comment', () => {
  const html = listOf(withNotes([note(7, 'a'.repeat(25_000))]));
  assert.equal(countOf(html, 'a'.repeat(1000)), 20, 'twenty thousand characters');
  assert.ok(html.includes(`${'a'.repeat(20)}…</div>`));
  assert.equal(control(html, 'See the whole comment in GitLab').attrs.href, `${MR_WEB_URL}#note_7`);
});

test('Comments: more than shown gives a link to all of them first; none says "No comments"; not loaded falls back to the count line', () => {
  const more = listOf(withNotes([note(1, 'x')], { moreNotes: true }));
  const link = control(more, 'Showing the 50 most recent comments — see all in GitLab');
  assert.equal(link.attrs.href, `${MR_WEB_URL}#notes`);
  assert.ok(more.indexOf('Showing the 50') < more.indexOf('<ol class="notes">'), 'above the list, where the older ones would be');
  assert.equal(textOf(listOf(withNotes([]))), 'Comments (4) No comments');
  assert.equal(textOf(listOf(withNotes(undefined))), 'Comments 4 comments · View comments in GitLab', 'an older load without notes');
});

test('Comments: a failed notes request says so, keeps the count line, and the rest of the page renders', () => {
  const html = listOf(withNotes([], { notesError: '<b>500</b> Internal Server Error' }));
  assert.equal(textOf(html), 'Comments (4) ⚠ Could not load comments: <b>500</b> Internal Server Error 4 comments · View comments in GitLab');
  assert.ok(!html.includes('<b>500'), 'escaped');
  assert.ok(textOf(sectionOf(renderSections(withNotes([], { notesError: 'x' })).main, 'commits')).startsWith('Commits'));
});

/** The comment box section, or '' when the page has none. */
const boxOf = (st: OverviewState): string => /<section data-section="comment-box">[\s\S]*?<\/section>/.exec(renderSections(st).main)?.[0] ?? '';

test('canComment and the box: only with write access and a loaded merge request, on any state, and still after a failed refresh', () => {
  assert.equal(canComment(loaded({ canWrite: true })), true);
  for (const state of ['merged', 'closed', 'locked']) assert.equal(canComment(loaded({ canWrite: true }, { state })), true, state);
  assert.equal(canComment(loaded({ canWrite: true, error: { kind: 'network', message: 'x' } })), true, 'a failed refresh keeps the box and what was typed');
  for (const st of [loaded(), loaded({ canWrite: false }), loading({ canWrite: true }), loaded({ canWrite: true, error: { kind: 'removed', message: 'x' } })]) {
    assert.equal(canComment(st), false);
    assert.equal(boxOf(st), '');
  }
  assert.notEqual(boxOf(loaded({ canWrite: true })), '');
});

test('the comment box: a labelled textarea that holds no text, GitLab\'s limit, a Comment button, and its own hidden heading', () => {
  const html = boxOf(loaded({ canWrite: true }));
  const box = /<textarea\b([^>]*)><\/textarea>/.exec(html);
  assert.ok(box, 'an empty textarea: the script puts the draft in');
  const attrs = attrsOf(box[1]);
  assert.equal(attrs['aria-label'], 'Comment');
  assert.equal(attrs.placeholder, 'Write a comment');
  assert.equal(attrs.maxlength, String(NOTE_BODY_LIMIT));
  assert.equal(attrs['data-posted'], '0');
  assert.ok(!('readonly' in attrs));
  const button = control(html, 'Comment');
  assert.deepEqual([button.tag, button.attrs.type, button.attrs.class, button.attrs['data-action']], ['button', 'button', 'btn btn-primary', 'comment']);
  assert.ok(!('aria-disabled' in button.attrs) && !('data-busy' in button.attrs));
  assert.match(html, /<h2 tabindex="-1" class="visually-hidden">Add a comment<\/h2>/);
  assert.ok(textOf(html).includes('Markdown and quick actions work as in GitLab'));
});

test('the comment box while posting: read-only, "Commenting…", busy and disabled; data-posted counts the comments posted', () => {
  const html = boxOf(loaded({ canWrite: true, commenting: true, commentsPosted: 2 }));
  const attrs = attrsOf(/<textarea\b([^>]*)>/.exec(html)?.[1] ?? '');
  assert.ok('readonly' in attrs);
  assert.equal(attrs['data-posted'], '2');
  const button = control(html, 'Commenting…');
  assert.equal(button.attrs['aria-disabled'], 'true');
  assert.ok('data-busy' in button.attrs);
});

test('the comment box section is the same HTML whatever the comments are, so new comments never rebuild it', () => {
  const a = boxOf(withNotes([note(1, 'x')], {}, { canWrite: true }));
  const b = boxOf(withNotes([note(1, 'x'), note(2, 'y')], { moreNotes: true }, { canWrite: true, refreshing: true }));
  assert.equal(a, b);
});

test('acceptMessage: comment passes only while the box is on the page, with a body that is a non-blank string within the limit, and comes back with only its body', () => {
  const open = gate({ canComment: true });
  assert.deepEqual(acceptMessage({ type: 'comment', body: 'LGTM', url: 'https://evil.example', command: 'x' }, open), { type: 'comment', body: 'LGTM' });
  assert.deepEqual(acceptMessage({ type: 'comment', body: '  spaced  \n' }, open), { type: 'comment', body: '  spaced  \n' }, 'sent as typed');
  assert.deepEqual(acceptMessage({ type: 'comment', body: 'x'.repeat(NOTE_BODY_LIMIT) }, open), { type: 'comment', body: 'x'.repeat(NOTE_BODY_LIMIT) });
  for (const body of [undefined, null, '', ' ', '\n\t', 'x'.repeat(NOTE_BODY_LIMIT + 1), 7, ['LGTM'], { toString: () => 'LGTM' }, new String('LGTM')]) {
    assert.equal(acceptMessage({ type: 'comment', body }, open), undefined, show(body));
  }
  for (const closed of [gate(), gate({ canComment: false }), gate({ canComment: true, removed: true })]) {
    assert.equal(acceptMessage({ type: 'comment', body: 'LGTM' }, closed), undefined);
  }
});

test('renderShell: a line above every section of main after the description (CI, Merge status, Commits, Comments), none above the comment box or in the sidebar', () => {
  const { style } = shellParts('n0nce');
  const lined = /\.stack > section \+ section:not\(\[data-section="comment-box"\]\)\s*\{([^}]*)\}/.exec(style)?.[1] ?? '';
  assert.match(lined, /border-top:\s*1px solid var\(--vscode-panel-border, var\(--vscode-widget-border, currentColor\)\)/, 'a 1 px line in the theme\'s panel border colour');
  assert.match(lined, /padding-top:\s*16px/, 'space between the line and the heading');
  assert.match(style, /\.stack > section\[data-section="comment-box"\]\s*\{\s*margin-top:\s*12px;\s*\}/, 'the box sits close under Comments');
  assert.ok(!/aside[^{]*\{[^}]*border-top/.test(style), 'the sidebar has no lines');
  // The rule needs the description first and the four sections as siblings after it, in one wrapper.
  const main = renderSections(loaded({ canWrite: true })).main;
  assert.deepEqual([...main.matchAll(/<section data-section="([^"]+)"/g)].map((m) => m[1]), ['description', 'ci', 'status', 'commits', 'comments', 'comment-box']);
  assert.match(main, /^<div class="stack">(?:<section\b[\s\S]*?<\/section>)+<\/div>$/, 'every section a direct child of .stack');
});
