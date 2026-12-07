// Acceptance tests for the merge request view (spec docs/specs/merge-request-view.md):
// AC-1..AC-15 and review focus RF-1..RF-5. Written from the spec before the code exists.
//
// Seams (spec §11):
//   S1 pure functions   matchMergeRequestUrl, isMergeRequestUrl, mergeRequestUrlFromUri, mergeRequestIidFromRef,
//                       displayState, mergeStatusKey, overviewKey, dashboardUrl
//   S2 client + loader  GitLabClient and loadMergeRequestDetail against test/fakeGitLab.ts (a real node:http server)
//   S3 page strings     renderShell, renderSections, sanitizeDescription, safeHref, mergeStatusLine, escapeHtml, loadErrorFrom
//   S4 manifest/README  package.json read as JSON, README.md text, `vsce ls` for the shipped file list
//   S5 smoke            scripts/smoke.ts spawned against the fake GitLab (no real instance)
//
// Rules for this file:
// - Every expected value comes from the spec (a table, a quoted string, a worked example), never from the code under test.
// - Nothing in the project is mocked. The fake GitLab is a real server; the only mock is `console`, to look for token leaks.
// - Test data uses gitlab.example.com, acme/... paths and made-up users. The "token" is an obviously fake sentinel string.
//
// STATUS: a test whose code has landed runs. A test whose code has not landed is skipped with `waiting for <task id>`
// (plan.md). Turn-on history, by qa task:
//   qa-2  DONE  be-1, fe-1, fe-2, be-2, sre-2   AC-4 S1, AC-5 onUri, AC-6 merge request part, AC-7 header part, AC-8 shell and
//               escapeHtml, AC-9 overviewKey, AC-11 client error kinds, AC-12 redirects, AC-13 description, AC-15 usage,
//               RF-1 (all but the URI round trip), RF-4
//   qa-3  DONE  be-3, be-4, be-5, fe-3   AC-1, AC-3 util, AC-5 mergeRequestUrlFromUri, AC-6 full, AC-7 mergeStatusKey and displayState,
//               AC-8 safeHref and sanitizeDescription, AC-12 GET-only load and no token in the loaded detail, RF-1 URI round trip,
//               RF-2 sanitizer corpus, RF-5 S2 parts (commits, jobs, approvals, merge request groups) and the lazy image
//   qa-4  DONE  fe-3, fe-4   AC-7 (every section, state and string), AC-8 page hrefs, AC-11 page, AC-12 token in the page, RF-2 page,
//               RF-3, RF-5 S3 parts (incl. the R13 "<" count)
//   qa-5  DONE  fe-6, qa-5   AC-3 menus, AC-13 manifest, AC-15 smoke (scripts/smoke.ts now GETs the three groups and the first detail)
//   qa-6  DONE  tw-1   AC-14 (README); also pins the lead's rulings (stages in job id order, a manual job counts as done) and §9.7 (lang, title, 28 px)
//   qa-7  DONE  review fix round 1   F1 (a merged merge request has the tone ok), F7 ("No commits"), F11 (counts order, "failed"
//               leaves out allow_failure), F13 (legacy draft -> draft_status), F15 (POST and redirects, on raw servers: the fake has
//               GET routes only), F16 (acceptMessage, §7.6), F23 (mailto with an encoded ? or & gets no href)
//   qa-8  DONE  follow-up round (publisher rename, findings F15 N1, F25, F27, F29, F30): the retired ID dabz.gitlab-pipelines-multi is gone from
//               every sample and from the README link check; F15 N1 (a POST follows exactly 307 and 308 of all 300-399, 300/304 cross-origin
//               keep the gateway message), F25 (a GET follows exactly 301, 302, 303, 307, 308; a 3xx with no Location is an HTTP error),
//               F27 (loader drops non-object entries; labels keep strings), F29 (accountHref and every page link built from GitLab data),
//               F30 (mailto with %0D / %0A), the README migration note and a guard against the old ID in the manifest and the sources
//   qa-9  DONE  round 8 (ADR 0008, spec §7.2): getMergeRequest sends render_html=true&with_merge_status_recheck=true (AC-6 exact queries, the
//               RF-1 request and the smoke detail); AC-13 file list gains LICENSE.md
//   qa-10 DONE  round 9 (spec §9.3 Toolbar, §9.7 Tab order, DESIGN.md "Icon button"): the header's Refresh and Open in GitLab are icon
//               buttons found by accessible name (aria-label and title), in the overline row before the h1, "Last updated" at the end
//               of the meta row, 28 px targets, the spin only without reduced motion; the two fixed icons are the only svg on a page
// Nothing is skipped any more.
//
// The modules under test are imported for real, and every type comes from them (`typeof import('../src/x.ts')`), so the
// compiler checks each call below against the real signatures.
//
// NOT AUTOMATED (spec §13, needs a human in the Extension Development Host; also listed in the report):
//   M1  AC-1   tree: three groups in order, the right merge requests, "Showing the 20 most recent" node,
//              "see all in GitLab" opens the filtered dashboard (R8)
//   M2  AC-2   no request while the view is hidden, load on show, re-poll every pollIntervalSeconds, Refresh Merge Requests
//   M3  AC-3   a `!510` pipeline shows the inline button and it opens the overview
//   M4  AC-4   the command: input box and its validation (nothing shown while empty), several accounts -> picker,
//              unknown host -> notification with "Add Account", Esc closes silently
//   M5  AC-5   `open 'vscode://danglebz.gitlab-pipelines-multi-instance/mr?url=<encoded>'`, the bad-link message, the no-button notification (R11)
//   M6  AC-9, RF-4   one tab per merge request from the view, a pipeline, a URL and a link; the title `!<iid>` then `!<iid> <title>`
//   M7  AC-10, RF-3  refresh timing (visible and open only), no second request while loading, stale answers dropped,
//              account removed, double click on Refresh, merged merge request stops refreshing
//   M8  keyboard only, light/dark/high-contrast themes, Show More / Show Less, the comment box keeping its text across updates and a hidden tab (page script), focus after load and refresh
// AC-2 and AC-10 have no automated test at all: the spec says "proved by manual check" (they live in vscode modules).
// Not covered either: the http -> https redirect upgrade (the fake has no TLS; be-2 unit-tests the pure policy function),
// and the random nonce per panel (made in mrOverview.ts, which imports vscode).

import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingHttpHeaders } from 'node:http';
import { createServer as createTcpServer, type Socket } from 'node:net';
import { join, resolve } from 'node:path';
import {
  GitLabClient,
  type GlApprovals,
  type GlCommit,
  type GlJob,
  type GlMergeRequestDetail,
  type GlPipelineDetail,
  type GlUser,
  type MergeRequestGroup,
} from '../src/gitlab.ts';
import type { AccountRef, MergeRequestDetail, MergeRequestUrl } from '../src/mergeRequest.ts';
import type { LoadErrorKind, OverviewState, Sections } from '../src/mrPage.ts';
import * as util from '../src/util.ts';
import { startFakeGitLab, type FakeGitLab, type FakeReply } from './fakeGitLab.ts';

const ROOT = resolve(import.meta.dirname, '..');

// ---------------------------------------------------------------------------------------------
// The modules under test: the real ones
// ---------------------------------------------------------------------------------------------

// Loaded on use, so a module that fails to load fails the tests that need it and not the whole file.
const loadMergeRequest = (): Promise<typeof import('../src/mergeRequest.ts')> => import('../src/mergeRequest.ts');
const loadMrPage = (): Promise<typeof import('../src/mrPage.ts')> => import('../src/mrPage.ts');

const { mergeRequestIidFromRef } = util;

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

const BASE_URL = 'https://gitlab.example.com';
const ACCOUNT_LABEL = 'Acme GitLab';
const PROJECT_PATH = 'acme/sub/api';
const PROJECT_PATH_ENCODED = 'acme%2Fsub%2Fapi';
const MR_WEB_URL = `${BASE_URL}/${PROJECT_PATH}/-/merge_requests/510`;
/** Not a real token: only a string to look for. Sent as PRIVATE-TOKEN to the fake and searched for in everything the feature outputs. */
const SENTINEL_TOKEN = 'not-a-real-secret-value';
/** Pinned "now", so "2h ago" does not depend on the clock. */
const NOW = Date.parse('2026-12-02T12:00:00Z');

const user = (id: number, username: string, name: string): GlUser => ({ id, username, name, web_url: `${BASE_URL}/${username}` });
const JANE = user(11, 'jane', 'Jane Doe');
const BOB = user(12, 'bob', 'Bob Roe');
const AMY = user(13, 'amy', 'Amy Poe');

/** Every timestamp is between 2 and 3 hours before NOW, so any of them reads "2h ago". */
const PIPELINE: GlPipelineDetail = {
  id: 5001,
  iid: 1234,
  project_id: 99, // the fork the pipeline ran in: not the merge request's project 42
  sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
  ref: 'refs/merge-requests/510/head',
  status: 'failed',
  source: 'merge_request_event',
  created_at: '2026-12-02T09:20:00Z',
  started_at: '2026-12-02T09:21:00Z',
  finished_at: '2026-12-02T09:30:40Z',
  updated_at: '2026-12-02T09:30:40Z',
  duration: 580,
  web_url: `${BASE_URL}/acme/sub/api-fork/-/pipelines/5001`,
};

function job(id: number, name: string, stage: string, status: string, over: Partial<GlJob> = {}): GlJob {
  return {
    id,
    name,
    stage,
    status,
    ref: 'refs/merge-requests/510/head',
    allow_failure: false,
    duration: 60,
    queued_duration: 1,
    created_at: '2026-12-02T09:20:00Z',
    started_at: '2026-12-02T09:21:00Z',
    finished_at: '2026-12-02T09:22:00Z',
    web_url: `${BASE_URL}/acme/sub/api-fork/-/jobs/${id}`,
    pipeline: { id: 5001, project_id: 99, ref: 'refs/merge-requests/510/head', status: 'failed' },
    ...over,
  };
}

/** n jobs of one status in one stage, ids from `firstId`. */
const jobsOf = (stage: string, status: string, n: number, firstId: number, namePrefix = stage): GlJob[] =>
  Array.from({ length: n }, (_, i) => job(firstId + i, `${namePrefix}-${i + 1}`, stage, status));

/** The spec's sample: 42 jobs, 39 passed, 2 failed, 1 manual (§9.3). */
const JOBS_42: GlJob[] = [
  ...jobsOf('build', 'success', 12, 100),
  ...jobsOf('test', 'success', 22, 200),
  job(7001, 'e2e:chrome', 'test', 'failed', { duration: 182 }),
  job(7002, 'e2e:firefox', 'test', 'failed', { duration: 95 }),
  ...jobsOf('deploy', 'success', 5, 300),
  job(7003, 'deploy:prod', 'deploy', 'manual', { duration: null }),
];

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
const COMMIT_C: GlCommit = { ...COMMIT_A, id: 'c3d4e5f60718293a4b5c6d7e8f90123456789012', short_id: 'c3d4e5f6', title: 'Rename helper', web_url: undefined };
const COMMITS_3 = [COMMIT_A, COMMIT_B, COMMIT_C];

const commitN = (n: number): GlCommit => ({
  ...COMMIT_A,
  id: `${String(n).padStart(2, '0')}${'0'.repeat(38)}`,
  short_id: `${String(n).padStart(2, '0')}000000`,
  title: `Commit number ${n}`,
  web_url: undefined,
});

/** The merge request of the spec's examples: !510 "Fix retry button state", feature/retry-fix -> main, in acme/sub/api. */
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
    ...over,
  };
}

function detail(over: Partial<MergeRequestDetail> = {}, mrOver: Partial<GlMergeRequestDetail> = {}): MergeRequestDetail {
  return {
    mr: mr(mrOver),
    projectPath: PROJECT_PATH,
    pipeline: PIPELINE,
    jobs: JOBS_42,
    commits: COMMITS_3,
    moreCommits: false,
    approvedBy: [BOB],
    fetchedAt: NOW - 5_000,
    ...over,
  };
}

async function render(over: Partial<OverviewState> = {}): Promise<Sections> {
  const { renderSections } = await loadMrPage();
  return renderSections({
    accountLabel: ACCOUNT_LABEL,
    baseUrl: BASE_URL,
    iid: 510,
    detail: detail(),
    refreshing: false,
    lastUpdated: NOW - 5_000,
    now: NOW,
    ...over,
  });
}

// ---------------------------------------------------------------------------------------------
// Fake GitLab helpers
// ---------------------------------------------------------------------------------------------

async function withFake<T>(fn: (fake: FakeGitLab) => Promise<T>, opts: { basePath?: string } = {}): Promise<T> {
  const fake = await startFakeGitLab(opts);
  try {
    return await fn(fake);
  } finally {
    await fake.close();
  }
}

async function withTwoFakes<T>(fn: (a: FakeGitLab, b: FakeGitLab) => Promise<T>): Promise<T> {
  return withFake((a) => withFake((b) => fn(a, b)));
}

const clientFor = (fake: FakeGitLab, timeoutMs?: number): GitLabClient => new GitLabClient(fake.baseUrl, SENTINEL_TOKEN, timeoutMs);

/**
 * A plain `node:http` server for what the fake cannot do: it has GET routes only, and the write actions are POSTs (F15).
 * It records every request (method, path, headers) and answers with whatever `answer` returns for it.
 */
interface RawHit {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
}
interface RawAnswer {
  status: number;
  headers?: Record<string, string>;
  json?: unknown;
}
interface RawServer {
  baseUrl: string;
  hits: RawHit[];
}

async function withRawServer<T>(answer: (hit: RawHit, baseUrl: string) => RawAnswer, fn: (server: RawServer) => Promise<T>): Promise<T> {
  const hits: RawHit[] = [];
  const server = { baseUrl: '', hits };
  const http = createHttpServer((req, res) => {
    const hit: RawHit = { method: req.method ?? '', path: (req.url ?? '').split('?')[0], headers: { ...req.headers } };
    hits.push(hit);
    const reply = answer(hit, server.baseUrl);
    res.statusCode = reply.status;
    for (const [name, value] of Object.entries(reply.headers ?? {})) res.setHeader(name, value);
    if (reply.json !== undefined) res.setHeader('content-type', 'application/json');
    res.end(reply.json === undefined ? '' : JSON.stringify(reply.json));
  });
  await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
  server.baseUrl = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
  try {
    return await fn(server);
  } finally {
    await new Promise<void>((done) => {
      http.close(() => done());
      http.closeAllConnections();
    });
  }
}

/** The five write actions of the client, with the GitLab path each one POSTs to. */
const WRITE_ACTIONS: Array<{ name: string; path: string; call: (client: GitLabClient) => Promise<unknown> }> = [
  { name: 'retryJob', path: '/api/v4/projects/7/jobs/9/retry', call: (c) => c.retryJob(7, 9) },
  { name: 'cancelJob', path: '/api/v4/projects/7/jobs/9/cancel', call: (c) => c.cancelJob(7, 9) },
  { name: 'playJob', path: '/api/v4/projects/7/jobs/9/play', call: (c) => c.playJob(7, 9) },
  { name: 'retryPipeline', path: '/api/v4/projects/7/pipelines/5001/retry', call: (c) => c.retryPipeline(7, 5001) },
  { name: 'cancelPipeline', path: '/api/v4/projects/7/pipelines/5001/cancel', call: (c) => c.cancelPipeline(7, 5001) },
];

const mrApiPath = (fake: FakeGitLab, project = PROJECT_PATH_ENCODED, iid = 510): string => `${fake.apiPath}/projects/${project}/merge_requests/${iid}`;

/** Routes for one merge request and everything the loader asks for. Pass a reply to override one of them. */
function serveMergeRequest(fake: FakeGitLab, over: { mr?: FakeReply; commits?: FakeReply; approvals?: FakeReply; jobs?: FakeReply; notes?: FakeReply } = {}): void {
  const base = mrApiPath(fake);
  fake.route('GET', base, over.mr ?? { json: mr({ web_url: `${fake.baseUrl}/${PROJECT_PATH}/-/merge_requests/510` }) });
  fake.route('GET', `${base}/commits`, over.commits ?? { json: COMMITS_3 });
  fake.route('GET', `${base}/approvals`, over.approvals ?? { json: { approved: true, approved_by: [{ user: BOB }] } satisfies GlApprovals });
  // ADR 0016: the comments, newest first; the loader drops the system note.
  fake.route('GET', `${base}/notes`, over.notes ?? {
    json: [
      { id: 902, body: 'Thanks, fixed.', author: JANE, created_at: '2026-12-02T10:40:00Z', system: false },
      { id: 901, body: 'added 1 commit', author: JANE, created_at: '2026-12-02T10:35:00Z', system: true },
      { id: 900, body: 'Why the retry?', author: BOB, created_at: '2026-12-02T10:30:00Z', system: false },
    ],
  });
  fake.route('GET', `${fake.apiPath}/projects/99/pipelines/5001/jobs`, over.jobs ?? { json: JOBS_42.slice(0, 3) });
}

/** "GET /path?a=1&b=2" with the query keys sorted, so a comparison does not depend on parameter order. */
function describeRequests(fake: FakeGitLab): string[] {
  return fake.requests.map((r) => {
    const query = [...r.query].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `${r.method} ${r.path}${query.length ? `?${new URLSearchParams(query).toString()}` : ''}`;
  });
}

const queryOf = (fake: FakeGitLab, index: number): Record<string, string> => Object.fromEntries(fake.requests[index].query);

/** What a fixture looks like after a trip through JSON (fields set to undefined are gone). */
const overTheWire = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const kindOf = (e: unknown): unknown => (e as { kind?: unknown }).kind;
const statusOf = (e: unknown): unknown => (e as { status?: unknown }).status;

function asGitLabError(e: unknown): boolean {
  return e instanceof Error && e.name === 'GitLabError';
}

// ---------------------------------------------------------------------------------------------
// HTML helpers: a small tokenizer, so tests look at tags and attributes, not at substrings
// ---------------------------------------------------------------------------------------------

const BLOCK_TAGS =
  /<\/?(?:div|p|li|ul|ol|dl|dt|dd|h[1-6]|header|main|aside|section|details|summary|button|table|thead|tbody|tr|td|th|br|hr|pre|blockquote|label|form)\b[^>]*>/gi;
const TAG_RE = /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>=`]+))?)*)\s*\/?>/g;
const ATTR_RE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>=`]+)))?/g;

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi, (whole, entity: string) => {
    const e = entity.toLowerCase();
    if (e === 'amp') return '&';
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    const code = e.startsWith('#x') ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** What a reader sees: block tags become spaces, inline tags vanish, entities are decoded, spaces collapse. */
function textOf(html: string): string {
  return decodeEntities(html.replace(BLOCK_TAGS, ' ').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

interface Attr {
  name: string;
  value: string | undefined;
  quote: '"' | "'" | '' | undefined;
}

interface Tag {
  name: string;
  attrs: Attr[];
}

function attrsOf(source: string): Attr[] {
  return [...source.matchAll(ATTR_RE)].map((a) => ({
    name: a[1].toLowerCase(),
    value: a[2] ?? a[3] ?? a[4],
    quote: a[2] !== undefined ? '"' : a[3] !== undefined ? "'" : a[4] !== undefined ? '' : undefined,
  }));
}

function tagsOf(html: string): Tag[] {
  return [...html.matchAll(TAG_RE)].map((m) => ({ name: m[1].toLowerCase(), attrs: attrsOf(m[2] ?? '') }));
}

const attrValue = (tag: Tag, name: string): string | undefined => tag.attrs.find((a) => a.name === name)?.value;
const hasAttr = (tag: Tag, name: string): boolean => tag.attrs.some((a) => a.name === name);

/** Fails when a `<` is left over after every well-formed tag is removed: a tag the tokenizer could not read is an injection until proven otherwise. */
function assertWellFormed(html: string, label: string): void {
  const rest = html.replace(TAG_RE, '').replace(/<\/[a-zA-Z][a-zA-Z0-9-]*\s*>/g, '');
  assert.ok(!rest.includes('<'), `${label}: stray "<" outside a well-formed tag: ${rest.slice(Math.max(0, rest.indexOf('<') - 40), rest.indexOf('<') + 60)}`);
}

interface Control {
  tag: string;
  attrs: Record<string, string | undefined>;
  text: string;
  /** The markup between its open and close tags. */
  inner: string;
}

/** Every <a> and <button> with its attributes and visible text. */
function controlsOf(html: string): Control[] {
  return [...html.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/gi)].map((m) => ({
    tag: m[1].toLowerCase(),
    attrs: Object.fromEntries(attrsOf(m[2]).map((a) => [a.name, a.value ?? ''])),
    text: textOf(m[3]),
    inner: m[3],
  }));
}

function controlWithText(html: string, text: string): Control {
  const found = controlsOf(html).find((c) => c.text === text);
  assert.ok(found, `no <a> or <button> reading "${text}" in: ${textOf(html).slice(0, 300)}`);
  return found;
}

/** The accessible name of a control: its `aria-label` when it has a non-empty one, else its visible text. The toolbar icons (§9.3) are named this way. */
function nameOf(c: Control): string {
  const label = decodeEntities(c.attrs['aria-label'] ?? '').trim();
  return label === '' ? c.text : label;
}

function controlNamed(html: string, name: string): Control {
  const found = controlsOf(html).find((c) => nameOf(c) === name);
  assert.ok(found, `no <a> or <button> named "${name}"; the controls are named: ${controlsOf(html).map(nameOf).join(' | ')}`);
  return found;
}

/** The markup inside the first element whose class list has `cls`, up to its own close tag (nested elements of the same name are counted). */
function innerOfClass(html: string, cls: string): string {
  const open = [...html.matchAll(TAG_RE)].find((m) => (attrsOf(m[2] ?? '').find((a) => a.name === 'class')?.value ?? '').split(/\s+/).includes(cls));
  assert.ok(open?.index !== undefined, `no element with class "${cls}" in: ${html.slice(0, 300)}`);
  const start = open.index + open[0].length;
  const same = new RegExp(`<(/?)${open[1]}\\b[^>]*>`, 'gi');
  same.lastIndex = start;
  let depth = 1;
  for (let m = same.exec(html); m; m = same.exec(html)) {
    depth += m[1] === '/' ? -1 : 1;
    if (depth === 0) return html.slice(start, m.index);
  }
  assert.fail(`<${open[1]} class="${cls}"> is never closed`);
}

/** The HTML of one `<h2>` section: from its heading up to the next `<h2>`. */
function sectionOf(html: string, heading: string): string {
  const part = html.split(/(?=<h2\b)/i).find((p) => textOf(p).startsWith(heading));
  assert.ok(part, `no <h2> section starting with "${heading}" in: ${textOf(html).slice(0, 300)}`);
  return part;
}

const hrefsOf = (html: string): string[] => tagsOf(html).flatMap((t) => t.attrs.filter((a) => a.name === 'href').map((a) => decodeEntities(a.value ?? '')));

/** The classes the shell's style sheet paints in the muted colour (§9.3 Styling: `descriptionForeground` for muted text). */
async function mutedClasses(): Promise<Set<string>> {
  const { renderShell } = await loadMrPage();
  const css = /<style\b[^>]*>([\s\S]*?)<\/style>/i.exec(renderShell('n0nce'))?.[1] ?? '';
  const classes = new Set<string>();
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/(?:^|[;\s])color\s*:\s*var\(--vscode-descriptionForeground\)/.test(body)) continue;
    for (const selector of selectors.split(',')) {
      const last = [...selector.matchAll(/\.([A-Za-z_][\w-]*)/g)].at(-1);
      if (last) classes.add(last[1]);
    }
  }
  return classes;
}

/** True when the element that holds exactly `text` has a class the style sheet paints in the muted colour. */
async function isMuted(html: string, text: string): Promise<boolean> {
  const muted = await mutedClasses();
  const element = [...html.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>([^<]*)<\/\1>/gi)].find((m) => decodeEntities(m[3]).trim() === text);
  assert.ok(element, `no element holds exactly "${text}" in: ${html.slice(0, 300)}`);
  const classes = (attrsOf(element[2]).find((a) => a.name === 'class')?.value ?? '').split(/\s+/);
  return classes.some((c) => muted.has(c));
}

/** Spec §8.2 / AC-8: an absolute http(s) URL, a mailto: with no query, or a #fragment. A percent-encoded ? or & in a mailto address is a query in disguise (F23), and an encoded CR or LF starts a new mail header (F30). */
const ALLOWED_HREF = /^(?:https?:\/\/|mailto:(?![^?]*%(?:3f|26|0d|0a))[^?]*$|#)/i;

const allHtml = (s: Sections): string => [s.banner, s.header, s.main, s.aside].join('\n');
const countOf = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

/** What every piece of output must satisfy, wherever the text came from. */
function assertInertHtml(html: string, label: string, forbiddenTags: readonly string[]): void {
  assertWellFormed(html, label);
  for (const tag of tagsOf(html)) {
    assert.ok(!forbiddenTags.includes(tag.name), `${label}: forbidden <${tag.name}> element`);
    for (const attr of tag.attrs) {
      assert.ok(!attr.name.startsWith('on'), `${label}: event handler attribute ${attr.name} on <${tag.name}>`);
      assert.ok(!['autofocus', 'srcdoc', 'formaction'].includes(attr.name), `${label}: attribute ${attr.name} on <${tag.name}>`);
      assert.ok(attr.value === undefined || attr.quote === '"', `${label}: ${attr.name} on <${tag.name}> is not double-quoted`);
    }
  }
  for (const href of hrefsOf(html)) assert.match(href, ALLOWED_HREF, `${label}: href "${href}" is not http(s), a query-less mailto or a #fragment`);
}

const SVG_RE = /<svg\b[^>]*>[\s\S]*?<\/svg>/gi;
/** What a drawn icon may be made of: shapes only. Nothing that links (`a`, `use`), loads (`image`), embeds (`foreignObject`), runs, styles or names. */
const ICON_TAGS = new Set(['svg', 'g', 'path', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'rect']);
const ICON_COLOUR_ATTRS = ['fill', 'stroke', 'color', 'stop-color', 'flood-color', 'lighting-color'];

/**
 * §9.3 Toolbar and DESIGN.md "Icon button in the merge request overview": Refresh and Open in GitLab are icon buttons in the header, one
 * inline svg each. Those two are the only svg the page may hold: never one in the banner, main or aside (where the description is), never
 * one outside those two controls, each a fixed drawing (shapes in `currentColor`, nothing that links, loads, runs or styles, no
 * hard-coded colour), and the same markup whatever the data. Checks all that and returns the page with the two drawings cut out, so the
 * caller keeps `svg` forbidden in what is left. `icons` is how many were cut: 2 with the toolbar, 0 when the header has none.
 */
async function cutToolbarIcons(s: Sections, label: string): Promise<{ rest: string; icons: number }> {
  for (const part of ['banner', 'main', 'aside'] as const) assert.equal(countOf(s[part].toLowerCase(), '<svg'), 0, `${label}: an <svg> in the ${part}`);
  const icons = [...s.header.matchAll(SVG_RE)].map((m) => m[0]);
  assert.equal(icons.length, countOf(s.header.toLowerCase(), '<svg'), `${label}: an <svg> in the header that the toolbar does not close`);

  const holders = controlsOf(s.header).filter((c) => /<svg\b/i.test(c.inner));
  assert.equal(holders.reduce((n, c) => n + countOf(c.inner.toLowerCase(), '<svg'), 0), icons.length, `${label}: an <svg> in the header outside the toolbar's controls`);
  if (icons.length === 0) return { rest: allHtml(s), icons: 0 };
  assert.deepEqual(holders.map(nameOf).map((n) => (n === 'Refreshing…' ? 'Refresh' : n)), ['Refresh', 'Open in GitLab'], `${label}: the svg are the icons of Refresh and Open in GitLab, one each`);

  // The same two drawings as on a clean page: GitLab data, the account label or an error changes nothing in them.
  const clean = controlsOf((await render()).header).filter((c) => /<svg\b/i.test(c.inner)).map((c) => c.inner.trim());
  for (const [i, holder] of holders.entries()) {
    assert.equal(holder.inner.trim(), clean[i], `${label}: the ${nameOf(holder)} icon is fixed markup and holds nothing else`);
  }
  for (const icon of icons) {
    assertInertHtml(icon, `${label}: toolbar icon`, []);
    for (const tag of tagsOf(icon)) {
      assert.ok(ICON_TAGS.has(tag.name), `${label}: <${tag.name}> in a toolbar icon`);
      for (const attr of tag.attrs) {
        assert.ok(!/^(?:style|href|xlink:href|src)$/.test(attr.name), `${label}: ${attr.name} on <${tag.name}> in a toolbar icon`);
        assert.ok(!/url\s*\(|javascript:|data:/i.test(attr.value ?? ''), `${label}: ${attr.name}="${attr.value}" on <${tag.name}> in a toolbar icon`);
        if (ICON_COLOUR_ATTRS.includes(attr.name)) assert.match(attr.value ?? '', /^(?:none|currentColor)$/i, `${label}: a hard-coded colour in a toolbar icon (${attr.name}="${attr.value}")`);
      }
    }
  }
  return { rest: allHtml({ ...s, header: s.header.replace(SVG_RE, '') }), icons: icons.length };
}

// ---------------------------------------------------------------------------------------------
// S4 helpers: manifest and README
// ---------------------------------------------------------------------------------------------

interface MenuItem {
  command: string;
  when?: string;
  group?: string;
}

interface Manifest {
  name?: string;
  publisher?: string;
  description?: string;
  activationEvents?: string[];
  contributes?: {
    views?: Record<string, Array<{ id: string; name?: string; icon?: string; contextualTitle?: string; visibility?: string }>>;
    viewsWelcome?: Array<{ view: string; contents: string; when?: string }>;
    commands?: Array<{ command: string; title?: string; category?: string; icon?: string }>;
    menus?: Record<string, MenuItem[]>;
  };
}

const readManifest = (): Manifest => JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as Manifest;
const menuItems = (menu: string): MenuItem[] => readManifest().contributes?.menus?.[menu] ?? [];

const MR_VIEW = 'gitlabPipelines.mergeRequests';
const PIPELINES_VIEW = 'gitlabPipelines.dashboard';

/** Evaluates the `when` forms this manifest uses (`view == X`, `viewItem =~ /re/`, joined by &&). Other context keys count as true. */
function whenAccepts(when: string | undefined, ctx: { view: string; viewItem?: string }): boolean {
  if (when === undefined) return true;
  return when
    .split('&&')
    .map((clause) => clause.trim())
    .every((clause) => {
      const view = /^view == (\S+)$/.exec(clause);
      if (view) return ctx.view === view[1];
      const viewItem = /^viewItem =~ \/(.*)\/$/.exec(clause);
      if (viewItem) return new RegExp(viewItem[1]).test(ctx.viewItem ?? '');
      return true;
    });
}

/** Menu entries for `command` in `group` whose `when` accepts the node. */
const entriesFor = (menu: string, command: string, group: string, ctx: { view: string; viewItem?: string }): MenuItem[] =>
  menuItems(menu).filter((i) => i.command === command && i.group === group && whenAccepts(i.when, ctx));

// ---------------------------------------------------------------------------------------------
// AC-1: the three groups (S2, S1)
// ---------------------------------------------------------------------------------------------

test('AC-1: each merge request group is requested with the exact query of the spec, as a GET with the token', async () => {
  const expected: Array<{ group: MergeRequestGroup; query: Record<string, string> }> = [
    { group: 'review_requested', query: { scope: 'all', reviewer_username: 'jane', state: 'opened', order_by: 'updated_at', sort: 'desc', per_page: '20' } },
    { group: 'assigned', query: { scope: 'assigned_to_me', state: 'opened', order_by: 'updated_at', sort: 'desc', per_page: '20' } },
    { group: 'created', query: { scope: 'created_by_me', state: 'opened', order_by: 'updated_at', sort: 'desc', per_page: '20' } },
  ];
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/merge_requests`, { json: [mr()] });
    const client = clientFor(fake);
    for (const { group, query } of expected) {
      const page = await client.listMyMergeRequests(group, 'jane', 20);
      assert.equal(page.items.length, 1, group);
      assert.deepEqual(queryOf(fake, fake.requests.length - 1), query, group);
    }
    await client.listMyMergeRequests('created', 'jane'); // perPage defaults to 20
    assert.equal(queryOf(fake, fake.requests.length - 1).per_page, '20');
    await client.listMyMergeRequests('assigned', 'jane', 5); // and is the caller's when given
    assert.equal(queryOf(fake, fake.requests.length - 1).per_page, '5');
    assert.ok(fake.requests.every((r) => r.method === 'GET' && r.path === '/api/v4/merge_requests'));
    assert.ok(fake.requests.every((r) => r.headers['private-token'] === SENTINEL_TOKEN));
  });
});

test('AC-1: a group reports more only when the response has a non-empty x-next-page header', async () => {
  await withFake(async (fake) => {
    const list = Array.from({ length: 20 }, (_, i) => mr({ id: 9000 + i, iid: 100 + i }));
    let reply: FakeReply = { json: list, headers: { 'x-next-page': '2' } };
    fake.route('GET', `${fake.apiPath}/merge_requests`, () => reply);
    const client = clientFor(fake);

    const withNext = await client.listMyMergeRequests('assigned', 'jane', 20);
    assert.equal(withNext.items.length, 20);
    assert.equal(withNext.more, true);

    reply = { json: list };
    assert.equal((await client.listMyMergeRequests('assigned', 'jane', 20)).more, false, 'no header');
    reply = { json: list, headers: { 'x-next-page': '' } };
    assert.equal((await client.listMyMergeRequests('assigned', 'jane', 20)).more, false, 'empty header');
  });
});

test('AC-1: "see all in GitLab" for a group is the dashboard URL of R8', async () => {
  const { dashboardUrl } = await loadMergeRequest();
  assert.equal(dashboardUrl(BASE_URL, 'review_requested', 'jane'), `${BASE_URL}/dashboard/merge_requests?state=opened&reviewer_username=jane`);
  assert.equal(dashboardUrl(BASE_URL, 'assigned', 'jane'), `${BASE_URL}/dashboard/merge_requests?state=opened&assignee_username=jane`);
  assert.equal(dashboardUrl(BASE_URL, 'created', 'jane'), `${BASE_URL}/dashboard/merge_requests?state=opened&author_username=jane`);
  assert.equal(
    dashboardUrl(`${BASE_URL}/gitlab`, 'created', 'jane'),
    `${BASE_URL}/gitlab/dashboard/merge_requests?state=opened&author_username=jane`,
    'a sub-path install keeps its sub-path',
  );
  assert.equal(
    dashboardUrl(`${BASE_URL}/`, 'assigned', 'jane'),
    `${BASE_URL}/dashboard/merge_requests?state=opened&assignee_username=jane`,
    'an account address written with a trailing slash gives one slash, not two',
  );
});

// ---------------------------------------------------------------------------------------------
// AC-3: the mr flag (S1, S4)
// ---------------------------------------------------------------------------------------------

test('AC-3: mergeRequestIidFromRef reads the iid of refs/merge-requests/<iid>/(head|merge|train) and nothing else', () => {
  assert.equal(mergeRequestIidFromRef('refs/merge-requests/510/head'), 510);
  assert.equal(mergeRequestIidFromRef('refs/merge-requests/510/merge'), 510);
  assert.equal(mergeRequestIidFromRef('refs/merge-requests/510/train'), 510);
  assert.equal(mergeRequestIidFromRef('refs/merge-requests/7/head'), 7);
  for (const ref of [
    'main',
    'refs/heads/main',
    'refs/merge-requests/510',
    'refs/merge-requests/510/',
    'refs/merge-requests/510/other',
    'refs/merge-requests/abc/head',
    'refs/merge-requests/1e3/head', // digits only: not an exponent
    'refs/merge-requests/0x10/head', // nor hex
    'refs/merge-requests//head',
    'refs/merge-requests/510/head/extra',
    'refs/heads/refs/merge-requests/510/head',
    'x/refs/merge-requests/510/head',
    '',
  ]) {
    assert.equal(mergeRequestIidFromRef(ref), undefined, `"${ref}"`);
  }
});

test('AC-3: Open Merge Request is an inline button (inline@5) and a context-menu item (1_open@3) on pipelines flagged mr, and only on those', () => {
  const when = 'view == gitlabPipelines.dashboard && viewItem =~ /^pipeline;/ && viewItem =~ /;mr;/'; // spec §9.2, exact
  for (const group of ['inline@5', '1_open@3']) {
    const entries = menuItems('view/item/context').filter((i) => i.command === 'gitlabPipelines.openMergeRequest' && i.group === group);
    assert.equal(entries.length, 1, group);
    assert.equal(entries[0].when, when, group);
  }

  // The flag alone decides: the clause accepts a pipeline with the flag and rejects the same pipeline without it, and jobs.
  assert.equal(whenAccepts(when, { view: PIPELINES_VIEW, viewItem: 'pipeline;rw;retryable;mr;' }), true);
  assert.equal(whenAccepts(when, { view: PIPELINES_VIEW, viewItem: 'pipeline;rw;retryable;' }), false);
  assert.equal(whenAccepts(when, { view: PIPELINES_VIEW, viewItem: 'job;rw;mr;' }), false);
  assert.equal(whenAccepts(when, { view: MR_VIEW, viewItem: 'pipeline;mr;' }), false);
});

// ---------------------------------------------------------------------------------------------
// AC-4: Open Merge Request with a URL (S1)
// ---------------------------------------------------------------------------------------------

test('AC-4: isMergeRequestUrl accepts merge request URLs, with or without a suffix, and rejects anything else', async () => {
  const { isMergeRequestUrl } = await loadMergeRequest();
  for (const input of [
    'https://gitlab.example.com/acme/api/-/merge_requests/1',
    'https://gitlab.example.com/acme/sub/api/-/merge_requests/510',
    'https://gitlab.example.com/acme/sub/api/-/merge_requests/510/diffs',
    'https://gitlab.example.com/acme/sub/api/-/merge_requests/510/',
    'https://gitlab.example.com/acme/sub/api/-/merge_requests/510?tab=pipelines',
    'https://gitlab.example.com/acme/sub/api/-/merge_requests/510#note_12',
    'http://gitlab.example.com/acme/api/-/merge_requests/1',
    'https://other.example.com/acme/api/-/merge_requests/1', // validation does not know the accounts
  ]) {
    assert.equal(isMergeRequestUrl(input), true, input);
  }
  for (const input of [
    '',
    'not a url',
    'gitlab.example.com/acme/api/-/merge_requests/1',
    'https://gitlab.example.com/',
    'https://gitlab.example.com/acme/api',
    'https://gitlab.example.com/acme/api/-/issues/1',
    'https://gitlab.example.com/acme/api/-/merge_requests',
    'https://gitlab.example.com/acme/api/-/merge_requests/',
    'https://gitlab.example.com/acme/api/-/merge_requests/abc',
    'https://gitlab.example.com/acme/api/-/merge_requests/510abc',
    'https://gitlab.example.com/acme/api/-/merge_requests/1e3', // digits only: not an exponent
    'https://gitlab.example.com/acme/api/-/merge_requests/0x10', // nor hex
    'https://gitlab.example.com/acme/api/merge_requests/510',
    'https://gitlab.example.com/-/merge_requests/510',
    'ftp://gitlab.example.com/acme/api/-/merge_requests/1',
    'javascript:alert(1)',
  ]) {
    assert.equal(isMergeRequestUrl(input), false, input);
  }
});

test('AC-4: a URL on the instance of one account matches that account, with the project path and iid', async () => {
  const { matchMergeRequestUrl } = await loadMergeRequest();
  const accounts: AccountRef[] = [
    { id: 'acc-1', baseUrl: BASE_URL },
    { id: 'acc-2', baseUrl: 'https://git.example.org' },
  ];
  assert.deepEqual(matchMergeRequestUrl(MR_WEB_URL, accounts), {
    iid: 510,
    host: 'gitlab.example.com',
    candidates: [{ accountId: 'acc-1', projectPath: PROJECT_PATH }],
  });
});

test('AC-4: two accounts on the same base URL are both candidates, so the account picker opens', async () => {
  const { matchMergeRequestUrl } = await loadMergeRequest();
  const match = matchMergeRequestUrl(MR_WEB_URL, [
    { id: 'acc-1', baseUrl: BASE_URL },
    { id: 'acc-2', baseUrl: `${BASE_URL}/` }, // same instance, written with a trailing slash
    { id: 'acc-3', baseUrl: 'https://git.example.org' },
  ]);
  assert.ok(match);
  assert.equal(match.iid, 510);
  assert.deepEqual(
    [...match.candidates].sort((a, b) => a.accountId.localeCompare(b.accountId)),
    [
      { accountId: 'acc-1', projectPath: PROJECT_PATH },
      { accountId: 'acc-2', projectPath: PROJECT_PATH },
    ],
  );
});

test('AC-4: a URL on an instance with no account has no candidates and names the host', async () => {
  const { matchMergeRequestUrl } = await loadMergeRequest();
  assert.deepEqual(matchMergeRequestUrl('https://git.example.org/acme/api/-/merge_requests/3', [{ id: 'acc-1', baseUrl: BASE_URL }]), {
    iid: 3,
    host: 'git.example.org',
    candidates: [],
  });
  assert.deepEqual(matchMergeRequestUrl(MR_WEB_URL, []), { iid: 510, host: 'gitlab.example.com', candidates: [] });
});

test('AC-4: input that is not a merge request URL does not match, whatever the accounts', async () => {
  const { matchMergeRequestUrl } = await loadMergeRequest();
  const accounts: AccountRef[] = [{ id: 'acc-1', baseUrl: BASE_URL }];
  for (const input of ['', '   ', 'not a url', `${BASE_URL}/acme/api/-/issues/1`, `${BASE_URL}/acme/api/-/merge_requests/abc`, BASE_URL]) {
    assert.equal(matchMergeRequestUrl(input, accounts), undefined, `"${input}"`);
  }
});

// ---------------------------------------------------------------------------------------------
// AC-5: the vscode:// link (S1, S4)
// ---------------------------------------------------------------------------------------------

test('AC-5: mergeRequestUrlFromUri returns the already-decoded url of a /mr link, query and all', async () => {
  const { mergeRequestUrlFromUri } = await loadMergeRequest();
  // §7.3 JSDoc: VS Code has decoded the query once, so the URL's own ? and & arrive as they are.
  assert.equal(
    mergeRequestUrlFromUri('/mr', 'url=https://h/a/b/-/merge_requests/1?tab=x&y=1'),
    'https://h/a/b/-/merge_requests/1?tab=x&y=1',
  );
  assert.equal(mergeRequestUrlFromUri('/mr', `url=${MR_WEB_URL}`), MR_WEB_URL);
  assert.equal(mergeRequestUrlFromUri('/mr', `url=${MR_WEB_URL}/diffs#note_12`), `${MR_WEB_URL}/diffs#note_12`);
  assert.equal(mergeRequestUrlFromUri('/mr', `other=1&url=${MR_WEB_URL}`), MR_WEB_URL, 'url= need not be the first parameter');
});

test('AC-5: mergeRequestUrlFromUri returns undefined when the path is not /mr or the url is missing', async () => {
  const { mergeRequestUrlFromUri } = await loadMergeRequest();
  for (const path of ['', '/', '/other', '/mrx', '/mr/', '/mr/extra', '/MR']) {
    assert.equal(mergeRequestUrlFromUri(path, `url=${MR_WEB_URL}`), undefined, `path "${path}"`);
  }
  for (const query of ['', 'other=1', 'uri=x']) {
    assert.equal(mergeRequestUrlFromUri('/mr', query), undefined, `query "${query}"`);
  }
});

test('AC-5: the manifest activates the extension on onUri and keeps onStartupFinished', () => {
  const events = readManifest().activationEvents ?? [];
  assert.ok(events.includes('onUri'), JSON.stringify(events));
  assert.ok(events.includes('onStartupFinished'), JSON.stringify(events));
});

// ---------------------------------------------------------------------------------------------
// AC-6: loadMergeRequestDetail (S2)
// ---------------------------------------------------------------------------------------------

test('AC-6: getMergeRequest asks for render_html and a merge status recheck, and encodes a project path as one segment (§7.2, F37)', async () => {
  await withFake(async (fake) => {
    fake.route('GET', mrApiPath(fake, PROJECT_PATH_ENCODED), { json: mr() });
    fake.route('GET', mrApiPath(fake, '42'), { json: mr() });
    const client = clientFor(fake);

    const byPath = await client.getMergeRequest(PROJECT_PATH, 510);
    assert.equal(byPath.iid, 510);
    await client.getMergeRequest(42, 510);

    assert.deepEqual(describeRequests(fake), [
      'GET /api/v4/projects/acme%2Fsub%2Fapi/merge_requests/510?render_html=true&with_merge_status_recheck=true',
      'GET /api/v4/projects/42/merge_requests/510?render_html=true&with_merge_status_recheck=true',
    ]);
    assert.ok(fake.requests.every((r) => r.headers['private-token'] === SENTINEL_TOKEN));
  });
});

test('AC-6: an iid that is not a positive safe integer throws before any request is sent', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  await withFake(async (fake) => {
    const client = clientFor(fake);
    for (const iid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(client.getMergeRequest(PROJECT_PATH, iid), `getMergeRequest iid ${iid}`);
      await assert.rejects(loadMergeRequestDetail(client, { project: PROJECT_PATH, iid }), `loadMergeRequestDetail iid ${iid}`);
    }
    assert.deepEqual(fake.requests, [], 'nothing reached the server');
  });
});

test('AC-6: a failure of the merge request request rejects with the GitLabError, and nothing else is requested', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  await withFake(async (fake) => {
    serveMergeRequest(fake, { mr: { status: 404, json: { message: '404 Not found' } } });
    await assert.rejects(loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 }), (e: unknown) => {
      assert.ok(asGitLabError(e), 'a GitLabError');
      assert.equal(statusOf(e), 404);
      assert.equal(kindOf(e), 'http');
      return true;
    });
    assert.equal(fake.requests.length, 1, 'commits, approvals and jobs wait for the merge request');
  });
});

test('AC-6: projectPath comes from web_url on the account\'s instance, else from references.full minus the !iid', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  // Asked for by project id, so the answer cannot come from the request itself, and the two sources disagree where it matters.
  await withFake(async (fake) => {
    const answer = mr({
      web_url: `${fake.baseUrl}/${PROJECT_PATH}/-/merge_requests/510`,
      head_pipeline: null,
      references: { short: '!510', relative: '!510', full: 'wrong/path!510' },
    });
    fake.route('GET', mrApiPath(fake, '42'), { json: answer });
    const fromWebUrl = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.equal(fromWebUrl.projectPath, PROJECT_PATH, 'web_url on the account\'s instance wins over references.full');
  });
  await withFake(async (fake) => {
    const answer = mr({
      web_url: 'https://elsewhere.example.org/other/-/merge_requests/510',
      head_pipeline: null,
      references: { short: '!510', relative: '!510', full: 'acme/sub/api!510' },
    });
    fake.route('GET', mrApiPath(fake, '42'), { json: answer });
    const fromReferences = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.equal(fromReferences.projectPath, PROJECT_PATH, 'a web_url on another host is not used: references.full is');
  });
});

test('AC-6: loadMergeRequestDetail sends exactly the requests of the spec and returns a MergeRequestDetail', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  await withFake(async (fake) => {
    serveMergeRequest(fake);
    const before = Date.now();
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
    const after = Date.now();

    // §7.2: the merge request first, then commits, approvals, notes (ADR 0016) and the pipeline's jobs (in the pipeline's own project 99).
    const requests = describeRequests(fake);
    assert.equal(requests[0], 'GET /api/v4/projects/acme%2Fsub%2Fapi/merge_requests/510?render_html=true&with_merge_status_recheck=true');
    assert.deepEqual(
      [...requests.slice(1)].sort(),
      [
        'GET /api/v4/projects/acme%2Fsub%2Fapi/merge_requests/510/approvals',
        'GET /api/v4/projects/acme%2Fsub%2Fapi/merge_requests/510/commits?page=1&per_page=20',
        'GET /api/v4/projects/acme%2Fsub%2Fapi/merge_requests/510/notes?order_by=created_at&page=1&per_page=100&sort=desc',
        'GET /api/v4/projects/99/pipelines/5001/jobs?page=1&per_page=100',
      ].sort(),
    );
    assert.ok(fake.requests.every((r) => r.method === 'GET'));
    assert.deepEqual(loaded.notes?.map((n) => n.id), [900, 902], 'the comments, oldest first, without the system note');

    assert.equal(loaded.mr.iid, 510);
    assert.equal(loaded.projectPath, PROJECT_PATH);
    assert.deepEqual(loaded.pipeline, PIPELINE);
    assert.equal(loaded.jobs.length, 3);
    assert.deepEqual(loaded.commits, overTheWire(COMMITS_3));
    assert.equal(loaded.moreCommits, false);
    assert.deepEqual(loaded.approvedBy, [BOB]);
    assert.equal(loaded.commitsError, undefined);
    assert.equal(loaded.jobsError, undefined);
    assert.ok(loaded.fetchedAt >= before && loaded.fetchedAt <= after, 'fetchedAt is the time of the load');
  });
});

test('AC-6: a failure of commits sets commitsError and the rest still loads', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  await withFake(async (fake) => {
    serveMergeRequest(fake, { commits: { status: 500, json: { message: 'boom' } } });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
    assert.equal(typeof loaded.commitsError, 'string');
    assert.ok((loaded.commitsError ?? '').length > 0);
    assert.deepEqual(loaded.commits, []);
    assert.equal(loaded.moreCommits, false);
    assert.equal(loaded.jobsError, undefined);
    assert.equal(loaded.jobs.length, 3);
    assert.deepEqual(loaded.approvedBy, [BOB]);
  });
});

test('AC-6: a failure of jobs sets jobsError and the rest still loads', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  await withFake(async (fake) => {
    serveMergeRequest(fake, { jobs: { status: 403, json: { message: '403 Forbidden' } } });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
    assert.equal(typeof loaded.jobsError, 'string');
    assert.ok((loaded.jobsError ?? '').length > 0);
    assert.deepEqual(loaded.jobs, []);
    assert.equal(loaded.commitsError, undefined);
    assert.deepEqual(loaded.commits, overTheWire(COMMITS_3));
    assert.deepEqual(loaded.pipeline, PIPELINE);
  });
});

test('AC-6: any failure of approvals leaves approvedBy undefined, with no error', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  const failures: Array<[string, FakeReply]> = [
    ['403', { status: 403, json: { message: '403 Forbidden' } }],
    ['404', { status: 404, json: { message: '404 Not found' } }],
    ['401', { status: 401, json: { message: '401 Unauthorized' } }],
    ['500', { status: 500, json: { message: 'boom' } }],
    ['html', { body: '<html>sign in</html>', headers: { 'content-type': 'text/html' } }],
    ['broken json', { body: '{not json', headers: { 'content-type': 'application/json' } }],
  ];
  for (const [name, approvals] of failures) {
    await withFake(async (fake) => {
      serveMergeRequest(fake, { approvals });
      const loaded = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
      assert.equal(loaded.approvedBy, undefined, name);
      assert.equal(loaded.commitsError, undefined, name);
      assert.equal(loaded.jobsError, undefined, name);
      assert.equal(loaded.mr.iid, 510, name);
    });
  }
});

test('AC-6: with no head pipeline no jobs are requested, and an older instance\'s pipeline field is used', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  await withFake(async (fake) => {
    serveMergeRequest(fake, { mr: { json: mr({ head_pipeline: null, pipeline: null }) } });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
    assert.equal(loaded.pipeline, undefined);
    assert.deepEqual(loaded.jobs, []);
    assert.equal(loaded.jobsError, undefined);
    assert.ok(!fake.requests.some((r) => r.path.includes('/pipelines/')), 'no jobs request');
  });
  await withFake(async (fake) => {
    serveMergeRequest(fake, { mr: { json: mr({ head_pipeline: undefined, pipeline: PIPELINE }) } });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
    assert.deepEqual(loaded.pipeline, PIPELINE);
    assert.ok(fake.requests.some((r) => r.path === '/api/v4/projects/99/pipelines/5001/jobs'));
  });
});

test('AC-6: with both head_pipeline and pipeline present the head pipeline is the one shown, and its jobs are the ones requested', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  await withFake(async (fake) => {
    const older: GlPipelineDetail = { ...PIPELINE, id: 4999, iid: 1200, status: 'success' };
    serveMergeRequest(fake, { mr: { json: mr({ head_pipeline: PIPELINE, pipeline: older }) } });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
    assert.equal(loaded.pipeline?.id, 5001);
    assert.ok(fake.requests.some((r) => r.path === '/api/v4/projects/99/pipelines/5001/jobs'));
    assert.ok(!fake.requests.some((r) => r.path.includes('/pipelines/4999/')), 'the older pipeline is not asked for');
  });
});

test('AC-6: listMergeRequestCommits sends per_page and page=1 as given, and reports more only for a non-empty x-next-page', async () => {
  await withFake(async (fake) => {
    let reply: FakeReply = { json: COMMITS_3 };
    fake.route('GET', `${mrApiPath(fake)}/commits`, () => reply);
    const client = clientFor(fake);

    const small = await client.listMergeRequestCommits(PROJECT_PATH, 510, 5);
    assert.deepEqual(small.items, overTheWire(COMMITS_3));
    assert.equal(small.more, false);
    assert.deepEqual(queryOf(fake, 0), { per_page: '5', page: '1' });

    await client.listMergeRequestCommits(PROJECT_PATH, 510); // perPage defaults to 20
    assert.deepEqual(queryOf(fake, 1), { per_page: '20', page: '1' });
    assert.equal(fake.requests[1].path, '/api/v4/projects/acme%2Fsub%2Fapi/merge_requests/510/commits');

    reply = { json: COMMITS_3, headers: { 'x-next-page': '2' } };
    assert.equal((await client.listMergeRequestCommits(PROJECT_PATH, 510, 3)).more, true);
    reply = { json: COMMITS_3, headers: { 'x-next-page': '' } };
    assert.equal((await client.listMergeRequestCommits(PROJECT_PATH, 510, 3)).more, false, 'empty header');
    assert.ok(fake.requests.every((r) => r.method === 'GET' && r.headers['private-token'] === SENTINEL_TOKEN));
  });
});

test('AC-6: getMergeRequestApprovals returns the approvals, and undefined for any error of the request', async () => {
  const body: GlApprovals = { approved: true, approved_by: [{ user: BOB }, { user: AMY }] };
  await withFake(async (fake) => {
    fake.route('GET', `${mrApiPath(fake)}/approvals`, { json: body });
    const approvals = await clientFor(fake).getMergeRequestApprovals(PROJECT_PATH, 510);
    assert.deepEqual(approvals?.approved_by.map((a) => a.user.username), ['bob', 'amy']);
    assert.equal(fake.requests[0].path, '/api/v4/projects/acme%2Fsub%2Fapi/merge_requests/510/approvals');
    assert.deepEqual(queryOf(fake, 0), {}, 'no query');
  });
  const failures: Array<[string, FakeReply]> = [
    ['401', { status: 401, json: { message: '401 Unauthorized' } }],
    ['403', { status: 403, json: { message: '403 Forbidden' } }],
    ['404', { status: 404, json: { message: '404 Not found' } }],
    ['500', { status: 500, json: { message: 'boom' } }],
    ['html', { body: '<html>sign in</html>', headers: { 'content-type': 'text/html' } }],
    ['broken json', { body: '{not json', headers: { 'content-type': 'application/json' } }],
    ['redirect to another origin', { status: 302, headers: { location: 'https://elsewhere.example.org/x' } }],
  ];
  for (const [name, reply] of failures) {
    await withFake(async (fake) => {
      fake.route('GET', `${mrApiPath(fake)}/approvals`, reply);
      assert.equal(await clientFor(fake).getMergeRequestApprovals(PROJECT_PATH, 510), undefined, name);
    });
  }
});

// ---- F27: lists that GitLab (or whatever answers in its place) fills with entries that are not objects ----------------------
// §7.3: the loader returns a MergeRequestDetail the page can render. A null, a string, a number, a boolean or an array where a
// commit, a job, a person or an approval belongs is dropped, in order; a label that is not a string is dropped too. Nothing throws.

/** Not objects (and, for labels, not strings either). `{}` is only junk for a label. */
const NOT_OBJECTS: unknown[] = [null, 'jane', 7, true, ['x'], []];
const NOT_STRINGS: unknown[] = [null, 7, true, {}, ['x'], []];
/** One junk entry before each item, then all the junk once more at the end. */
const mixIn = (items: readonly unknown[], junk: readonly unknown[]): unknown[] => [...items.flatMap((item, i) => [junk[i % junk.length], item]), ...junk];
const asUsers = (list: unknown): GlUser[] => list as GlUser[];

/** What every list of a clean load holds (the fixture's own values, written out by hand, never taken from the loader). */
const CLEAN_LISTS = {
  commits: overTheWire(COMMITS_3),
  jobs: overTheWire(JOBS_42.slice(0, 3)),
  approvedBy: [BOB],
  reviewers: [BOB, AMY],
  assignees: [JANE],
  labels: ['bug', 'backend'],
};

/** Hostile versions of each list, as the fake serves them. Every one cleans up to the matching entry of CLEAN_LISTS. */
const HOSTILE_LISTS: Record<keyof typeof CLEAN_LISTS, (fake: FakeGitLab) => Parameters<typeof serveMergeRequest>[1]> = {
  commits: () => ({ commits: { json: mixIn(COMMITS_3, NOT_OBJECTS), headers: { 'x-next-page': '2' } } }),
  jobs: () => ({ jobs: { json: mixIn(JOBS_42.slice(0, 3), NOT_OBJECTS) } }),
  approvedBy: () => ({
    // An entry whose `user` is missing or not an object has nobody to show, as before.
    approvals: { json: { approved: true, approved_by: mixIn([{ user: BOB }, { user: null }, { user: 'bob' }, { user: ['x'] }, {}], NOT_OBJECTS) } },
  }),
  reviewers: (fake) => ({ mr: { json: mr({ web_url: `${fake.baseUrl}/${PROJECT_PATH}/-/merge_requests/510`, reviewers: asUsers(mixIn([BOB, AMY], NOT_OBJECTS)) }) } }),
  assignees: (fake) => ({ mr: { json: mr({ web_url: `${fake.baseUrl}/${PROJECT_PATH}/-/merge_requests/510`, assignees: asUsers(mixIn([JANE], NOT_OBJECTS)) }) } }),
  labels: (fake) => ({ mr: { json: mr({ web_url: `${fake.baseUrl}/${PROJECT_PATH}/-/merge_requests/510`, labels: mixIn(['bug', 'backend'], NOT_STRINGS) as string[] }) } }),
};

const listsOf = (loaded: MergeRequestDetail): typeof CLEAN_LISTS => ({
  commits: loaded.commits as unknown as typeof CLEAN_LISTS.commits,
  jobs: loaded.jobs as unknown as typeof CLEAN_LISTS.jobs,
  approvedBy: loaded.approvedBy as GlUser[],
  reviewers: loaded.mr.reviewers as GlUser[],
  assignees: loaded.mr.assignees as GlUser[],
  labels: loaded.mr.labels as string[],
});

test('AC-6: a list that holds entries that are not objects is cleaned in commits, jobs, approvedBy, reviewers and assignees, and in labels the entries that are not strings; the other lists are untouched (F27)', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  for (const hostile of Object.keys(HOSTILE_LISTS) as Array<keyof typeof CLEAN_LISTS>) {
    await withFake(async (fake) => {
      serveMergeRequest(fake, HOSTILE_LISTS[hostile](fake));
      const loaded = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
      assert.deepEqual(listsOf(loaded), CLEAN_LISTS, `${hostile}: every list reads as in a clean load`);
      assert.equal(loaded.commitsError, undefined, `${hostile}: no part error`);
      assert.equal(loaded.jobsError, undefined, `${hostile}: no part error`);
    });
  }
});

test('AC-6: with junk in every list at once the load still resolves, moreCommits follows the header and not the junk, and the page renders only the real entries (F27)', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  await withFake(async (fake) => {
    serveMergeRequest(fake, {
      commits: { json: mixIn(COMMITS_3, NOT_OBJECTS), headers: { 'x-next-page': '2' } },
      jobs: { json: mixIn(JOBS_42.slice(0, 3), NOT_OBJECTS) },
      approvals: { json: { approved: true, approved_by: mixIn([{ user: BOB }], NOT_OBJECTS) } },
      mr: {
        json: mr({
          web_url: `${fake.baseUrl}/${PROJECT_PATH}/-/merge_requests/510`,
          reviewers: asUsers(mixIn([BOB, AMY], NOT_OBJECTS)),
          assignees: asUsers(mixIn([JANE], NOT_OBJECTS)),
          labels: mixIn(['bug', 'backend'], NOT_STRINGS) as string[],
        }),
      },
    });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
    assert.deepEqual(listsOf(loaded), CLEAN_LISTS);
    assert.equal(loaded.moreCommits, true);

    const page = await render({ baseUrl: fake.baseUrl, detail: loaded });
    const text = textOf(allHtml(page));
    for (const needle of ['@bob', '@amy', '@jane', 'bug', 'backend', 'Fix retry state', 'Add regression test', 'Rename helper']) {
      assert.ok(text.includes(needle), `${needle} on the page`);
    }
    assert.deepEqual(
      controlsOf(sectionOf(page.main, 'CI')).filter((c) => c.tag === 'button').map((c) => c.attrs['data-job']),
      JOBS_42.slice(0, 3).map((j) => String(j.id)),
      'one button per real job',
    );
    for (const stray of ['null', 'undefined', '[object Object]', 'NaN']) assert.ok(!text.includes(stray), `"${stray}" on the page: ${text.slice(0, 200)}`);
  });
});

test('AC-6: a reviewers, assignees or labels value that is not a list, or is missing, does not stop the load, and the sidebar shows None for it (F27)', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  const cases: Array<[string, (bare: Record<string, unknown>) => void]> = [
    ['null', (bare) => Object.assign(bare, { reviewers: null, assignees: null, labels: null })],
    ['a string', (bare) => Object.assign(bare, { reviewers: 'bob', assignees: 'jane', labels: 'bug' })],
    ['a number', (bare) => Object.assign(bare, { reviewers: 7, assignees: 7, labels: 7 })],
    ['an object', (bare) => Object.assign(bare, { reviewers: { 0: BOB }, assignees: { 0: JANE }, labels: { 0: 'bug' } })],
    ['missing', (bare) => ['reviewers', 'assignees', 'labels'].forEach((key) => delete bare[key])],
  ];
  for (const [name, spoil] of cases) {
    await withFake(async (fake) => {
      const body: Record<string, unknown> = { ...mr({ web_url: `${fake.baseUrl}/${PROJECT_PATH}/-/merge_requests/510` }) };
      spoil(body);
      serveMergeRequest(fake, { mr: { json: body } });
      const loaded = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
      const page = await render({ baseUrl: fake.baseUrl, detail: loaded });
      for (const heading of ['Reviewers', 'Assignees', 'Labels']) assert.equal(textOf(sectionOf(page.aside, heading)), `${heading} None`, `${name}: ${heading}`);
    });
  }
});

// ---------------------------------------------------------------------------------------------
// AC-7: the overview renders sections, states and exact strings (S3, S1)
// ---------------------------------------------------------------------------------------------

test('AC-7: the header shows !<iid> and the escaped title, the overline, the state pill and the meta line', async () => {
  const s = await render();
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(s.header);
  assert.ok(h1, 'an <h1> in the header');
  assert.equal(textOf(h1[1]), '!510 Fix retry button state');
  assert.ok(textOf(s.header).includes('Acme GitLab · acme/sub/api'), textOf(s.header));
  assert.match(textOf(s.header), /\bopen\b/, 'the state pill reads "open"');
  assert.match(textOf(s.header), /By @jane · 2h ago · feature\/retry-fix\s*→\s*(?:into\s*)?main/);
  assert.match(s.header, /<code\b[^>]*>feature\/retry-fix<\/code>/);
  assert.match(s.header, /<code\b[^>]*>main<\/code>/);
  assert.match(s.header, /aria-hidden="true"[^>]*>\s*→/, 'the arrow is aria-hidden');
});

test('AC-7: a title containing markup renders as text in the header', async () => {
  const s = await render({ detail: detail({}, { title: '<b>x</b> & "y"' }) });
  assert.ok(s.header.includes('&lt;b&gt;x&lt;/b&gt; &amp; &quot;y&quot;'), s.header);
  assert.equal(tagsOf(s.header).filter((t) => t.name === 'b').length, 0);
});

test('AC-7: the toolbar: Refresh and Open in GitLab are icon buttons named by aria-label and title at the right end of the overline row, before the h1, and "Last updated HH:MM:SS" is at the right end of the meta row (§9.3, §9.7)', async () => {
  const s = await render();
  const updated = new Date(NOW - 5_000).toLocaleTimeString('en-GB'); // §9.3: toLocaleTimeString('en-GB') of the last load

  // Found by accessible name. Each is an icon: aria-label and title are the name, no visible text, one inline svg.
  const refresh = controlNamed(s.header, 'Refresh');
  assert.equal(refresh.tag, 'button', 'an action inside VS Code is a <button> (§9.7)');
  const open = controlNamed(s.header, 'Open in GitLab');
  assert.equal(open.tag, 'a', 'a link out to GitLab is an <a>: Open in GitLab stays a link (§9.3, §9.7)');
  assert.equal(open.attrs.href, MR_WEB_URL);
  for (const [name, c] of [['Refresh', refresh], ['Open in GitLab', open]] as const) {
    assert.equal(decodeEntities(c.attrs['aria-label'] ?? ''), name, `${name}: aria-label`);
    assert.equal(decodeEntities(c.attrs.title ?? ''), name, `${name}: title`);
    assert.equal(c.text, '', `${name}: an icon button shows no text`);
    assert.equal(countOf(c.inner.toLowerCase(), '<svg'), 1, `${name}: one inline svg`);
    assert.equal(c.attrs['aria-disabled'], undefined, `${name}: enabled once the merge request has loaded`);
  }

  // The overline row: the overline, then the two buttons at its right end (nothing after them), Refresh first. No "Last updated" there.
  const topline = innerOfClass(s.header, 'topline');
  assert.deepEqual(controlsOf(topline).map(nameOf), ['Refresh', 'Open in GitLab'], 'the buttons are in the overline row, Refresh then Open in GitLab');
  const firstControl = topline.search(/<(?:a|button)\b/i);
  assert.equal(textOf(topline.slice(0, firstControl)), 'Acme GitLab · acme/sub/api', 'the overline comes before the buttons');
  const lastClose = Math.max(topline.toLowerCase().lastIndexOf('</a>'), topline.toLowerCase().lastIndexOf('</button>'));
  assert.match(topline.slice(lastClose), /^(?:\s*<\/[a-z]+\s*>)*\s*$/i, 'nothing follows the buttons in the overline row: they are its right end');
  assert.ok(!textOf(topline).includes('Last updated'), 'the time is not in the overline row');

  // §9.7 Tab order: the icons come before the <h1> in the DOM, so Shift+Tab from the focused h1 reaches them.
  const h1At = s.header.search(/<h1\b/i);
  assert.ok(h1At > 0, 'an <h1> in the header');
  assert.deepEqual(controlsOf(s.header.slice(0, h1At)).map(nameOf), ['Refresh', 'Open in GitLab'], 'both icons are before the <h1>');

  // The meta row: state pill, author and branches, then "Last updated HH:MM:SS" as its last item. No button there.
  const metarow = innerOfClass(s.header, 'metarow');
  assert.match(textOf(metarow), /^open\b.*By @jane · 2h ago · feature\/retry-fix\s*→\s*(?:into\s*)?main\b/, `the meta row holds the pill, author and branches: ${textOf(metarow)}`);
  assert.ok(textOf(metarow).endsWith(`Last updated ${updated}`), `"Last updated ${updated}" is the right end of the meta row: ${textOf(metarow)}`);
  assert.equal(controlsOf(metarow).length, 0, 'the buttons are not in the meta row');
  assert.equal(countOf(textOf(s.header), 'Last updated'), 1, 'the time shows once');
});

test('AC-7: before the first load the page says "Loading merge request…", the buttons are aria-disabled and the title is !<iid>', async () => {
  const s = await render({ detail: undefined, lastUpdated: undefined });
  assert.equal(s.title, '!510');
  assert.match(textOf(s.header), /!510/);
  assert.ok(textOf(s.main).includes('Loading merge request…'), textOf(s.main));
  assert.match(s.main, /role="status"/);
  // §9.3: the header's buttons are icons, found by their accessible names.
  assert.equal(controlNamed(s.header, 'Refresh').attrs['aria-disabled'], 'true');
  assert.equal(controlNamed(s.header, 'Open in GitLab').attrs['aria-disabled'], 'true');
});

test('AC-7: Sections.title is !<iid> <title> once the merge request has loaded', async () => {
  const s = await render();
  assert.equal(s.title, '!510 Fix retry button state');
});

test('AC-7: while refreshing the content stays, Refresh reads "Refreshing…" and is aria-disabled, and the page is busy', async () => {
  const s = await render({ refreshing: true });
  // §9.3: the icon's label becomes "Refreshing…" (aria-label, and title as its tooltip), the button is aria-disabled, and the icon stays.
  const refreshing = controlNamed(s.header, 'Refreshing…');
  assert.equal(refreshing.tag, 'button');
  assert.equal(decodeEntities(refreshing.attrs.title ?? ''), 'Refreshing…', 'the tooltip reads "Refreshing…" too');
  assert.equal(refreshing.attrs['aria-disabled'], 'true');
  assert.equal(countOf(refreshing.inner.toLowerCase(), '<svg'), 1, 'the Refresh icon is still there (it spins)');
  assert.ok(!controlsOf(s.header).some((c) => nameOf(c) === 'Refresh'), 'the label changed');
  assert.equal(controlNamed(s.header, 'Open in GitLab').attrs.href, MR_WEB_URL, 'Open in GitLab stays as it was');
  assert.ok(allHtml(s).includes('aria-busy="true"'));
  assert.ok(textOf(sectionOf(s.main, 'Merge status')).length > 0, 'sections still render');
  assert.ok(!allHtml(await render({ refreshing: false })).includes('aria-busy="true"'));
});

test('AC-7: main holds Description, CI, Merge status, Commits and Comments in that order, as GitLab\'s page; aside holds Assignees, Reviewers, Labels and Milestone', async () => {
  const s = await render();
  const headings = (html: string): string[] => [...html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)].map((m) => textOf(m[1]));
  assert.deepEqual(
    headings(s.main).map((h) => h.replace(/ \(.*\)$/, '')),
    ['Description', 'CI', 'Merge status', 'Commits', 'Comments'],
  );
  assert.deepEqual(headings(s.aside), ['Assignees', 'Reviewers', 'Labels', 'Milestone']);
});

test('AC-7: mergeStatusLine gives the text and tone of §9.5 for every key', async () => {
  const { mergeStatusLine } = await loadMrPage();
  const open = mr();
  const table: Array<[string, string, 'ok' | 'wait' | 'blocked']> = [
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
  for (const [key, text, tone] of table) {
    assert.deepEqual(mergeStatusLine(key, open), { text, tone }, key);
  }
  // not_open: the text depends on the state (§9.5); the tone of a merged merge request is its own test below.
  assert.equal(mergeStatusLine('not_open', mr({ state: 'merged' })).text, 'Merged into main');
  assert.deepEqual(mergeStatusLine('not_open', mr({ state: 'closed' })), { text: 'Closed without merging', tone: 'blocked' });
  assert.deepEqual(mergeStatusLine('something_new', open), { text: 'Unknown merge status (something_new) — check GitLab', tone: 'blocked' });
});

test('AC-7: the merge status line shows the glyph of its tone: ✓ ok, ○ wait, ! blocked', async () => {
  const ok = await render({ detail: detail({}, { detailed_merge_status: 'mergeable' }) });
  assert.match(textOf(sectionOf(ok.main, 'Merge status')), /✓\s*Ready to merge/);
  const wait = await render();
  assert.match(textOf(sectionOf(wait.main, 'Merge status')), /○\s*Pipeline is still running/);
  const blocked = await render({ detail: detail({}, { detailed_merge_status: 'need_rebase' }) });
  assert.match(textOf(sectionOf(blocked.main, 'Merge status')), /!\s*Needs a rebase/);
});

test('AC-7: a closed merge request keeps the tone blocked: the merge status line shows ! "Closed without merging"', async () => {
  const { mergeStatusLine } = await loadMrPage();
  assert.deepEqual(mergeStatusLine('not_open', mr({ state: 'closed' })), { text: 'Closed without merging', tone: 'blocked' });
  const s = await render({ detail: detail({}, { state: 'closed', closed_at: '2026-12-02T11:30:00Z', detailed_merge_status: 'mergeable' }) });
  assert.match(textOf(sectionOf(s.main, 'Merge status')), /!\s*Closed without merging/);
});

test('AC-7: a merged merge request has the tone ok (§9.5): the merge status line shows ✓ "Merged into <target>"', async () => {
  const { mergeStatusLine } = await loadMrPage();
  assert.deepEqual(mergeStatusLine('not_open', mr({ state: 'merged' })), { text: 'Merged into main', tone: 'ok' });
  assert.deepEqual(mergeStatusLine('not_open', mr({ state: 'merged', target_branch: 'release/1.4' })), { text: 'Merged into release/1.4', tone: 'ok' });
  const s = await render({ detail: detail({}, { state: 'merged', merged_at: '2026-12-02T11:00:00Z', detailed_merge_status: 'mergeable' }) });
  const section = textOf(sectionOf(s.main, 'Merge status'));
  assert.match(section, /✓\s*Merged into main/);
  assert.ok(!/!/.test(section), `no warning glyph on a merged merge request: ${section}`);
});

test('AC-7: an unknown merge status key is named on the page and escaped', async () => {
  const s = await render({ detail: detail({}, { detailed_merge_status: '<b>new</b>' }) });
  const section = sectionOf(s.main, 'Merge status');
  assert.ok(textOf(section).includes('Unknown merge status (<b>new</b>) — check GitLab'), textOf(section));
  assert.ok(section.includes('&lt;b&gt;new&lt;/b&gt;'), section);
  assert.equal(tagsOf(section).filter((t) => t.name === 'b').length, 0);
});

test('AC-7: a merge status key that is a property name of every JavaScript object is still just an unknown key', async () => {
  // The key comes from the server (§9.5 "anything else"): a lookup that reaches the prototype would show "undefined" or throw.
  const { mergeStatusLine } = await loadMrPage();
  for (const key of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
    assert.deepEqual(mergeStatusLine(key, mr()), { text: `Unknown merge status (${key}) — check GitLab`, tone: 'blocked' }, key);
    const s = await render({ detail: detail({}, { detailed_merge_status: key }) });
    assert.ok(textOf(sectionOf(s.main, 'Merge status')).includes(`Unknown merge status (${key}) — check GitLab`), key);
  }
});

test('AC-7: mergeStatusKey is not_open unless the merge request is opened or locked, else detailed_merge_status', async () => {
  const { mergeStatusKey } = await loadMergeRequest();
  assert.equal(mergeStatusKey(mr({ state: 'opened', detailed_merge_status: 'mergeable' })), 'mergeable');
  assert.equal(mergeStatusKey(mr({ state: 'locked', detailed_merge_status: 'checking' })), 'checking');
  assert.equal(mergeStatusKey(mr({ state: 'merged', detailed_merge_status: 'mergeable' })), 'not_open');
  assert.equal(mergeStatusKey(mr({ state: 'closed', detailed_merge_status: 'mergeable' })), 'not_open');
});

test('AC-7: mergeStatusKey falls back to has_conflicts and merge_status when detailed_merge_status is missing', async () => {
  const { mergeStatusKey } = await loadMergeRequest();
  const legacy = (over: Partial<GlMergeRequestDetail>): GlMergeRequestDetail => mr({ detailed_merge_status: undefined, ...over });
  assert.equal(mergeStatusKey(legacy({ has_conflicts: true })), 'conflict');
  assert.equal(mergeStatusKey(legacy({ has_conflicts: true, merge_status: 'can_be_merged' })), 'conflict', 'conflicts win');
  assert.equal(mergeStatusKey(legacy({ merge_status: 'can_be_merged' })), 'no_conflicts');
  assert.equal(mergeStatusKey(legacy({ has_conflicts: false, merge_status: 'can_be_merged' })), 'no_conflicts');
  assert.equal(mergeStatusKey(legacy({ merge_status: 'cannot_be_merged' })), 'conflict');
  assert.equal(mergeStatusKey(legacy({ merge_status: 'unchecked' })), 'unchecked');
  assert.equal(mergeStatusKey(legacy({ merge_status: 'checking' })), 'unchecked');
  assert.equal(mergeStatusKey(legacy({})), 'unchecked');
});

test('AC-7: mergeStatusKey without detailed_merge_status says draft_status for a draft, before has_conflicts and merge_status are read (§9.5 step 0)', async () => {
  const { mergeStatusKey } = await loadMergeRequest();
  const legacy = (over: Partial<GlMergeRequestDetail>): GlMergeRequestDetail => mr({ detailed_merge_status: undefined, ...over });
  const flags: Array<Partial<GlMergeRequestDetail>> = [{ draft: true }, { work_in_progress: true }, { draft: true, work_in_progress: true }];
  const rest: Array<Partial<GlMergeRequestDetail>> = [
    {},
    { has_conflicts: true },
    { merge_status: 'can_be_merged' },
    { merge_status: 'cannot_be_merged' },
    { has_conflicts: true, merge_status: 'cannot_be_merged' },
    { merge_status: 'checking' },
  ];
  for (const flag of flags) {
    for (const other of rest) assert.equal(mergeStatusKey(legacy({ ...flag, ...other })), 'draft_status', JSON.stringify({ ...flag, ...other }));
  }
  assert.equal(mergeStatusKey(legacy({ state: 'locked', draft: true, has_conflicts: true })), 'draft_status', 'locked counts as open');

  // Not a draft: the other steps apply as before.
  assert.equal(mergeStatusKey(legacy({ draft: false, work_in_progress: false, has_conflicts: true })), 'conflict');
  assert.equal(mergeStatusKey(legacy({ draft: false, merge_status: 'can_be_merged' })), 'no_conflicts');
  assert.equal(mergeStatusKey(legacy({ draft: false })), 'unchecked');
  // A draft that is not open is not_open, and a detailed_merge_status that is there is used as it is (step 0 is for the legacy branch only).
  assert.equal(mergeStatusKey(legacy({ state: 'merged', draft: true })), 'not_open');
  assert.equal(mergeStatusKey(legacy({ state: 'closed', work_in_progress: true })), 'not_open');
  assert.equal(mergeStatusKey(mr({ draft: true, detailed_merge_status: 'mergeable' })), 'mergeable');
});

test('AC-7: displayState is draft for an opened or locked merge request flagged draft or work_in_progress, else the state', async () => {
  const { displayState } = await loadMergeRequest();
  assert.equal(displayState(mr({ state: 'opened' })), 'open');
  assert.equal(displayState(mr({ state: 'locked' })), 'open');
  assert.equal(displayState(mr({ state: 'opened', draft: true })), 'draft');
  assert.equal(displayState(mr({ state: 'opened', work_in_progress: true })), 'draft');
  assert.equal(displayState(mr({ state: 'locked', draft: true })), 'draft');
  assert.equal(displayState(mr({ state: 'opened', draft: false, work_in_progress: false })), 'open');
  assert.equal(displayState(mr({ state: 'merged' })), 'merged');
  assert.equal(displayState(mr({ state: 'closed' })), 'closed');
  assert.equal(displayState(mr({ state: 'merged', draft: true })), 'merged');
  assert.equal(displayState(mr({ state: 'closed', work_in_progress: true })), 'closed');
});

test('AC-7: a draft shows the pill "draft" and the merge status "Draft — mark as ready to merge"', async () => {
  const s = await render({ detail: detail({}, { draft: true, detailed_merge_status: 'draft_status' }) });
  assert.match(textOf(s.header), /\bdraft\b/);
  assert.ok(!/\bopen\b/.test(textOf(s.header)), 'the pill no longer reads open');
  assert.ok(textOf(sectionOf(s.main, 'Merge status')).includes('Draft — mark as ready to merge'));
});

test('AC-7: the CI summary row has the status, a link "Pipeline #<iid>", the duration and the age', async () => {
  const s = await render();
  const ci = sectionOf(s.main, 'CI');
  assert.match(textOf(ci), /failed\W*Pipeline #1234\W*9m 40s\W*2h ago/);
  assert.equal(controlWithText(ci, 'Pipeline #1234').attrs.href, PIPELINE.web_url);
});

test('AC-7: the counts line lists passed, failed, running, pending, manual, canceled, skipped, then other statuses', async () => {
  const sample = await render();
  assert.ok(textOf(sectionOf(sample.main, 'CI')).includes('42 jobs — 39 passed, 2 failed, 1 manual'), textOf(sectionOf(sample.main, 'CI')));

  const mixed = [
    job(1, 'a', 'x', 'skipped'),
    job(2, 'b', 'x', 'canceled'),
    job(3, 'c', 'x', 'manual'),
    job(4, 'd', 'x', 'pending'),
    job(5, 'e', 'x', 'running'),
    job(6, 'f', 'x', 'failed'),
    job(7, 'g', 'x', 'success'),
    job(8, 'h', 'x', 'created'),
  ];
  const s = await render({ detail: detail({ jobs: mixed }) });
  assert.ok(
    textOf(sectionOf(s.main, 'CI')).includes('8 jobs — 1 passed, 1 failed, 1 running, 1 pending, 1 manual, 1 canceled, 1 skipped, 1 created'),
    textOf(sectionOf(s.main, 'CI')),
  );
});

test('AC-7: the counts line puts "allowed to fail" right after "failed", and "failed" counts only the jobs that are not allowed to fail', async () => {
  const mixed = [
    job(1, 'a', 'x', 'skipped'),
    job(2, 'b', 'x', 'canceled'),
    job(3, 'c', 'x', 'manual'),
    job(4, 'd', 'x', 'pending'),
    job(5, 'e', 'x', 'running'),
    job(6, 'f', 'x', 'failed'),
    job(7, 'g', 'x', 'failed', { allow_failure: true }),
    job(8, 'h', 'x', 'success'),
    job(9, 'i', 'x', 'success', { allow_failure: true }), // it passed: allow_failure only matters for a failure
    job(10, 'j', 'x', 'created'),
  ];
  const ci = async (jobs: GlJob[]): Promise<string> => textOf(sectionOf((await render({ detail: detail({ jobs }) })).main, 'CI'));
  const all = await ci(mixed);
  assert.ok(all.includes('10 jobs — 2 passed, 1 failed, 1 allowed to fail, 1 running, 1 pending, 1 manual, 1 canceled, 1 skipped, 1 created'), all);

  // Several of each, and no job that is not allowed to fail: there is no "failed" entry at all.
  const onlyAllowed = await ci([...jobsOf('x', 'success', 2, 1), job(3, 'f1', 'x', 'failed', { allow_failure: true }), job(4, 'f2', 'x', 'failed', { allow_failure: true })]);
  assert.ok(onlyAllowed.includes('4 jobs — 2 passed, 2 allowed to fail'), onlyAllowed);
  assert.ok(!/\d+ failed/.test(onlyAllowed), `no "failed" count when every failure is allowed: ${onlyAllowed}`);

  // The spec's sample has no allowed failure, so it reads as it always did.
  const sample = await ci(JOBS_42);
  assert.ok(sample.includes('42 jobs — 39 passed, 2 failed, 1 manual'), sample);
  assert.ok(!sample.includes('allowed to fail'), sample);
});

test('AC-7: each stage is a details element named after the stage, passed stages start closed, the others open', async () => {
  const s = await render();
  const stages = new Map(
    tagsOf(s.main)
      .filter((t) => t.name === 'details' && hasAttr(t, 'data-stage'))
      .map((t) => [decodeEntities(attrValue(t, 'data-stage') ?? ''), t] as const),
  );
  assert.deepEqual([...stages.keys()].sort((a, b) => a.localeCompare(b)), ['build', 'deploy', 'test']);
  assert.equal(hasAttr(stages.get('build') as Tag, 'open'), false, 'build passed: closed');
  assert.equal(hasAttr(stages.get('test') as Tag, 'open'), true, 'test failed: open');
  assert.equal(hasAttr(stages.get('deploy') as Tag, 'open'), true, 'deploy has a manual job: open');

  const text = textOf(sectionOf(s.main, 'CI'));
  assert.ok(text.includes('build — passed · 12 jobs'), text);
  assert.ok(text.includes('test — failed · 24 jobs'), text);
  assert.ok(text.includes('deploy — manual · 6 jobs'), text);

  const skipped = await render({ detail: detail({ jobs: jobsOf('lint', 'skipped', 2, 400) }) });
  const lint = tagsOf(skipped.main).find((t) => t.name === 'details' && attrValue(t, 'data-stage') === 'lint');
  assert.ok(lint);
  assert.equal(hasAttr(lint, 'open'), false, 'skipped stage: closed');
});

test('AC-7: an active stage reads <done>/<n> jobs, with "job" singular for one', async () => {
  const jobs = [
    ...jobsOf('integration', 'success', 2, 500),
    job(510, 'it-running', 'integration', 'running'),
    job(511, 'it-pending', 'integration', 'pending'),
    job(520, 'ship', 'deploy', 'running'),
    // A job that failed, was skipped or was canceled is finished, so it counts as done even though the stage still runs.
    job(530, 'a-failed', 'verify', 'failed'),
    job(531, 'b-skipped', 'verify', 'skipped'),
    job(532, 'c-canceled', 'verify', 'canceled'),
    job(533, 'd-running', 'verify', 'running'),
  ];
  const s = await render({ detail: detail({ jobs }) });
  const text = textOf(sectionOf(s.main, 'CI'));
  assert.ok(text.includes('integration — running · 2/4 jobs'), text);
  assert.ok(text.includes('verify — running · 3/4 jobs'), text);
  assert.ok(text.includes('deploy — running · 0/1 job'), text);
  assert.ok(!text.includes('0/1 jobs'));
});

// Lead ruling (progress.md, "stage order on the page is pipeline order"): stages follow the id of their jobs, as the tree does,
// not their status. §9.3's sample lists a failed `test` before a passed `build`; the ruling says that order is illustrative.
test('AC-7: stages are listed in pipeline order (ascending job id, as in the tree), whatever their status or the order GitLab sent', async () => {
  const jobs = [
    ...jobsOf('deploy', 'manual', 2, 300),
    ...jobsOf('test', 'failed', 2, 200),
    ...jobsOf('build', 'success', 2, 100),
  ];
  const s = await render({ detail: detail({ jobs }) });
  const order = tagsOf(s.main)
    .filter((t) => t.name === 'details' && hasAttr(t, 'data-stage'))
    .map((t) => decodeEntities(attrValue(t, 'data-stage') ?? ''));
  assert.deepEqual(order, ['build', 'test', 'deploy'], 'passed build first although the failed stage is the one to look at');
});

// Lead ruling (progress.md, "a manual job counts as done"): a job that waits for a person is not "active", as in tree.ts.
test('AC-7: a manual job counts as done in <done>/<n> jobs of an active stage', async () => {
  const jobs = [
    job(610, 'compile', 'release', 'success'),
    job(611, 'approve', 'release', 'manual'),
    job(612, 'publish', 'release', 'running'),
    job(620, 'wait-for-it', 'verify', 'pending'),
    job(621, 'smoke-manual', 'verify', 'manual'),
  ];
  const s = await render({ detail: detail({ jobs }) });
  const text = textOf(sectionOf(s.main, 'CI'));
  assert.ok(text.includes('release — running · 2/3 jobs'), text);
  assert.ok(text.includes('verify — pending · 1/2 jobs'), text);
});

test('AC-7: in a stage failed and running jobs come first, then the others by name with numeric collation', async () => {
  const jobs = [
    job(11, 'unit-10', 'test', 'success'),
    job(12, 'lint', 'test', 'success'),
    job(13, 'zz-failed', 'test', 'failed'),
    job(14, 'unit-2', 'test', 'success'),
    job(15, 'zz-running', 'test', 'running'),
  ];
  const s = await render({ detail: detail({ jobs }) });
  const order = [...s.main.matchAll(/data-job="(\d+)"/g)].map((m) => Number(m[1]));
  assert.equal(order.length, 5);
  assert.deepEqual([...order.slice(0, 2)].sort((a, b) => a - b), [13, 15], 'failed and running first');
  assert.deepEqual(order.slice(2), [12, 14, 11], 'then lint, unit-2, unit-10');
});

test('AC-7: a job is a button with data-job, its glyph, name, status word and duration, and the title "Click to open the log"', async () => {
  const jobs = [job(7001, 'e2e:chrome', 'test', 'failed', { duration: 182 }), job(7010, 'flaky', 'test', 'failed', { allow_failure: true, duration: 5 })];
  const s = await render({ detail: detail({ jobs }) });
  const failed = controlsOf(s.main).find((c) => c.attrs['data-job'] === '7001');
  assert.ok(failed, 'a control for job 7001');
  assert.equal(failed.tag, 'button');
  assert.equal(failed.attrs.title, 'Click to open the log');
  assert.match(failed.text, /✕\s*e2e:chrome\s*failed\s*3m 2s/);

  const allowed = controlsOf(s.main).find((c) => c.attrs['data-job'] === '7010');
  assert.ok(allowed);
  assert.match(allowed.text, /!\s*flaky\s*allowed to fail\s*5s/);
  assert.ok(!/\bfailed\b/.test(allowed.text), allowed.text);
});

test('AC-7: with no head pipeline CI reads "No pipeline for this merge request"', async () => {
  const s = await render({ detail: detail({ pipeline: undefined, jobs: [] }, { head_pipeline: null }) });
  assert.ok(textOf(sectionOf(s.main, 'CI')).includes('No pipeline for this merge request'));
});

test('AC-7: a failed jobs or commits load shows an inline line and the rest renders', async () => {
  const s = await render({
    detail: detail({ jobs: [], jobsError: 'Not allowed (HTTP 403)', commits: [], commitsError: 'GitLab server error (HTTP 500)' }),
  });
  assert.ok(textOf(sectionOf(s.main, 'CI')).includes('Could not load jobs: Not allowed (HTTP 403)'));
  assert.ok(textOf(sectionOf(s.main, 'Commits')).includes('Could not load commits: GitLab server error (HTTP 500)'));
  assert.ok(textOf(sectionOf(s.main, 'Merge status')).includes('Pipeline is still running'), 'the rest renders');
  assert.ok(textOf(sectionOf(s.main, 'Comments')).includes('4 comments'));
});

test('AC-7: the description is the sanitized description_html, else the escaped description in a <pre>, else "No description"', async () => {
  const withHtml = await render();
  assert.ok(sectionOf(withHtml.main, 'Description').includes('<p>Retry no longer resets the button state.</p>'));

  const plain = await render({ detail: detail({}, { description_html: null, description: 'Plain <b>text</b> & more' }) });
  const plainSection = sectionOf(plain.main, 'Description');
  assert.match(plainSection, /<pre\b[^>]*>[^<]*Plain &lt;b&gt;text&lt;\/b&gt; &amp; more[^<]*<\/pre>/);

  for (const empty of [
    { description: null, description_html: null },
    { description: '', description_html: '' },
    { description: undefined, description_html: undefined },
    { description: '  \n ', description_html: '' },
  ]) {
    const s = await render({ detail: detail({}, empty) });
    assert.ok(textOf(sectionOf(s.main, 'Description')).includes('No description'), JSON.stringify(empty));
  }
});

test('AC-7: the description has a Show More button that controls the description (aria-expanded, aria-controls), and none without a description', async () => {
  const section = sectionOf((await render()).main, 'Description');
  const toggle = controlWithText(section, 'Show More');
  assert.equal(toggle.tag, 'button');
  assert.equal(toggle.attrs['aria-expanded'], 'false');
  const target = toggle.attrs['aria-controls'];
  assert.ok(target, 'aria-controls');
  assert.ok(tagsOf(section).some((t) => attrValue(t, 'id') === target), 'aria-controls names an element of the description');
  const none = sectionOf((await render({ detail: detail({}, { description: null, description_html: null }) })).main, 'Description');
  assert.equal(controlsOf(none).length, 0, 'no button without a description');
});

test('AC-7: each job shows the glyph of §9.3 for its status, in the colour variable of its row', async () => {
  const { renderShell } = await loadMrPage();
  const style = /<style\b[^>]*>([\s\S]*?)<\/style>/i.exec(renderShell('n0nce'))?.[1] ?? '';
  /** The --vscode-* variable a CSS class sets as its text colour, or undefined when the class has no colour rule. */
  const colourOf = (cls: string): string | undefined => {
    const rule = new RegExp(`\\.${cls}\\s*\\{([^}]*)\\}`).exec(style);
    return rule ? /(?:^|[\s;])color:\s*var\(--vscode-([A-Za-z-]+)/.exec(rule[1])?.[1] : undefined;
  };
  const table: Array<{ status: string; allowFailure?: boolean; glyph: string; variable: string }> = [
    { status: 'success', glyph: '✓', variable: 'testing-iconPassed' },
    { status: 'failed', glyph: '✕', variable: 'testing-iconFailed' },
    { status: 'failed', allowFailure: true, glyph: '!', variable: 'list-warningForeground' },
    { status: 'running', glyph: '●', variable: 'charts-blue' },
    { status: 'pending', glyph: '○', variable: 'charts-yellow' },
    { status: 'created', glyph: '○', variable: 'charts-yellow' },
    { status: 'preparing', glyph: '○', variable: 'charts-yellow' },
    { status: 'waiting_for_resource', glyph: '○', variable: 'charts-yellow' },
    { status: 'scheduled', glyph: '○', variable: 'charts-purple' },
    { status: 'manual', glyph: '▷', variable: 'charts-purple' },
    { status: 'canceled', glyph: '⊘', variable: 'disabledForeground' },
    { status: 'skipped', glyph: '–', variable: 'disabledForeground' },
  ];
  for (const row of table) {
    const label = `${row.status}${row.allowFailure ? ' (allowed to fail)' : ''}`;
    const s = await render({ detail: detail({ jobs: [job(41, 'only-job', 'solo', row.status, { allow_failure: row.allowFailure ?? false })] }) });
    const button = new RegExp('<button\\b[^>]*data-job="41"[^>]*>([\\s\\S]*?)</button>', 'i').exec(s.main)?.[1];
    assert.ok(button, `${label}: a job button`);
    const glyph = /<(\w+)\b([^>]*)>([^<]*)<\/\1>/.exec(button);
    assert.ok(glyph, `${label}: the glyph element`);
    assert.equal(glyph[3], row.glyph, `${label}: glyph`);
    assert.match(glyph[2], /aria-hidden="true"/, `${label}: the glyph is aria-hidden`);
    const classes = (/class="([^"]*)"/.exec(glyph[2])?.[1] ?? '').split(/\s+/);
    assert.ok(classes.some((cls) => colourOf(cls) === row.variable), `${label}: colour --vscode-${row.variable}, classes ${classes.join(' ')} give ${classes.map((c) => colourOf(c)).join(',')}`);
  }
});

test('AC-7: no glyph is read aloud: every ✓ ✕ ● ○ ▷ ⊘ – ⚠ on the page, in the panel and in the banner sits in an aria-hidden element', async () => {
  const every = ['success', 'failed', 'running', 'pending', 'created', 'scheduled', 'manual', 'canceled', 'skipped'].map((status, i) => job(60 + i, `job-${status}`, `stage-${status}`, status));
  const pages = [
    allHtml(await render({ detail: detail({ jobs: every, jobsError: undefined, commitsError: 'x' }) })),
    allHtml(await render({ detail: detail({ jobs: [], jobsError: 'x' }), error: { kind: 'other', message: 'x' } })),
    allHtml(await render({ detail: undefined, lastUpdated: undefined, error: { kind: 'other', message: 'x' } })),
  ];
  const withoutAriaHidden = (html: string): string => {
    let previous: string;
    do {
      previous = html;
      html = html.replace(/<(\w+)\b[^>]*\baria-hidden="true"[^>]*>[^<]*<\/\1>/gi, '');
    } while (html !== previous);
    return html;
  };
  for (const [i, page] of pages.entries()) {
    assert.ok(page.includes('aria-hidden="true"'), `page ${i}: has decorative glyphs`);
    assert.ok(!/[✓✕●○▷⊘⚠–]/.test(textOf(withoutAriaHidden(page))), `page ${i}: a glyph is read aloud: ${textOf(withoutAriaHidden(page)).match(/.{0,20}[✓✕●○▷⊘⚠–].{0,20}/)?.[0]}`);
  }
});

test('AC-7: the page is an HTML document with lang="en" and a title, and every button, stage summary and job row is at least 28 px tall (§9.7)', async () => {
  const { renderShell } = await loadMrPage();
  const shell = renderShell('n0nce');
  assert.match(shell, /^<!doctype html>/i, 'a full document');
  assert.match(shell, /<html\b[^>]*\blang="en"/i, '<html lang="en">');
  assert.match(shell, /<title>[^<]+<\/title>/i, 'a <title>');

  const style = /<style\b[^>]*>([\s\S]*?)<\/style>/i.exec(shell)?.[1] ?? '';
  const rules = [...style.matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1].split(',').map((s) => s.trim()), body: m[2] }));
  /** The largest min-height (px) of the rules whose selector names the class, and the element when `within` is given. */
  const minHeight = (cls: string, within?: string): number =>
    Math.max(
      0,
      ...rules
        .filter((r) => r.selectors.some((sel) => new RegExp(`\\.${cls}(?![\\w-])`).test(sel) && (within === undefined || sel.includes(within))))
        .map((r) => Number(/(?:^|[\s;])min-height:\s*(\d+)px/.exec(r.body)?.[1] ?? 0)),
    );
  const classesOf = (attrs: Record<string, string | undefined>): string[] => (attrs.class ?? '').split(/\s+/).filter(Boolean);

  // Every <button> the page can show: toolbar, error banner (with Update Token), the first-load panel, Show More, jobs.
  const withBanner = await render({ error: { kind: 'auth', message: 'Unauthorized (HTTP 401)' } });
  const panel = await render({ detail: undefined, lastUpdated: undefined, error: { kind: 'auth', message: 'Unauthorized (HTTP 401)' } });
  const buttons = [withBanner, panel].flatMap((s) => controlsOf(allHtml(s)).filter((c) => c.tag === 'button'));
  assert.ok(buttons.some((b) => b.text === 'Update Token') && buttons.some((b) => b.attrs['data-job'] !== undefined) && buttons.some((b) => b.text === 'Refresh'), 'the sample has Refresh, Update Token and a job');
  for (const b of buttons) {
    assert.ok(classesOf(b.attrs).some((cls) => minHeight(cls) >= 28), `button "${nameOf(b)}" (class "${b.attrs.class ?? ''}") has no rule with min-height of 28px or more`);
  }

  const s = await render();
  const stage = tagsOf(s.main).find((t) => t.name === 'details' && hasAttr(t, 'data-stage'));
  assert.ok(stage, 'a stage');
  assert.ok(
    (attrValue(stage, 'class') ?? '').split(/\s+/).some((cls) => cls !== '' && minHeight(cls, 'summary') >= 28),
    'the summary of a stage has min-height 28px',
  );

  // §9.3 Toolbar: each icon, the Open in GitLab link included, is a 28 px target: a rule on the element itself (not a state or a child)
  // gives it a height and a width (or min-) of 28 px or more.
  const sizePx = (cls: string, dimension: 'height' | 'width'): number =>
    Math.max(
      0,
      ...rules
        .filter((r) => r.selectors.some((sel) => new RegExp(`^[a-z]*\\.${cls}$`).test(sel.split(/[\s>+~]+/).at(-1) ?? '')))
        .flatMap((r) => [...r.body.matchAll(new RegExp(`(?:^|[\\s;])(?:min-)?${dimension}:\\s*(\\d+)px`, 'g'))].map((m) => Number(m[1]))),
    );
  for (const name of ['Refresh', 'Open in GitLab']) {
    const icon = controlNamed(s.header, name);
    assert.ok(
      classesOf(icon.attrs).some((cls) => sizePx(cls, 'height') >= 28 && sizePx(cls, 'width') >= 28),
      `the ${name} icon (class "${icon.attrs.class ?? ''}") has no rule making it at least 28 px tall and 28 px wide`,
    );
  }
});

test('AC-7: while refreshing the Refresh icon spins, and only where prefers-reduced-motion allows it (§9.3, DESIGN.md "Icon button")', async () => {
  const { renderShell } = await loadMrPage();
  const style = (/<style\b[^>]*>([\s\S]*?)<\/style>/i.exec(renderShell('n0nce'))?.[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
  // Every rule with the @media condition it sits in ('' at the top level). @keyframes only describes a motion, so it is skipped.
  const rules: Array<{ media: string; selectors: string[]; body: string }> = [];
  for (const m of style.matchAll(/@media([^{]*)\{((?:[^{}]*\{[^{}]*\})*[^{}]*)\}|@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}|([^{}@]+)\{([^{}]*)\}/g)) {
    if (m[1] !== undefined) {
      for (const inner of m[2].matchAll(/([^{}]+)\{([^{}]*)\}/g)) rules.push({ media: m[1].trim(), selectors: inner[1].split(',').map((x) => x.trim()), body: inner[2] });
    } else if (m[3] !== undefined) {
      rules.push({ media: '', selectors: m[3].split(',').map((x) => x.trim()), body: m[4] });
    }
  }
  const animated = rules.filter((r) => /(?:^|[\s;])animation(?:-name)?\s*:\s*(?!none\b)[^;\s]/.test(r.body));
  assert.ok(animated.length > 0, 'something on the page animates: the busy Refresh icon spins');

  // DESIGN.md: animation only when prefers-reduced-motion allows it. A rule may animate inside (prefers-reduced-motion: no-preference),
  // or anywhere if every one of its selectors is switched off (animation: none) under (prefers-reduced-motion: reduce).
  const switchedOff = (sel: string): boolean =>
    rules.some((r) => /prefers-reduced-motion\s*:\s*reduce/.test(r.media) && r.selectors.includes(sel) && /(?:^|[\s;])animation(?:-name)?\s*:\s*none\b/.test(r.body));
  for (const r of animated) {
    assert.ok(
      /prefers-reduced-motion\s*:\s*no-preference/.test(r.media) || r.selectors.every(switchedOff),
      `"${r.selectors.join(', ')}"${r.media === '' ? '' : ` in @media ${r.media}`} animates under prefers-reduced-motion: reduce`,
    );
  }

  // What spins is the busy Refresh: the animation is keyed to a class or attribute the Refresh icon has while refreshing and not when idle.
  const idle = controlNamed((await render()).header, 'Refresh');
  const busy = controlNamed((await render({ refreshing: true })).header, 'Refreshing…');
  const classes = (c: Control): string[] => (c.attrs.class ?? '').split(/\s+/).filter(Boolean);
  const busyClasses = classes(busy).filter((cls) => !classes(idle).includes(cls));
  const busyAttrs = Object.keys(busy.attrs).filter((name) => !(name in idle.attrs));
  const keyedToBusy = (sel: string): boolean => busyClasses.some((cls) => new RegExp(`\\.${cls}(?![\\w-])`).test(sel)) || busyAttrs.some((name) => sel.includes(`[${name}`));
  assert.ok(
    animated.some((r) => r.selectors.some(keyedToBusy)),
    `no animation is keyed to what only the busy Refresh has (${[...busyClasses.map((c) => `.${c}`), ...busyAttrs.map((a) => `[${a}]`)].join(' ')})`,
  );
});

test('AC-7: "Last updated" and the banner show the time of the last successful load, not the time the data was fetched', async () => {
  const loadedAt = Date.parse('2026-12-02T11:15:30Z');
  const fetchedAt = Date.parse('2026-12-02T09:05:10Z');
  const clock = (ms: number): string => new Date(ms).toLocaleTimeString('en-GB'); // §9.3: toLocaleTimeString('en-GB')
  const s = await render({ detail: detail({ fetchedAt }), lastUpdated: loadedAt, error: { kind: 'other', message: 'GitLab server error (HTTP 503)' } });
  assert.ok(textOf(s.header).includes(`Last updated ${clock(loadedAt)}`), textOf(s.header));
  assert.ok(textOf(s.banner).includes(`showing data from ${clock(loadedAt)}`), textOf(s.banner));
  assert.ok(!textOf(s.header).includes(clock(fetchedAt)) && !textOf(s.banner).includes(clock(fetchedAt)), 'the fetch time is not shown');
});

test('AC-7: wide pre blocks and tables in the description scroll inside a focusable, labelled container', async () => {
  const html = '<pre>' + 'x'.repeat(300) + '</pre><table><tbody><tr><td>cell</td></tr></tbody></table>';
  const s = await render({ detail: detail({}, { description_html: html }) });
  const containers = tagsOf(sectionOf(s.main, 'Description')).filter((t) => attrValue(t, 'tabindex') === '0');
  assert.ok(containers.length >= 2, `one focusable container per pre and table, got ${containers.length}`);
  assert.ok(containers.every((t) => (attrValue(t, 'aria-label') ?? '').length > 0), 'each is labelled');
});

test('AC-7: Commits (<n>) lists title, short id, author and age, linking to web_url or the project\'s /-/commit/<id>', async () => {
  const s = await render();
  const section = sectionOf(s.main, 'Commits');
  const text = textOf(section);
  assert.ok(text.startsWith('Commits (3)'), text);
  for (const needle of ['Fix retry state', 'a1b2c3d4', 'Add regression test', 'b2c3d4e5', 'Rename helper', 'c3d4e5f6', 'Jane Doe', '2h ago']) {
    assert.ok(text.includes(needle), `${needle} in ${text}`);
  }
  assert.equal(controlWithText(section, 'Fix retry state').attrs.href, COMMIT_A.web_url);
  assert.equal(controlWithText(section, 'Add regression test').attrs.href, `${BASE_URL}/acme/sub/api/-/commit/${COMMIT_B.id}`);
  assert.ok(!text.includes('see all in GitLab'), 'no overflow link under 20');
});

test('AC-7: with more than 20 commits the heading is "Commits (20+)" and the last row links to <web_url>/commits', async () => {
  const twenty = Array.from({ length: 20 }, (_, i) => commitN(i + 1));
  const s = await render({ detail: detail({ commits: twenty, moreCommits: true }) });
  const section = sectionOf(s.main, 'Commits');
  assert.ok(textOf(section).startsWith('Commits (20+)'), textOf(section));
  assert.equal(controlWithText(section, 'Showing the 20 most recent commits — see all in GitLab').attrs.href, `${MR_WEB_URL}/commits`);

  const none = await render({ detail: detail({ commits: [] }) });
  assert.ok(textOf(sectionOf(none.main, 'Commits')).startsWith('Commits (0)'));
});

test('AC-7: with no commits and no error the Commits section reads "Commits (0)" and the muted text "No commits", with no empty list', async () => {
  const none = await render({ detail: detail({ commits: [] }) });
  const section = sectionOf(none.main, 'Commits');
  assert.equal(textOf(section), 'Commits (0) No commits');
  assert.ok(await isMuted(section, 'No commits'), 'muted, as "No description" is');
  assert.equal(await isMuted(section, 'Commits (0)'), false, 'the heading is not muted, so the check tells the two apart');
  assert.deepEqual(tagsOf(section).filter((t) => t.name === 'ul' || t.name === 'li' || t.name === 'ol'), [], 'no empty list');
  assert.deepEqual(controlsOf(section), [], 'nothing to click');

  // "(and no error)": a failed commits request says why and does not claim there are none (§9.4).
  const failed = textOf(sectionOf((await render({ detail: detail({ commits: [], commitsError: 'Not found (HTTP 404)' }) })).main, 'Commits'));
  assert.ok(failed.includes('Could not load commits: Not found (HTTP 404)'), failed);
  assert.ok(!failed.includes('No commits'), failed);
  assert.ok(!textOf(sectionOf((await render()).main, 'Commits')).includes('No commits'), 'with commits it is not shown');
});

test('AC-7: Comments shows the count with a link to <web_url>#notes, or "No comments" with "Comment in GitLab"', async () => {
  const four = sectionOf((await render()).main, 'Comments');
  assert.ok(textOf(four).includes('4 comments'));
  assert.equal(controlWithText(four, 'View comments in GitLab').attrs.href, `${MR_WEB_URL}#notes`);

  const one = sectionOf((await render({ detail: detail({}, { user_notes_count: 1 }) })).main, 'Comments');
  assert.ok(textOf(one).includes('1 comment'));
  assert.ok(!textOf(one).includes('1 comments'));

  const none = sectionOf((await render({ detail: detail({}, { user_notes_count: 0 }) })).main, 'Comments');
  assert.ok(textOf(none).includes('No comments'));
  assert.ok((controlWithText(none, 'Comment in GitLab').attrs.href ?? '').startsWith(MR_WEB_URL));
});

test('AC-7: the sidebar shows people as @username with the display name in title, ✓ and a hidden "approved" only for known approvals', async () => {
  const s = await render();
  const reviewers = textOf(sectionOf(s.aside, 'Reviewers'));
  const bob = reviewers.slice(reviewers.indexOf('@bob'), reviewers.indexOf('@amy'));
  const amy = reviewers.slice(reviewers.indexOf('@amy'));
  assert.ok(bob.includes('✓') && bob.includes('approved'), `@bob: ${bob}`);
  assert.ok(!amy.includes('✓') && !amy.includes('approved'), `@amy: ${amy}`);
  assert.ok(sectionOf(s.aside, 'Reviewers').includes('title="Bob Roe"'));
  assert.ok(textOf(sectionOf(s.aside, 'Assignees')).includes('@jane'));
  assert.ok(sectionOf(s.aside, 'Assignees').includes('title="Jane Doe"'));
  const labels = textOf(sectionOf(s.aside, 'Labels'));
  assert.ok(labels.includes('bug') && labels.includes('backend'), labels);
  assert.equal(controlWithText(sectionOf(s.aside, 'Milestone'), 'v1.4').attrs.href, `${BASE_URL}/acme/sub/api/-/milestones/5`);

  const unknown = await render({ detail: detail({ approvedBy: undefined }) });
  assert.ok(!textOf(sectionOf(unknown.aside, 'Reviewers')).includes('✓'), 'approvals unknown: no ✓');

  // §9.3: a reviewer gets ✓. An assignee who also approved is not a reviewer, so Assignees never shows it.
  const assigneeApproved = await render({ detail: detail({ approvedBy: [BOB, JANE] }) });
  assert.ok(!textOf(sectionOf(assigneeApproved.aside, 'Assignees')).includes('✓'), 'no ✓ under Assignees');
  assert.ok(!textOf(sectionOf(assigneeApproved.aside, 'Assignees')).includes('approved'), 'no hidden "approved" under Assignees');
});

test('AC-7: an empty part of the sidebar reads "None", and a milestone without web_url is plain text', async () => {
  const s = await render({ detail: detail({}, { reviewers: [], assignees: [], labels: [], milestone: null }) });
  for (const heading of ['Reviewers', 'Assignees', 'Labels', 'Milestone']) {
    assert.ok(textOf(sectionOf(s.aside, heading)).includes('None'), heading);
  }
  const plain = await render({ detail: detail({}, { milestone: { id: 5, title: 'v1.4' } }) });
  const milestone = sectionOf(plain.aside, 'Milestone');
  assert.ok(textOf(milestone).includes('v1.4'));
  assert.equal(controlsOf(milestone).length, 0, 'no link without a web_url');
});

test('AC-7: the shell has the landmarks header, main and aside (labelled "Merge request details") in that DOM order, and one polite status region', async () => {
  const { renderShell } = await loadMrPage();
  const html = renderShell('n0nce');
  const body = html.slice(html.search(/<body\b/i));
  const order = [...body.matchAll(/<(header|main|aside)\b/gi)].map((m) => m[1].toLowerCase());
  assert.deepEqual(order, ['header', 'main', 'aside'], 'the DOM order is the tab order (§9.3)');
  const aside = tagsOf(body).find((t) => t.name === 'aside');
  assert.ok(aside);
  assert.equal(attrValue(aside, 'aria-label'), 'Merge request details');
  const statusRegions = tagsOf(body).filter((t) => attrValue(t, 'role') === 'status');
  assert.equal(statusRegions.length, 1, 'one role="status" region, for "Last updated …" (§9.7)');
  assert.equal(attrValue(statusRegions[0], 'aria-live') ?? 'polite', 'polite');
});

test('AC-7: the page has one h1 and one h2 per section, even when the description brings its own headings', async () => {
  const description = '<h1>Top heading</h1><h2>Second heading</h2><h3>Third</h3><h6>Sixth</h6><p>text</p>';
  const s = await render({ detail: detail({}, { description_html: description }) });
  const page = allHtml(s);
  assert.equal(tagsOf(page).filter((t) => t.name === 'h1').length, 1, 'one <h1> (§9.7)');
  const headings = [...page.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)].map((m) => textOf(m[1]).replace(/ \(.*\)$/, ''));
  assert.deepEqual(headings, ['Description', 'CI', 'Merge status', 'Commits', 'Comments', 'Assignees', 'Reviewers', 'Labels', 'Milestone'], 'an <h2> per section and no other');
  const text = textOf(sectionOf(s.main, 'Description'));
  for (const needle of ['Top heading', 'Second heading', 'Third', 'Sixth']) assert.ok(text.includes(needle), `${needle} still shows`);
});

// ---------------------------------------------------------------------------------------------
// AC-8: sanitizing, escaping, hrefs and CSP (S3)
// ---------------------------------------------------------------------------------------------

/** Spec §8.1, exact. */
const cspFor = (nonce: string): string =>
  `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src data:; base-uri 'none'; form-action 'none';`;

test('AC-8: renderShell carries the CSP of §8.1, with the nonce, as the first child of head', async () => {
  const { renderShell } = await loadMrPage();
  const nonce = 'Zm9vYmFyYmF6cXV4MTIzNA==';
  const html = renderShell(nonce);
  const first = /<head\b[^>]*>\s*(<meta\b[^>]*>)/i.exec(html);
  assert.ok(first, 'the first child of <head> is a <meta>');
  const [meta] = tagsOf(first[1]);
  assert.equal(attrValue(meta, 'http-equiv')?.toLowerCase(), 'content-security-policy');
  assert.equal(decodeEntities(attrValue(meta, 'content') ?? ''), cspFor(nonce));
  // A different nonce gives a different policy: nothing is hard-coded.
  const other = /<head\b[^>]*>\s*(<meta\b[^>]*>)/i.exec(renderShell('another-nonce'));
  assert.ok(other);
  assert.equal(decodeEntities(attrValue(tagsOf(other[1])[0], 'content') ?? ''), cspFor('another-nonce'));
});

test('AC-8: renderShell has one nonce\'d style and one nonce\'d script, no inline handlers, no outside URLs, lang and title', async () => {
  const { renderShell } = await loadMrPage();
  const nonce = 'Zm9vYmFyYmF6cXV4MTIzNA==';
  const html = renderShell(nonce);
  const tags = tagsOf(html);
  const styles = tags.filter((t) => t.name === 'style');
  const scripts = tags.filter((t) => t.name === 'script');
  assert.equal(styles.length, 1);
  assert.equal(scripts.length, 1);
  assert.equal(attrValue(styles[0], 'nonce'), nonce);
  assert.equal(attrValue(scripts[0], 'nonce'), nonce);
  assert.ok(!scripts[0].attrs.some((a) => a.name === 'src'), 'the script is inline');
  for (const tag of tags) {
    assert.ok(!tag.attrs.some((a) => a.name.startsWith('on')), `<${tag.name}> has an event handler`);
    assert.ok(!['link', 'iframe', 'img', 'object', 'embed', 'base'].includes(tag.name), `<${tag.name}> in the shell`);
    for (const attr of tag.attrs.filter((a) => ['href', 'src', 'action', 'data'].includes(a.name))) {
      assert.ok(!/^(?:https?:)?\/\//i.test(attr.value ?? ''), `<${tag.name} ${attr.name}> points outside the page`);
    }
  }
  assert.equal(attrValue(tags.find((t) => t.name === 'html') as Tag, 'lang'), 'en');
  assert.ok(/<title>[^<]*<\/title>/i.test(html), 'a <title>');
  assert.equal(countOf(html.toLowerCase(), '<h1'), 0, 'the shell holds empty containers; the sections bring the <h1>');
});

test('AC-8: the style sheet takes its colours from --vscode-* variables, loads nothing, and has two columns from 720 px with a 260 px sidebar', async () => {
  const { renderShell } = await loadMrPage();
  const style = /<style\b[^>]*>([\s\S]*?)<\/style>/i.exec(renderShell('n0nce'))?.[1] ?? '';
  assert.ok(style.length > 0, 'an inline style sheet');
  assert.ok(!/url\s*\(|@import|@font-face/i.test(style), 'it loads nothing (the CSP has img-src data: only and no font-src)');
  assert.ok(!/:[^;{}]*(?:#[0-9a-f]{3,8}\b|\b(?:rgb|rgba|hsl|hsla)\s*\()/i.test(style), 'no hard-coded colour: every colour is a theme variable (§9.3 Styling)');
  // §9.3 Styling: the families of variables it names.
  for (const variable of [
    'foreground', 'editor-background', 'descriptionForeground', 'widget-border', 'textLink-foreground',
    'button-secondaryBackground', 'button-secondaryForeground', 'button-background', 'button-foreground',
    'badge-background', 'badge-foreground', 'inputValidation-warningBackground', 'inputValidation-warningBorder', 'focusBorder', 'contrastBorder',
  ]) {
    assert.ok(style.includes(`--vscode-${variable}`), `--vscode-${variable} is used`);
  }
  assert.match(style, /:focus-visible\s*\{[^}]*outline:\s*1px solid var\(--vscode-focusBorder\)/, ':focus-visible shows a 1 px focusBorder outline (§9.7)');
  assert.match(style, /@media\s*\(min-width:\s*720px\)[^@]*260px/, 'two columns from 720 px, the sidebar 260 px wide (§9.3)');
});

test('AC-8: the page script posts only ready, refresh, openJobLog, updateToken, the three actions of ADR 0015 and comment (ADR 0016), builds selectors with CSS.escape and sends nothing out', async () => {
  const { renderShell } = await loadMrPage();
  const script = /<script\b[^>]*>([\s\S]*?)<\/script>/i.exec(renderShell('n0nce'))?.[1] ?? '';
  assert.ok(script.length > 0, 'an inline script');
  const types = ['ready', 'refresh', 'openJobLog', 'updateToken', 'approve', 'unapprove', 'merge', 'comment'];
  for (const type of types) assert.ok(script.includes(type), `the script knows the "${type}" message`);
  const literalTypes = [...script.matchAll(/\btype\s*:\s*['"]([A-Za-z]+)['"]/g)].map((m) => m[1]);
  for (const type of literalTypes) assert.ok(types.includes(type), `unexpected message type "${type}"`);
  assert.ok(!/postMessage\([^)]*\b(url|href|command|token|uri)\b/i.test(script), 'no message carries a URL, a command or a token');
  assert.ok(script.includes('CSS.escape'), 'selectors from data-stage and data-job use CSS.escape');
  assert.ok(script.includes('textContent') && /document\.title\s*=/.test(script), 'title and announce are set as plain text');
  assert.ok(!/\beval\s*\(|new\s+Function\b|document\.write|window\.open|location\s*\.\s*(href|assign|replace)|\bfetch\s*\(|XMLHttpRequest|WebSocket|importScripts/.test(script), 'the script reaches nowhere');
});

// The §7.6 gate (finding F16): what the extension accepts from the webview, as the pure function the wiring calls.
type MessageGate = Parameters<(typeof import('../src/mrPage.ts'))['acceptMessage']>[1];
const jobIdsOf = (jobs: readonly GlJob[]): ReadonlySet<number> => new Set(jobs.map((j) => j.id));
/** A loaded merge request (the 42 jobs of the fixture), no error, account still there. */
const gate = (over: Partial<MessageGate> = {}): MessageGate => ({ jobIds: jobIdsOf(JOBS_42), removed: false, ...over });

test('AC-8: acceptMessage (§7.6) ignores what is not an object with a type, and every type but ready, refresh, openJobLog and updateToken', async () => {
  const { acceptMessage } = await loadMrPage();
  const notMessages: unknown[] = [
    undefined,
    null,
    'ready',
    42,
    true,
    [],
    ['ready'],
    () => 'ready',
    Symbol('ready'),
    {},
    { type: undefined },
    { type: null },
    { type: 42 },
    { type: true },
    { type: ['ready'] },
    { type: { toString: () => 'ready' } },
    { Type: 'ready' },
    { kind: 'ready' },
    { message: { type: 'ready' } },
  ];
  for (const [i, msg] of notMessages.entries()) assert.equal(acceptMessage(msg, gate({ errorKind: 'auth' })), undefined, `not a message, case ${i}`);

  const unknownTypes = [
    '',
    'READY',
    'Ready',
    ' ready',
    'ready ',
    'refresh\n',
    'REFRESH',
    'openJoblog',
    'openJobLog ',
    'updatetoken',
    'updateTokens',
    'open',
    'openUrl',
    'openExternal',
    'openLink',
    'command',
    'executeCommand',
    'addAccount',
    'copy',
    '__proto__',
    'constructor',
    'toString',
    'hasOwnProperty',
  ];
  for (const type of unknownTypes) {
    assert.equal(acceptMessage({ type }, gate({ errorKind: 'auth' })), undefined, JSON.stringify(type));
    assert.equal(acceptMessage({ type, url: 'https://evil.example/', command: 'workbench.action.reloadWindow', jobId: 7001 }, gate({ errorKind: 'auth' })), undefined, `${type} with a url and a command`);
  }
});

test('AC-8: acceptMessage (§7.6) passes the four messages on with their validated fields only, never a url, a command or an id the page adds', async () => {
  const { acceptMessage } = await loadMrPage();
  const extras = { url: 'https://evil.example/', href: 'https://evil.example/', command: 'workbench.action.reloadWindow', token: 'x', accountId: 'other', projectId: 1 };
  assert.deepEqual(acceptMessage({ type: 'ready' }, gate()), { type: 'ready' });
  assert.deepEqual(acceptMessage({ type: 'ready', ...extras }, gate()), { type: 'ready' });
  assert.deepEqual(acceptMessage({ type: 'refresh' }, gate()), { type: 'refresh' });
  assert.deepEqual(acceptMessage({ type: 'refresh', ...extras }, gate()), { type: 'refresh' });
  assert.deepEqual(acceptMessage({ type: 'openJobLog', jobId: 7001 }, gate()), { type: 'openJobLog', jobId: 7001 });
  assert.deepEqual(acceptMessage({ type: 'openJobLog', jobId: 7001, ...extras }, gate()), { type: 'openJobLog', jobId: 7001 });
  assert.deepEqual(acceptMessage({ type: 'updateToken' }, gate({ errorKind: 'auth' })), { type: 'updateToken' });
  assert.deepEqual(acceptMessage({ type: 'updateToken', ...extras }, gate({ errorKind: 'auth' })), { type: 'updateToken' });
  // ready and refresh do not depend on a loaded merge request or on an error.
  assert.deepEqual(acceptMessage({ type: 'ready' }, { jobIds: new Set(), removed: false }), { type: 'ready' });
  assert.deepEqual(acceptMessage({ type: 'refresh' }, { jobIds: new Set(), removed: false }), { type: 'refresh' });
  for (const errorKind of ['auth', 'notFound', 'network', 'notJson', 'other'] as const) {
    assert.deepEqual(acceptMessage({ type: 'refresh' }, gate({ errorKind })), { type: 'refresh' }, errorKind);
  }
});

test('AC-8: acceptMessage (§7.6) honours openJobLog only for a safe integer jobId of a job in the loaded merge request', async () => {
  const { acceptMessage } = await loadMrPage();
  const open = (jobId: unknown, state: MessageGate = gate()) => acceptMessage({ type: 'openJobLog', jobId }, state);

  for (const job_ of JOBS_42) assert.deepEqual(open(job_.id), { type: 'openJobLog', jobId: job_.id }, `job ${job_.id} is in the merge request`);

  // A number that is not one of the loaded jobs.
  for (const jobId of [0, 1, 99, 424_242, -100, -7001, 7000, 7004]) assert.equal(open(jobId), undefined, `unknown job ${jobId}`);
  // Not an integer.
  for (const jobId of [7001.5, 7001.000001, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) assert.equal(open(jobId), undefined, `not an integer: ${jobId}`);
  // Not a number, even when it reads like a job id.
  for (const jobId of ['7001', ' 7001', '7001 ', '0x1b59', '7001.0', [7001], { valueOf: () => 7001 }, new Number(7001), true, null, undefined, 7001n]) {
    assert.equal(open(jobId), undefined, `not a number: ${typeof jobId} ${String(jobId)}`);
  }
  assert.equal(acceptMessage({ type: 'openJobLog' }, gate()), undefined, 'no jobId at all');

  // Safe integers only, even when the number is in the set.
  const unsafe = Number.MAX_SAFE_INTEGER + 1;
  const edge = { jobIds: new Set([Number.MAX_SAFE_INTEGER, unsafe, unsafe + 2]), removed: false };
  assert.deepEqual(open(Number.MAX_SAFE_INTEGER, edge), { type: 'openJobLog', jobId: Number.MAX_SAFE_INTEGER });
  assert.equal(open(unsafe, edge), undefined, '2^53 is not a safe integer');
  assert.equal(open(unsafe + 2, edge), undefined, '2^53 + 2 is not a safe integer');

  // No merge request loaded yet (no jobs): no job to open.
  for (const jobId of [7001, 100, 0]) assert.equal(open(jobId, { jobIds: new Set(), removed: false }), undefined, `no jobs loaded, job ${jobId}`);
  // A merge request with no pipeline: its jobs are the ones of the last load, not the ones the page remembers.
  assert.equal(open(7001, gate({ jobIds: jobIdsOf([job(1, 'only', 'x', 'success')]) })), undefined);
});

test('RF-3: acceptMessage (§7.6) honours updateToken only while the current error is an auth error', async () => {
  const { acceptMessage } = await loadMrPage();
  assert.deepEqual(acceptMessage({ type: 'updateToken' }, gate({ errorKind: 'auth' })), { type: 'updateToken' });
  for (const errorKind of ['notFound', 'network', 'notJson', 'other', 'removed'] as const) {
    assert.equal(acceptMessage({ type: 'updateToken' }, gate({ errorKind })), undefined, `error kind ${errorKind}`);
  }
  assert.equal(acceptMessage({ type: 'updateToken' }, gate()), undefined, 'no error at all');
  assert.equal(acceptMessage({ type: 'updateToken' }, { jobIds: new Set(), removed: false }), undefined, 'nothing loaded and no error');
});

test('RF-3: acceptMessage (§7.6) ignores everything but ready once the account is removed, and still answers ready', async () => {
  const { acceptMessage } = await loadMrPage();
  const removed = gate({ removed: true, errorKind: 'auth' });
  assert.deepEqual(acceptMessage({ type: 'ready' }, removed), { type: 'ready' }, 'a re-shown tab gets the removed-account panel, not a blank page');
  assert.deepEqual(acceptMessage({ type: 'ready', url: 'https://evil.example/' }, removed), { type: 'ready' });
  assert.equal(acceptMessage({ type: 'refresh' }, removed), undefined, 'refresh');
  assert.equal(acceptMessage({ type: 'openJobLog', jobId: 7001 }, removed), undefined, 'openJobLog of a job that is loaded');
  assert.equal(acceptMessage({ type: 'updateToken' }, removed), undefined, 'updateToken during an auth error');
  assert.equal(acceptMessage({ type: 'something' }, removed), undefined, 'unknown');
  assert.equal(acceptMessage(null, removed), undefined, 'not a message');
});

test('AC-8: escapeHtml encodes & < > " and \', and decoding gives the input back', async () => {
  const { escapeHtml } = await loadMrPage();
  assert.equal(escapeHtml('plain text 123'), 'plain text 123');
  assert.equal(escapeHtml('a & b'), 'a &amp; b');
  assert.equal(escapeHtml('<b>x</b>'), '&lt;b&gt;x&lt;/b&gt;');
  assert.equal(escapeHtml('say "hi"'), 'say &quot;hi&quot;');
  assert.equal(escapeHtml('&amp;'), '&amp;amp;', 'already-encoded text is encoded again');
  assert.match(escapeHtml("it's"), /^it(?:&#0?39;|&#x27;|&apos;)s$/);
  for (const input of ['"><img src=x onerror=alert(1)>', "' onmouseover='alert(1)", '<script>alert("x")</script> & more', 'a"b\'c<d>e&f']) {
    const out = escapeHtml(input);
    assert.ok(!/[<>"']/.test(out), `no raw < > " ' left in ${out}`);
    assert.equal(decodeEntities(out), input);
  }
});

test('AC-8: a URL from GitLab data is written into its href with & encoded (an attribute value is escaped like any text)', async () => {
  const withQuery = (path: string): string => `${BASE_URL}${path}?a=1&b=2&lt=3`;
  const mrUrl = withQuery(`/${PROJECT_PATH}/-/merge_requests/510`);
  const s = await render({
    detail: detail(
      {
        pipeline: { ...PIPELINE, web_url: withQuery('/acme/sub/api-fork/-/pipelines/5001') },
        commits: [{ ...COMMIT_A, web_url: withQuery('/acme/sub/api/-/commit/a1b2c3d4') }],
      },
      { web_url: mrUrl, milestone: { id: 5, title: 'v1.4', web_url: withQuery('/acme/sub/api/-/milestones/5') } },
    ),
  });
  const expected = [mrUrl, withQuery('/acme/sub/api-fork/-/pipelines/5001'), withQuery('/acme/sub/api/-/commit/a1b2c3d4'), withQuery('/acme/sub/api/-/milestones/5')];
  const raw = tagsOf(allHtml(s)).flatMap((t) => t.attrs.filter((a) => a.name === 'href').map((a) => a.value ?? ''));
  for (const url of expected) {
    const written = raw.find((value) => decodeEntities(value) === url);
    assert.ok(written, `an href that decodes to ${url}; got ${raw.join(' | ')}`);
    assert.ok(written.includes('&amp;b=2&amp;lt=3'), `& is written as &amp; in ${written}`);
    assert.ok(!/&(?!amp;)/.test(written), `no bare & in ${written}`);
  }
});

test('AC-8: safeHref keeps absolute http and https URLs, resolves relative ones on the instance, keeps #fragments and query-less mailto', async () => {
  const { safeHref } = await loadMrPage();
  assert.equal(safeHref('https://example.org/a?b=1#c', BASE_URL), 'https://example.org/a?b=1#c');
  assert.equal(safeHref('http://example.org', BASE_URL), 'http://example.org/');
  assert.equal(safeHref('  https://example.org/a  ', BASE_URL), 'https://example.org/a', 'trimmed');
  assert.equal(safeHref('/acme/api/-/issues/1', BASE_URL), `${BASE_URL}/acme/api/-/issues/1`);
  assert.equal(safeHref('relative/page', BASE_URL), `${BASE_URL}/relative/page`);
  assert.equal(safeHref('#note_12', BASE_URL), '#note_12');
  assert.equal(safeHref('mailto:x@y.example', BASE_URL), 'mailto:x@y.example');
  assert.equal(safeHref('mailto:x@y.example?attach=/etc/passwd', BASE_URL), 'mailto:x@y.example', 'the query is removed');
  // §7.5: new URL(raw, baseUrl + '/'), so a sub-path install keeps its sub-path for a path with no leading slash.
  assert.equal(safeHref('relative/page', `${BASE_URL}/gitlab`), `${BASE_URL}/gitlab/relative/page`);
  assert.equal(safeHref('relative/page', `${BASE_URL}/gitlab/`), `${BASE_URL}/gitlab/relative/page`, 'a trailing slash on the base does not double up');
  assert.equal(safeHref('/uploads/aa/shot.png', `${BASE_URL}/gitlab`), `${BASE_URL}/uploads/aa/shot.png`, 'a path with a leading slash is from the root, as for any browser');
});

test('AC-8: safeHref rejects every other scheme and every address that leaves the instance without a scheme', async () => {
  const { safeHref } = await loadMrPage();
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
  ]) {
    assert.equal(safeHref(raw, BASE_URL), undefined, JSON.stringify(raw));
  }
});

test('AC-8: safeHref rejects a mailto whose address holds an encoded ? or & in any case, because that is a query in disguise, and keeps every other mailto', async () => {
  const { safeHref } = await loadMrPage();
  for (const raw of [
    'mailto:x@y.example%3Fcc=z@w.example',
    'mailto:x%3Fattach=/etc/passwd@y.example',
    'mailto:x@y.example%3fcc=z',
    'mailto:x@y.example%3Fbcc=z%26cc=w',
    'mailto:x@y.example%26cc=z',
    'mailto:x@y.example%26',
    'mailto:x%26y@y.example',
    'mailto:a@y.example,b@y.example%3Fcc=z',
    'mailto:x@y.example%3Fcc=z?bcc=q',
    'MAILTO:x@y.example%3Fcc=z',
    'MailTo:x@y.example%26cc=z',
    '  mailto:x@y.example%3fcc=z  ',
  ]) {
    assert.equal(safeHref(raw, BASE_URL), undefined, JSON.stringify(raw));
  }
  for (const raw of ['mailto:x@y.example', 'mailto:jane.doe@y.example', 'mailto:jane%2Bdoe@y.example', 'mailto:a@y.example,b@y.example']) {
    assert.equal(safeHref(raw, BASE_URL), raw, `${raw} stays`);
  }
});

test('AC-8: a description link to a mailto with an encoded ? or & keeps its text and loses its href, on the page too', async () => {
  const { sanitizeDescription } = await loadMrPage();
  const html =
    '<p><a href="mailto:x%3Fattach=1@y.example">one</a> <a href="mailto:x@y.example%26cc=z">two</a> <a href="mailto:x@y.example%3fbcc=z">three</a> ' +
    '<a href="mailto:x@y.example">four</a> <a href="mailto:x@y.example?cc=z">five</a></p>';
  const out = sanitizeDescription(html, BASE_URL);
  assertSanitized(out, 'mailto links');
  assert.deepEqual(
    linkTexts(out),
    [
      { href: undefined, text: 'one' },
      { href: undefined, text: 'two' },
      { href: undefined, text: 'three' },
      { href: 'mailto:x@y.example', text: 'four' },
      { href: 'mailto:x@y.example', text: 'five' },
    ],
  );
  assert.ok(textOf(out).includes('one two three four five'), textOf(out));

  const page = await render({ detail: detail({}, { description_html: html }) });
  assertInertHtml(allHtml(page), 'page with mailto links', ['script', 'iframe', 'form', 'img']);
  const hrefs = hrefsOf(sectionOf(page.main, 'Description'));
  assert.deepEqual(hrefs, ['mailto:x@y.example', 'mailto:x@y.example']);
});

// ---- F30: a mailto address with an encoded CR or LF ---------------------------------------------------------------------------

test('AC-8: safeHref rejects a mailto whose address holds an encoded CR or LF (%0D, %0A) in any case, because the mail client reads it as a new header line, and keeps every other mailto (F30)', async () => {
  const { safeHref } = await loadMrPage();
  for (const raw of [
    'mailto:x@y.example%0D%0ABcc:evil@z.example',
    'mailto:x@y.example%0d%0abcc:evil@z.example',
    'mailto:x@y.example%0D%0abcc:evil@z.example',
    'mailto:x@y.example%0d%0ABcc:evil@z.example',
    'mailto:x@y.example%0D',
    'mailto:x@y.example%0d',
    'mailto:x@y.example%0A',
    'mailto:x@y.example%0a',
    'mailto:x%0D%0ABcc:evil@z.example@y.example',
    'mailto:a@y.example,b@y.example%0ABcc:evil@z.example',
    'MAILTO:x@y.example%0D%0ABcc:evil@z.example',
    'MailTo:x@y.example%0a',
    '  mailto:x@y.example%0D%0ABcc:evil@z.example  ',
    'mailto:x@y.example%0D%0A%3Fbcc=z',
  ]) {
    assert.equal(safeHref(raw, BASE_URL), undefined, JSON.stringify(raw));
  }
  for (const raw of ['mailto:x@y.example', 'mailto:jane.doe@y.example', 'mailto:jane%2Bdoe@y.example', 'mailto:a@y.example,b@y.example']) {
    assert.equal(safeHref(raw, BASE_URL), raw, `${raw} stays`);
  }
  // The query is dropped whole, so a CR or LF inside it is gone with it (§7.5: mailto with the query removed).
  assert.equal(safeHref('mailto:x@y.example?subject=a%0D%0Ab&body=c%0Ad', BASE_URL), 'mailto:x@y.example');
});

test('AC-8: whatever a mailto looks like, the href safeHref gives back has no query and no encoded or raw ? & CR or LF in it (F23, F30)', async () => {
  const { safeHref } = await loadMrPage();
  const inputs = [
    'mailto:x@y.example',
    'mailto:x@y.example?cc=z',
    'mailto:x@y.example\r\nBcc: evil@z.example',
    'mailto:x@y.example\nBcc:evil@z.example',
    'mailto:x@y.example\rBcc:evil@z.example',
    'mailto:x@y.example%0D%0ABcc:evil@z.example',
    'mailto:x@y.example%3Fcc=z',
    'mailto:x@y.example%26cc=z',
    'mailto:x@y.example#frag%0D%0A',
  ];
  for (const raw of inputs) {
    const href = safeHref(raw, BASE_URL);
    if (href === undefined) continue;
    assert.ok(href.startsWith('mailto:'), `${JSON.stringify(raw)} -> ${href}`);
    assert.ok(!/[?&\r\n#]|%0d|%0a|%3f|%26/i.test(href), `${JSON.stringify(raw)} -> ${JSON.stringify(href)}`);
  }
});

test('AC-8: a description link to a mailto with an encoded CR or LF keeps its text and loses its href, in the sanitizer and on the page (F30)', async () => {
  const { sanitizeDescription } = await loadMrPage();
  const html =
    '<p><a href="mailto:x@y.example%0D%0ABcc:evil@z.example">one</a> <a href="mailto:x@y.example%0abcc:evil@z.example">two</a> ' +
    '<a href="mailto:x@y.example%0A">three</a> <a href="mailto:x@y.example">four</a></p>';
  const out = sanitizeDescription(html, BASE_URL);
  assertSanitized(out, 'mailto links with CR LF');
  assert.deepEqual(linkTexts(out), [
    { href: undefined, text: 'one' },
    { href: undefined, text: 'two' },
    { href: undefined, text: 'three' },
    { href: 'mailto:x@y.example', text: 'four' },
  ]);
  assert.ok(textOf(out).includes('one two three four'), textOf(out));

  const page = await render({ detail: detail({}, { description_html: html }) });
  assertInertHtml(allHtml(page), 'page with CR LF mailto links', ['script', 'iframe', 'form', 'img']);
  assert.deepEqual(hrefsOf(sectionOf(page.main, 'Description')), ['mailto:x@y.example']);
  assert.ok(!/%0d|%0a/i.test(allHtml(page)), 'no encoded CR or LF left anywhere in the page');
});

// ---- F29: a link built from GitLab data goes only to the account's own origin (§7.5 accountHref) ---------------------------

test('AC-8: accountHref keeps an http(s) URL on the account\'s own origin, resolves a relative one on it, and gives undefined for any other origin, scheme or non-link (F29)', async () => {
  const { accountHref } = await loadMrPage();
  const kept: Array<[string, string, string]> = [
    // [raw, account base URL, expected]
    ['https://gitlab.example.com/acme/api/-/pipelines/5', BASE_URL, 'https://gitlab.example.com/acme/api/-/pipelines/5'],
    ['https://gitlab.example.com/x?a=1#b', BASE_URL, 'https://gitlab.example.com/x?a=1#b'],
    ['  https://gitlab.example.com/x  ', BASE_URL, 'https://gitlab.example.com/x'],
    ['/acme/api/-/pipelines/5', BASE_URL, 'https://gitlab.example.com/acme/api/-/pipelines/5'],
    ['https://GITLAB.example.com/x', BASE_URL, 'https://gitlab.example.com/x'],
    ['https://gitlab.example.com:443/x', BASE_URL, 'https://gitlab.example.com/x'], // the default port is the same origin
    ['https://gitlab.example.com/x', `${BASE_URL}/`, 'https://gitlab.example.com/x'],
    // A sub-path install: only the origin counts, so the whole host is the account's (§7.5: "a sub-path is not enforced").
    ['https://gitlab.example.com/gitlab/acme/-/merge_requests/1', `${BASE_URL}/gitlab`, 'https://gitlab.example.com/gitlab/acme/-/merge_requests/1'],
    ['https://gitlab.example.com/elsewhere/x', `${BASE_URL}/gitlab`, 'https://gitlab.example.com/elsewhere/x'],
    ['relative/page', `${BASE_URL}/gitlab`, 'https://gitlab.example.com/gitlab/relative/page'],
    ['http://gitlab.example.com:8080/x', 'http://gitlab.example.com:8080', 'http://gitlab.example.com:8080/x'],
  ];
  for (const [raw, base, expected] of kept) assert.equal(accountHref(raw, base), expected, `${JSON.stringify(raw)} on ${base}`);

  const refused: Array<[string, string]> = [
    // another host, another port, another scheme: not the origin the token is bound to
    ['https://evil.example/x', BASE_URL],
    ['http://evil.example/x', BASE_URL],
    ['https://gitlab.example.com.evil.example/x', BASE_URL],
    ['https://gitlab.example.com@evil.example/x', BASE_URL],
    ['https://other.gitlab.example.com/x', BASE_URL],
    ['https://example.com/x', BASE_URL],
    ['https://gitlab.example.com:8443/x', BASE_URL],
    ['http://gitlab.example.com/x', BASE_URL], // an https account gets no http link
    ['https://gitlab.example.com/x', 'http://gitlab.example.com'], // §7.5: an http:// account gets no links to https:// pages
    ['https://gitlab.example.com:8080/x', 'http://gitlab.example.com:8080'],
    // off the instance without a scheme
    ['//evil.example/x', BASE_URL],
    ['/\\evil.example/x', BASE_URL],
    ['\\\\evil.example\\x', BASE_URL],
    // not a web link at all
    ['javascript:alert(1)', BASE_URL],
    ['vscode://danglebz.gitlab-pipelines-multi-instance/mr?url=x', BASE_URL],
    ['command:workbench.action.reloadWindow', BASE_URL],
    ['data:text/html,x', BASE_URL],
    ['file:///etc/passwd', BASE_URL],
    ['mailto:jane@gitlab.example.com', BASE_URL],
    ['#note_1', BASE_URL],
    ['', BASE_URL],
    ['   ', BASE_URL],
  ];
  for (const [raw, base] of refused) assert.equal(accountHref(raw, base), undefined, `${JSON.stringify(raw)} on ${base}`);
  for (const notAString of [undefined, null, 7, {}, []]) assert.equal(accountHref(notAString as unknown as string, BASE_URL), undefined, `${JSON.stringify(notAString)}`);
});

/** The page's data with every URL GitLab supplied on `origin`: merge request, pipeline, commits (one without its own URL) and milestone. */
function detailOn(origin: string, over: { mrOrigin?: string } = {}): MergeRequestDetail {
  const pipeline: GlPipelineDetail = { ...PIPELINE, web_url: `${origin}/acme/sub/api-fork/-/pipelines/5001` };
  const mrOrigin = over.mrOrigin ?? origin;
  return detail(
    {
      pipeline,
      moreCommits: true,
      commits: [{ ...COMMIT_A, web_url: `${origin}/acme/sub/api/-/commit/${COMMIT_A.id}` }, COMMIT_B, COMMIT_C],
    },
    {
      web_url: `${mrOrigin}/${PROJECT_PATH}/-/merge_requests/510`,
      head_pipeline: pipeline,
      milestone: { id: 5, title: 'v1.4', web_url: `${origin}/acme/sub/api/-/milestones/5` },
      description_html: '<p>x</p>'.repeat(40_000), // over 256 KB: the page shows the plain text and a "too long" link to the merge request (RF-5)
    },
  );
}

/** Every link on the page when GitLab's URL is usable, by accessible name: the visible text, or the aria-label of the header's Open in GitLab icon (§9.3). */
const DATA_LINK_TEXTS = [
  'Open in GitLab',
  'Pipeline #1234',
  'Fix retry state',
  'Add regression test',
  'Rename helper',
  'Showing the 20 most recent commits — see all in GitLab',
  'Description too long — see it in GitLab',
  'View comments in GitLab',
  'v1.4',
];

const linkOn = (s: Sections, name: string): Control | undefined => controlsOf(allHtml(s)).find((c) => nameOf(c) === name);

test('AC-8: on the account\'s own origin every link built from GitLab data has its href: Open in GitLab, the pipeline, each commit, "see all", "too long", the comments and the milestone (F29)', async () => {
  const s = await render({ detail: detailOn(BASE_URL) });
  const expected: Record<string, string> = {
    'Open in GitLab': MR_WEB_URL,
    'Pipeline #1234': `${BASE_URL}/acme/sub/api-fork/-/pipelines/5001`,
    'Fix retry state': `${BASE_URL}/acme/sub/api/-/commit/${COMMIT_A.id}`,
    'Add regression test': `${BASE_URL}/acme/sub/api/-/commit/${COMMIT_B.id}`,
    'Rename helper': `${BASE_URL}/acme/sub/api/-/commit/${COMMIT_C.id}`,
    'Showing the 20 most recent commits — see all in GitLab': `${MR_WEB_URL}/commits`,
    'Description too long — see it in GitLab': MR_WEB_URL,
    'View comments in GitLab': `${MR_WEB_URL}#notes`,
    'v1.4': `${BASE_URL}/acme/sub/api/-/milestones/5`,
  };
  assert.deepEqual(Object.keys(expected), DATA_LINK_TEXTS, 'the table covers every link');
  for (const text of DATA_LINK_TEXTS) assert.equal(linkOn(s, text)?.attrs.href, expected[text], text);
  assert.deepEqual([...hrefsOf(allHtml(s))].sort(), Object.values(expected).sort(), 'and the page has no other link');
});

test('AC-8: when GitLab\'s URLs are on another origin (host, port or scheme) the page shows the same texts with no href at all (F29)', async () => {
  for (const origin of ['https://evil.example', 'http://gitlab.example.com', 'https://gitlab.example.com:8443', 'https://gitlab.example.com.evil.example', 'https://other.gitlab.example.com']) {
    const s = await render({ detail: detailOn(origin) });
    const html = allHtml(s);
    assert.deepEqual(hrefsOf(html), [], `${origin}: no href anywhere on the page`);
    assertInertHtml(html, origin, ['script', 'iframe', 'form', 'img']);
    const text = textOf(html);
    for (const label of DATA_LINK_TEXTS.filter((t) => t !== 'Open in GitLab')) assert.ok(text.includes(label), `${origin}: "${label}" is still on the page, as text`);
    assert.equal(linkOn(s, 'Open in GitLab')?.attrs.href, undefined, `${origin}: Open in GitLab has no href`);
  }
});

test('AC-8: each link is judged on its own: a pipeline, commit and milestone on another origin lose their href while the merge request\'s own links and the commit fallback stay (F29)', async () => {
  const s = await render({ detail: detailOn('https://evil.example', { mrOrigin: BASE_URL }) });
  const hrefOf = (text: string): string | undefined => linkOn(s, text)?.attrs.href;
  assert.equal(hrefOf('Pipeline #1234'), undefined);
  // A commit whose own URL is on another origin is judged like one with none: no link, or the project's /-/commit/<id> on the account's origin. Never the other origin.
  const commitHref = hrefOf('Fix retry state');
  assert.ok(commitHref === undefined || new URL(commitHref).origin === BASE_URL, `a commit URL on another origin: ${commitHref}`);
  assert.equal(hrefOf('v1.4'), undefined);
  assert.equal(hrefOf('Open in GitLab'), MR_WEB_URL);
  assert.equal(hrefOf('View comments in GitLab'), `${MR_WEB_URL}#notes`);
  assert.equal(hrefOf('Showing the 20 most recent commits — see all in GitLab'), `${MR_WEB_URL}/commits`);
  assert.equal(hrefOf('Description too long — see it in GitLab'), MR_WEB_URL);
  assert.equal(hrefOf('Add regression test'), `${BASE_URL}/acme/sub/api/-/commit/${COMMIT_B.id}`, 'a commit with no URL of its own links to the project on the merge request\'s origin');
  assert.equal(hrefOf('Rename helper'), `${BASE_URL}/acme/sub/api/-/commit/${COMMIT_C.id}`);
  assert.ok(!hrefsOf(allHtml(s)).some((h) => h.includes('evil.example')), 'nothing points at the other origin');
});

test('AC-8: the error panel\'s Open in GitLab links to the merge request on the account\'s origin and to nothing else (F29)', async () => {
  const panel = (webUrl: string): Promise<Sections> => render({ detail: undefined, lastUpdated: undefined, webUrl, error: { kind: 'notJson', message: 'Expected JSON but got text/html' } });
  assert.equal(linkOn(await panel(MR_WEB_URL), 'Open in GitLab')?.attrs.href, MR_WEB_URL);
  for (const webUrl of ['https://evil.example/acme/sub/api/-/merge_requests/510', 'http://gitlab.example.com/acme/sub/api/-/merge_requests/510', 'https://gitlab.example.com:8443/acme/sub/api/-/merge_requests/510']) {
    assert.deepEqual(hrefsOf(allHtml(await panel(webUrl))), [], webUrl);
  }
});

test('AC-8: a link inside the description keeps safeHref: it may point to any http(s) origin, while the page\'s own links to that origin are dropped (F29)', async () => {
  const { sanitizeDescription } = await loadMrPage();
  const html = '<p><a href="https://external.example/docs?a=1">docs</a> <a href="http://other.example:8080/x">other</a> <a href="/acme/sub/api/-/issues/3">issue</a></p>';
  const external = ['https://external.example/docs?a=1', 'http://other.example:8080/x', `${BASE_URL}/acme/sub/api/-/issues/3`];
  const out = sanitizeDescription(html, BASE_URL);
  assertSanitized(out, 'description links');
  assert.deepEqual(linkTexts(out).map((l) => l.href), external, 'the sanitizer keeps links to other origins');

  const base = detailOn('https://evil.example');
  const page = await render({ detail: { ...base, mr: { ...base.mr, description_html: html } } });
  assert.deepEqual(hrefsOf(sectionOf(page.main, 'Description')), external, 'the description keeps its links on the page');
  assert.deepEqual(hrefsOf(allHtml(page)), external, 'and they are the only links on a page whose GitLab URLs are all elsewhere');
});

/** Spec §8.2 allowlists. */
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

/** The sanitizer's output must only use allowed tags and attributes, and safe hrefs. */
function assertSanitized(out: string, label: string): void {
  assertWellFormed(out, label);
  for (const tag of tagsOf(out)) {
    assert.ok(ALLOWED_TAGS.has(tag.name), `${label}: <${tag.name}> is not allowed`);
    for (const attr of tag.attrs) assert.ok((ALLOWED_ATTRS[tag.name] ?? []).includes(attr.name), `${label}: ${attr.name} is not allowed on <${tag.name}>`);
  }
  for (const href of hrefsOf(out)) assert.match(href, ALLOWED_HREF, `${label}: href ${href}`);
  for (const tag of tagsOf(out).filter((t) => t.name === 'a')) assert.equal(attrValue(tag, 'rel'), 'noopener noreferrer', `${label}: every link gets rel`);
}

const linkTexts = (out: string): Array<{ href: string | undefined; text: string }> => controlsOf(out).filter((c) => c.tag === 'a').map((c) => ({ href: c.attrs.href, text: c.text }));

test('AC-8: sanitizeDescription keeps the allowed tags and attributes and drops every other attribute', async () => {
  const { sanitizeDescription } = await loadMrPage();
  const input =
    '<h2>t</h2><p>a<br>b <strong>s</strong> <em>e</em> <del>d</del> <sub>1</sub><sup>2</sup> <kbd>k</kbd> <span>sp</span></p><hr>' +
    '<table><thead><tr><th align="left" colspan="2">h</th></tr></thead><tbody><tr><td rowspan="2" align="right">c</td></tr></tbody></table>' +
    '<details open><summary>s</summary>x</details><ol start="3"><li>i</li></ol><pre lang="js"><code lang="js">x</code></pre><blockquote>q</blockquote><dl><dt>t</dt><dd>d</dd></dl>';
  const out = sanitizeDescription(input, BASE_URL);
  assertSanitized(out, 'allowed markup');
  const tags = tagsOf(out);
  const names = new Set(tags.map((t) => t.name));
  for (const name of ['h2', 'p', 'br', 'strong', 'em', 'del', 'sub', 'sup', 'kbd', 'span', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'details', 'summary', 'ol', 'li', 'pre', 'code', 'blockquote', 'dl', 'dt', 'dd']) {
    assert.ok(names.has(name), `<${name}> survives`);
  }
  const first = (name: string): Tag => tags.find((t) => t.name === name) as Tag;
  assert.equal(attrValue(first('th'), 'colspan'), '2');
  assert.equal(attrValue(first('th'), 'align'), 'left');
  assert.equal(attrValue(first('td'), 'rowspan'), '2');
  assert.equal(attrValue(first('td'), 'align'), 'right');
  assert.equal(attrValue(first('ol'), 'start'), '3');
  assert.equal(attrValue(first('pre'), 'lang'), 'js');
  assert.equal(attrValue(first('code'), 'lang'), 'js');
  assert.ok(hasAttr(first('details'), 'open'));
  assert.ok(textOf(out).includes('sp'), 'the text content is kept');
  assert.equal(
    sanitizeDescription('<p class="x" style="color:red" id="y" data-z="1" onclick="alert(1)">t</p><span class="a" style="b">s</span>', BASE_URL),
    '<p>t</p><span>s</span>',
  );
  // Only the attributes of §8.2 on each tag: every other one is dropped, whichever tag it sits on (assertSanitized checks each).
  const crowded = sanitizeDescription(
    '<table style="x" class="t"><tr><td style="color:red" class="c" width="5" onclick="alert(1)" align="left">c</td><th scope="col" style="y" colspan="2">h</th></tr></table>' +
      '<ol type="a" class="o" start="2"><li class="l" value="9">i</li></ol><code class="language-js" id="c" lang="js">x</code><pre class="p" style="z" lang="js">y</pre>' +
      '<details class="d" open style="w"><summary class="s">s</summary>x</details><blockquote cite="https://evil.example" class="q">q</blockquote><h2 id="h" class="x">h</h2><hr class="r">',
    BASE_URL,
  );
  assertSanitized(crowded, 'attributes on allowed tags');
  const kept = tagsOf(crowded).flatMap((t) => t.attrs.map((a) => `${t.name}[${a.name}]`));
  assert.deepEqual(kept.sort(), ['code[lang]', 'details[open]', 'ol[start]', 'pre[lang]', 'td[align]', 'th[colspan]']);
});

test('AC-8: sanitizeDescription makes every link absolute, keeps only href and title, and adds rel="noopener noreferrer"', async () => {
  const { sanitizeDescription } = await loadMrPage();
  const out = sanitizeDescription(
    '<a href="https://example.org/a" title="T" target="_blank" onclick="alert(1)" class="c">ext</a> <a href="/acme/api/-/issues/1">rel</a> <a href="#note_1">frag</a>',
    BASE_URL,
  );
  assertSanitized(out, 'links');
  assert.deepEqual(linkTexts(out), [
    { href: 'https://example.org/a', text: 'ext' },
    { href: `${BASE_URL}/acme/api/-/issues/1`, text: 'rel' },
    { href: '#note_1', text: 'frag' },
  ]);
  assert.equal(attrValue(tagsOf(out)[0], 'title'), 'T');
});

test('AC-8: sanitizeDescription turns an image into a link "Image: <alt or file name>", or plain text when the URL is rejected', async () => {
  const { sanitizeDescription } = await loadMrPage();
  const shot = sanitizeDescription('<img src="/uploads/aa/shot.png" alt="Screenshot">', BASE_URL);
  assertSanitized(shot, 'image with alt');
  assert.deepEqual(linkTexts(shot), [{ href: `${BASE_URL}/uploads/aa/shot.png`, text: 'Image: Screenshot' }]);

  const named = sanitizeDescription('<img src="/uploads/aa/shot.png">', BASE_URL);
  assert.deepEqual(linkTexts(named), [{ href: `${BASE_URL}/uploads/aa/shot.png`, text: 'Image: shot.png' }]);

  const rejected = sanitizeDescription('<img src="javascript:alert(1)" alt="x">', BASE_URL);
  assertSanitized(rejected, 'rejected image URL');
  assert.deepEqual(linkTexts(rejected), [], 'safeHref rejected the URL, so there is no link');
  assert.equal(textOf(rejected), 'Image: x');
  assert.ok(!rejected.includes('javascript') && !rejected.includes('<img'));

  // The spec does not say what a data: image without data-src becomes; whatever it is, nothing of it may load or run.
  const inline = sanitizeDescription('<img src="data:image/png;base64,AAAA" alt="pixel">', BASE_URL);
  assertSanitized(inline, 'data: image');
  assert.ok(textOf(inline).includes('Image: pixel'), textOf(inline));
  assert.ok(!inline.includes('data:') && !inline.includes('<img'), inline);
});

test('AC-8: every href on the rendered page is absolute http(s), a query-less mailto or a #fragment, and every attribute value is double-quoted', async () => {
  const evil = [
    '<a href="javascript:alert(1)">j</a>',
    '<a href="//evil.example/x">p</a>',
    '<a href="/\\evil.example">b</a>',
    '<a href="\\\\evil.example">u</a>',
    '<a href="mailto:x@y.example?attach=/etc/passwd">m</a>',
    '<a href="/acme/api/-/issues/1">ok</a>',
    '<a href="#note_1">frag</a>',
    // §8.2 drops svg and math with their content; on the page the description must not add an svg to the toolbar's two.
    '<svg onload="alert(1)"><a href="javascript:alert(2)"><text>svg link</text></a></svg>',
    '<math><mi xlink:href="javascript:alert(3)">m</mi></math>',
  ].join(' ');
  const s = await render({
    detail: detail(
      { commits: [{ ...COMMIT_A, web_url: 'javascript:alert(1)' }, COMMIT_B] },
      { description_html: evil, milestone: { id: 5, title: 'v1.4', web_url: 'javascript:alert(1)' } },
    ),
  });
  const html = allHtml(s);
  // §9.3: the toolbar's two icons are the only svg on the page; with them cut out, svg stays forbidden everywhere, the description included.
  const { rest, icons } = await cutToolbarIcons(s, 'rendered page');
  assert.equal(icons, 2, 'the header has the Refresh and Open in GitLab icons');
  assert.equal(countOf(sectionOf(s.main, 'Description').toLowerCase(), '<svg'), 0, 'the description brings no svg');
  assertInertHtml(rest, 'rendered page', ['script', 'img', 'iframe', 'form', 'input', 'svg', 'math', 'object', 'embed', 'style', 'base', 'meta', 'link']);
  assert.ok(hrefsOf(html).length > 5, 'the page has links to check');
  assert.ok(hrefsOf(html).includes(`${BASE_URL}/acme/api/-/issues/1`));
  assert.ok(!html.includes('javascript:'));
});

// ---------------------------------------------------------------------------------------------
// AC-9, RF-4: one tab per merge request (S1)
// ---------------------------------------------------------------------------------------------

test('AC-9: overviewKey is accountId:projectId:iid, so one merge request has one key and another has another', async () => {
  const { overviewKey } = await loadMergeRequest();
  assert.equal(overviewKey('acc-1', 42, 510), 'acc-1:42:510');
  assert.equal(overviewKey('acc-1', 42, 510), overviewKey('acc-1', 42, 510));
  assert.notEqual(overviewKey('acc-2', 42, 510), overviewKey('acc-1', 42, 510));
  assert.notEqual(overviewKey('acc-1', 43, 510), overviewKey('acc-1', 42, 510));
  assert.notEqual(overviewKey('acc-1', 42, 511), overviewKey('acc-1', 42, 510));
});

// ---------------------------------------------------------------------------------------------
// AC-11: error kinds and rendering (S2 -> S3)
// ---------------------------------------------------------------------------------------------

/** What a GitLab, or a proxy in front of it, can answer a read: what the client reports (spec §7.3) and the page kind (spec §7.5). */
const FAILURE_CASES: Array<{ name: string; reply: FakeReply; clientKind: string; status: number | undefined; page: LoadErrorKind }> = [
  { name: '401', reply: { status: 401, json: { message: '401 Unauthorized' } }, clientKind: 'http', status: 401, page: 'auth' },
  { name: '403', reply: { status: 403, json: { message: '403 Forbidden' } }, clientKind: 'http', status: 403, page: 'notFound' },
  { name: '404', reply: { status: 404, json: { message: '404 Not found' } }, clientKind: 'http', status: 404, page: 'notFound' },
  { name: '429', reply: { status: 429, json: { message: 'Retry later' } }, clientKind: 'http', status: 429, page: 'other' },
  { name: '500', reply: { status: 500, json: { message: 'boom' } }, clientKind: 'http', status: 500, page: 'other' },
  { name: 'html instead of json', reply: { body: '<html>sign in</html>', headers: { 'content-type': 'text/html' } }, clientKind: 'notJson', status: 200, page: 'notJson' },
  { name: 'unreadable json', reply: { body: '{not json', headers: { 'content-type': 'application/json' } }, clientKind: 'unreadable', status: 200, page: 'notJson' },
  { name: 'redirect to another origin (a login gateway)', reply: { status: 302, headers: { location: 'https://sso.example.org/login' } }, clientKind: 'redirect', status: 302, page: 'notJson' },
];

/** The rejection of `getMergeRequest(42, 510)` against a fake GitLab that answers `reply`. */
const failureOf = (reply: FakeReply): Promise<unknown> =>
  withFake(async (fake) => {
    fake.route('GET', mrApiPath(fake, '42'), reply);
    return clientFor(fake).getMergeRequest(42, 510).then(
      () => assert.fail('expected a rejection'),
      (e: unknown) => e,
    );
  });

test('AC-11: the real client reports an error status as kind http with that status, a 2xx that is not JSON as notJson, unparseable JSON as unreadable, and a refused redirect as redirect', async () => {
  for (const c of FAILURE_CASES) {
    const error = await failureOf(c.reply);
    assert.ok(asGitLabError(error), `${c.name}: a GitLabError`);
    assert.equal(kindOf(error), c.clientKind, `${c.name}: kind`);
    assert.equal(statusOf(error), c.status, `${c.name}: status`);
  }
});

test('AC-11: the page classifies those failures: 401 auth, 403 and 404 notFound, html, unreadable and redirect notJson, the rest other', async () => {
  const { loadErrorFrom } = await loadMrPage();
  for (const c of FAILURE_CASES) {
    const error = await failureOf(c.reply);
    const shown = loadErrorFrom(error);
    assert.equal(shown.kind, c.page, `${c.name}: page kind`);
    assert.equal(shown.message, (error as Error).message, `${c.name}: the message is the error's message`);
  }
  assert.equal(loadErrorFrom(new Error('something else')).kind, 'other');
});

test('AC-11: an unreadable JSON body says "GitLab sent a response that could not be read"', async () => {
  await withFake(async (fake) => {
    fake.route('GET', mrApiPath(fake, '42'), { body: '{not json', headers: { 'content-type': 'application/json' } });
    await assert.rejects(clientFor(fake).getMergeRequest(42, 510), (e: unknown) => {
      assert.equal((e as Error).message, 'GitLab sent a response that could not be read');
      assert.equal(kindOf(e), 'unreadable');
      return true;
    });
  });
});

test('AC-11: a refused connection and a hung instance both fail with kind network and no status', async () => {
  const refusedUrl = await withFake(async (fake) => fake.baseUrl); // the server is closed again when this returns
  const refused = await new GitLabClient(refusedUrl, SENTINEL_TOKEN).getMergeRequest(42, 510).then(
    () => assert.fail('expected a rejection'),
    (e: unknown) => e,
  );
  assert.ok(asGitLabError(refused));
  assert.equal(kindOf(refused), 'network');
  assert.equal(statusOf(refused), undefined);
  assert.equal((await loadMrPage()).loadErrorFrom(refused).kind, 'network', 'the page calls it network (§7.5)');

  // A server that accepts the connection and never answers: the client's own timeout ends the request.
  const sockets = new Set<Socket>();
  const hung = createTcpServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined); // the client aborting resets the socket; that is expected
  });
  await new Promise<void>((done) => hung.listen(0, '127.0.0.1', done));
  try {
    const { port } = hung.address() as { port: number };
    const timedOut = await new GitLabClient(`http://127.0.0.1:${port}`, SENTINEL_TOKEN, 200).getMergeRequest(42, 510).then(
      () => assert.fail('expected a timeout'),
      (e: unknown) => e,
    );
    assert.ok(asGitLabError(timedOut));
    assert.equal(kindOf(timedOut), 'network');
    assert.equal(statusOf(timedOut), undefined);
    assert.equal((await loadMrPage()).loadErrorFrom(timedOut).kind, 'network', 'the page calls a timeout network too');
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((done) => hung.close(() => done()));
  }
});

test('AC-11: a first load that fails shows the error panel for its cause: heading, [account] message, hint, buttons', async () => {
  const table: Array<{ kind: LoadErrorKind; message: string; hint: string | undefined; buttons: string[] }> = [
    { kind: 'auth', message: 'Token is invalid or expired (HTTP 401)', hint: 'Update the token, then refresh', buttons: ['Update Token', 'Refresh'] },
    { kind: 'notFound', message: 'Not found (HTTP 404)', hint: "The merge request may have been deleted, or this account can't see it", buttons: ['Refresh', 'Open in GitLab'] },
    { kind: 'network', message: 'gitlab.example.com did not respond (timeout)', hint: 'Check your connection, then refresh', buttons: ['Refresh'] },
    { kind: 'notJson', message: 'Expected JSON but got text/html', hint: 'Open GitLab in your browser to check, then refresh', buttons: ['Refresh', 'Open in GitLab'] },
    { kind: 'other', message: 'GitLab server error (HTTP 500)', hint: undefined, buttons: ['Refresh'] },
  ];
  const hints = table.map((t) => t.hint).filter((h): h is string => h !== undefined);
  for (const row of table) {
    // `webUrl` is what the wiring knows before the first load (OverviewState, spec §7.5): the link behind "Open in GitLab".
    const s = await render({ detail: undefined, lastUpdated: undefined, webUrl: MR_WEB_URL, error: { kind: row.kind, message: row.message } });
    const panel = s.main + s.banner;
    const text = textOf(panel);
    assert.match(panel, /role="alert"/, row.kind);
    assert.ok(text.includes('Could not load !510'), `${row.kind}: ${text}`);
    assert.ok(text.includes(`[Acme GitLab] ${row.message}`), `${row.kind}: ${text}`);
    assert.deepEqual(controlsOf(panel).map((c) => c.text), row.buttons, `${row.kind}: buttons`);
    if (row.buttons.includes('Open in GitLab')) assert.equal(controlWithText(panel, 'Open in GitLab').attrs.href, MR_WEB_URL, `${row.kind}: Open in GitLab`);
    for (const hint of hints) assert.equal(text.includes(hint), hint === row.hint, `${row.kind}: hint "${hint}"`);
    // §9.4: the heading, the message, the hint (when the kind has one), the buttons: nothing else.
    const expected = ['⚠ Could not load !510', `[Acme GitLab] ${row.message}`, row.hint, ...row.buttons].filter((part) => part !== undefined).join(' ');
    assert.equal(text, expected, `${row.kind}: the whole panel`);
  }
});

test('AC-11: a refresh that fails keeps the data and shows the banner, with Update Token on a 401 only', async () => {
  const quiet = await render();
  assert.equal(textOf(quiet.banner), '', 'no banner without an error');

  const failed = await render({ error: { kind: 'other', message: 'GitLab server error (HTTP 503)' }, lastUpdated: NOW - 60_000 });
  assert.match(textOf(failed.banner), /Could not refresh: GitLab server error \(HTTP 503\) — showing data from \d{2}:\d{2}:\d{2}/);
  assert.match(failed.banner, /role="alert"/);
  assert.ok(controlsOf(failed.banner).some((c) => c.text === 'Refresh'));
  assert.ok(!controlsOf(failed.banner).some((c) => c.text === 'Update Token'));
  assert.ok(textOf(sectionOf(failed.main, 'Merge status')).includes('Pipeline is still running'), 'the data is kept');
  assert.ok(textOf(failed.header).includes('!510 Fix retry button state'), 'the header is kept');

  const expired = await render({ error: { kind: 'auth', message: 'Token is invalid or expired (HTTP 401)' } });
  const labels = controlsOf(expired.banner).map((c) => c.text);
  assert.ok(labels.includes('Refresh') && labels.includes('Update Token'), labels.join(','));
});

// ---------------------------------------------------------------------------------------------
// AC-12: GET only, token only to the matched instance, no cross-origin redirect (S2, S3)
// ---------------------------------------------------------------------------------------------

test('AC-12: every request of a load is a GET to the matched instance and carries the token', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  await withTwoFakes(async (instance, other) => {
    serveMergeRequest(instance);
    await loadMergeRequestDetail(clientFor(instance), { project: PROJECT_PATH, iid: 510 });
    assert.ok(instance.requests.length >= 4, 'the load made its requests');
    assert.ok(instance.requests.every((r) => r.method === 'GET'));
    assert.ok(instance.requests.every((r) => r.headers['private-token'] === SENTINEL_TOKEN));
    assert.ok(instance.requests.every((r) => r.headers.host === new URL(instance.baseUrl).host));
    assert.deepEqual(other.requests, [], 'the other instance heard nothing');
  });
});

test('AC-12: a 301, 302, 303, 307 or 308 to another origin fails with the redirect message, and the other host sees no token', async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    await withTwoFakes(async (instance, other) => {
      other.route('GET', /.*/, { json: { id: 1, username: 'jane' } });
      instance.route('GET', `${instance.apiPath}/user`, { status, headers: { location: `${other.baseUrl}/api/v4/user` } });
      const error = await clientFor(instance).getUser().then(
        () => assert.fail(`${status}: expected a rejection`),
        (e: unknown) => e,
      );
      assert.ok(asGitLabError(error), `${status}: a GitLabError`);
      assert.equal(kindOf(error), 'redirect', `${status}: kind`);
      assert.equal(statusOf(error), status, `${status}: status`);
      const message = (error as Error).message;
      assert.ok(message.startsWith('Redirected to '), message);
      assert.ok(message.includes('127.0.0.1'), `the message names the host: ${message}`);
      assert.ok(message.endsWith(' — the token is not sent there; SSO or Cloudflare Access may be in the way'), message);
      assert.ok(!other.requests.some((r) => 'private-token' in r.headers), `${status}: the other host received a token`);
    });
  }
});

test('AC-12: the redirect policy also covers the new merge request requests, which stay on the instance', async () => {
  await withTwoFakes(async (instance, other) => {
    other.route('GET', /.*/, { json: mr() });
    instance.route('GET', mrApiPath(instance, '42'), { status: 302, headers: { location: `${other.baseUrl}${mrApiPath(other, '42')}` } });
    await assert.rejects(clientFor(instance).getMergeRequest(42, 510), (e: unknown) => kindOf(e) === 'redirect');
    assert.ok(!other.requests.some((r) => 'private-token' in r.headers));
  });
});

test('AC-12: a redirect inside the same origin, absolute or relative, is followed with the token', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/user`, { status: 302, headers: { location: `${fake.baseUrl}/api/v4/user-moved` } });
    fake.route('GET', `${fake.apiPath}/user-moved`, { status: 301, headers: { location: '/api/v4/user-final' } });
    fake.route('GET', `${fake.apiPath}/user-final`, { json: { id: 11, username: 'jane', name: 'Jane Doe', web_url: `${BASE_URL}/jane` } });
    const me = await clientFor(fake).getUser();
    assert.equal(me.username, 'jane');
    assert.deepEqual(
      fake.requests.map((r) => `${r.method} ${r.path}`),
      ['GET /api/v4/user', 'GET /api/v4/user-moved', 'GET /api/v4/user-final'],
    );
    assert.ok(fake.requests.every((r) => r.headers['private-token'] === SENTINEL_TOKEN), 'the same-origin hops carry the token');
  });
});

test('AC-12: three redirect hops are followed, more than three fail with "Too many redirects"', async () => {
  const chain = (fake: FakeGitLab, hops: number): void => {
    for (let i = 0; i < hops; i++) fake.route('GET', `${fake.apiPath}/hop${i}`, { status: 302, headers: { location: `${fake.baseUrl}/api/v4/hop${i + 1}` } });
    fake.route('GET', `${fake.apiPath}/hop${hops}`, { json: { id: 1 } });
  };
  await withFake(async (fake) => {
    chain(fake, 3);
    fake.route('GET', `${fake.apiPath}/user`, { status: 302, headers: { location: `${fake.baseUrl}/api/v4/hop0` } });
    // user -> hop0 -> hop1 -> hop2 -> hop3 is four redirects: one too many.
    const error = await clientFor(fake).getUser().then(
      () => assert.fail('expected a rejection'),
      (e: unknown) => e,
    );
    assert.equal((error as Error).message, 'Too many redirects');
    assert.equal(kindOf(error), 'redirect');
  });
  await withFake(async (fake) => {
    chain(fake, 2);
    fake.route('GET', `${fake.apiPath}/user`, { status: 302, headers: { location: `${fake.baseUrl}/api/v4/hop0` } });
    // user -> hop0 -> hop1 -> hop2 is three redirects: allowed.
    assert.deepEqual(await clientFor(fake).getUser(), { id: 1 });
  });
});

test('AC-12: a GET follows a redirect inside the origin for 301, 302, 303, 307 and 308, keeping the method and the token', async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    await withFake(async (fake) => {
      fake.route('GET', `${fake.apiPath}/user`, { status, headers: { location: '/api/v4/user-moved' } });
      fake.route('GET', `${fake.apiPath}/user-moved`, { json: { id: 11, username: 'jane', name: 'Jane Doe', web_url: `${BASE_URL}/jane` } });
      assert.equal((await clientFor(fake).getUser()).username, 'jane', String(status));
      assert.deepEqual(
        fake.requests.map((r) => `${r.method} ${r.path}`),
        ['GET /api/v4/user', 'GET /api/v4/user-moved'],
        String(status),
      );
      assert.ok(fake.requests.every((r) => r.headers['private-token'] === SENTINEL_TOKEN), `${status}: the hop carries the token`);
    });
  }
});

const POST_NOT_SENT_AGAIN = 'GitLab answered with a redirect — the action was not sent again';
const GATEWAY_SUFFIX = ' — the token is not sent there; SSO or Cloudflare Access may be in the way';

/** Answers every write path with `status` and a `Location` to `<path>-moved` (a full URL or an absolute path), and answers that address with 200. */
const redirectingServer =
  (status: number, form: 'absolute' | 'relative') =>
  (hit: RawHit, baseUrl: string): RawAnswer =>
    hit.path.endsWith('-moved')
      ? { status: 200, json: { id: 9 } }
      : { status, headers: { location: form === 'absolute' ? `${baseUrl}${hit.path}-moved` : `${hit.path}-moved` } };

const rejectionOf = (promise: Promise<unknown>, label: string): Promise<unknown> =>
  promise.then(
    () => assert.fail(`${label}: expected a rejection`),
    (e: unknown) => e,
  );

test('AC-12: a POST (retry, cancel, play) answered with a redirect inside the origin by 301, 302 or 303 is not sent again: kind redirect, the action message, one POST', async () => {
  for (const status of [301, 302, 303]) {
    for (const form of ['absolute', 'relative'] as const) {
      await withRawServer(redirectingServer(status, form), async (server) => {
        for (const action of WRITE_ACTIONS) {
          const label = `${status} ${form} ${action.name}`;
          server.hits.length = 0;
          const error = await rejectionOf(action.call(new GitLabClient(server.baseUrl, SENTINEL_TOKEN)), label);
          assert.ok(asGitLabError(error), `${label}: a GitLabError`);
          assert.equal(kindOf(error), 'redirect', `${label}: kind`);
          assert.equal(statusOf(error), status, `${label}: status`);
          assert.equal((error as Error).message, POST_NOT_SENT_AGAIN, `${label}: message`);
          assert.deepEqual(
            server.hits.map((h) => `${h.method} ${h.path}`),
            [`POST ${action.path}`],
            `${label}: one POST, and nothing at the address it pointed to`,
          );
        }
      });
    }
  }
});

test('AC-12: a POST answered with 307 or 308 inside the origin is followed as a POST, with the token', async () => {
  for (const status of [307, 308]) {
    for (const form of ['absolute', 'relative'] as const) {
      await withRawServer(redirectingServer(status, form), async (server) => {
        for (const action of WRITE_ACTIONS) {
          const label = `${status} ${form} ${action.name}`;
          server.hits.length = 0;
          assert.deepEqual(await action.call(new GitLabClient(server.baseUrl, SENTINEL_TOKEN)), { id: 9 }, `${label}: the answer of the address it pointed to`);
          assert.deepEqual(
            server.hits.map((h) => `${h.method} ${h.path}`),
            [`POST ${action.path}`, `POST ${action.path}-moved`],
            label,
          );
          assert.ok(server.hits.every((h) => h.headers['private-token'] === SENTINEL_TOKEN), `${label}: both requests carry the token`);
        }
      });
    }
  }
});

test('AC-12: a POST follows at most three redirects (307 and 308): three work, a fourth fails with "Too many redirects" after four requests', async () => {
  /** The first request and `hopN` each answer 307 or 308 to `hop<N+1>`, until `hop<redirects>` answers 200. */
  const chain =
    (redirects: number) =>
    (hit: RawHit, baseUrl: string): RawAnswer => {
      const at = /\/hop(\d+)$/.exec(hit.path);
      const n = at ? Number(at[1]) : 0;
      return n >= redirects ? { status: 200, json: { id: 9 } } : { status: n % 2 === 0 ? 307 : 308, headers: { location: `${baseUrl}/api/v4/hop${n + 1}` } };
    };
  await withRawServer(chain(3), async (server) => {
    assert.deepEqual(await new GitLabClient(server.baseUrl, SENTINEL_TOKEN).retryJob(7, 9), { id: 9 });
    assert.deepEqual(server.hits.map((h) => h.method), ['POST', 'POST', 'POST', 'POST']);
  });
  await withRawServer(chain(4), async (server) => {
    const error = await rejectionOf(new GitLabClient(server.baseUrl, SENTINEL_TOKEN).retryJob(7, 9), 'four redirects');
    assert.equal((error as Error).message, 'Too many redirects');
    assert.equal(kindOf(error), 'redirect');
    assert.equal(server.hits.length, 4, 'the fourth redirect is not followed');
    assert.ok(server.hits.every((h) => h.method === 'POST'));
  });
});

test('AC-12: a POST answered with any redirect to another origin gets the gateway message, and the other server receives nothing', async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    await withRawServer(
      () => ({ status: 200, json: { id: 9 } }),
      (other) =>
        withRawServer(
          (hit) => ({ status, headers: { location: `${other.baseUrl}${hit.path}` } }),
          async (instance) => {
            for (const action of WRITE_ACTIONS) {
              const label = `${status} ${action.name}`;
              instance.hits.length = 0;
              const error = await rejectionOf(action.call(new GitLabClient(instance.baseUrl, SENTINEL_TOKEN)), label);
              assert.ok(asGitLabError(error), `${label}: a GitLabError`);
              assert.equal(kindOf(error), 'redirect', `${label}: kind`);
              assert.equal(statusOf(error), status, `${label}: status`);
              const message = (error as Error).message;
              assert.ok(message.startsWith('Redirected to '), `${label}: the origin check comes first, so this is the gateway message, not the action one: ${message}`);
              assert.ok(message.includes('127.0.0.1'), `${label}: names the host: ${message}`);
              assert.ok(message.endsWith(GATEWAY_SUFFIX), `${label}: ${message}`);
              assert.notEqual(message, POST_NOT_SENT_AGAIN, label);
              assert.equal(instance.hits.length, 1, `${label}: one POST at the instance`);
            }
            assert.deepEqual(other.hits, [], `${status}: nothing reached the other origin, so no token either`);
          },
        ),
    );
  }
});

// ---- Which 3xx statuses are followed at all (§7.2; findings F15 N1 and F25) ---------------------------------------------
// A POST follows only 307 and 308. A GET follows only 301, 302, 303, 307 and 308. Any other status in 300-399 is not a redirect
// the client acts on, however it is numbered and whatever its Location says.

const OTHER_3XX_FOR_POST = [300, 304, 305, 306, 399];
const POST_FOLLOWS = [307, 308];
const GET_FOLLOWS = [301, 302, 303, 307, 308];
const ALL_3XX = Array.from({ length: 100 }, (_, i) => 300 + i);

test('AC-12: a POST (retry, cancel, play) answered with 300, 304, 305, 306 or 399 and a Location inside the origin is not sent again: kind redirect, the action message, one POST (F15 N1)', async () => {
  for (const status of OTHER_3XX_FOR_POST) {
    for (const form of ['absolute', 'relative'] as const) {
      await withRawServer(redirectingServer(status, form), async (server) => {
        for (const action of WRITE_ACTIONS) {
          const label = `${status} ${form} ${action.name}`;
          server.hits.length = 0;
          const error = await rejectionOf(action.call(new GitLabClient(server.baseUrl, SENTINEL_TOKEN)), label);
          assert.ok(asGitLabError(error), `${label}: a GitLabError`);
          assert.equal(kindOf(error), 'redirect', `${label}: kind`);
          assert.equal(statusOf(error), status, `${label}: status`);
          assert.equal((error as Error).message, POST_NOT_SENT_AGAIN, `${label}: message`);
          assert.deepEqual(
            server.hits.map((h) => `${h.method} ${h.path}`),
            [`POST ${action.path}`],
            `${label}: one POST, and nothing at the address it pointed to`,
          );
        }
      });
    }
  }
});

test('AC-12: of every status from 300 to 399 that comes with a Location inside the origin, a POST follows exactly 307 and 308', async () => {
  let current = 300;
  const followed: number[] = [];
  await withRawServer(
    (hit, baseUrl) => redirectingServer(current, 'relative')(hit, baseUrl),
    async (server) => {
      for (current of ALL_3XX) {
        server.hits.length = 0;
        const outcome = await new GitLabClient(server.baseUrl, SENTINEL_TOKEN).retryJob(7, 9).then(
          () => 'followed' as const,
          (e: unknown) => e,
        );
        const hits = server.hits.map((h) => `${h.method} ${h.path}`);
        if (outcome === 'followed') {
          followed.push(current);
          assert.deepEqual(hits, ['POST /api/v4/projects/7/jobs/9/retry', 'POST /api/v4/projects/7/jobs/9/retry-moved'], String(current));
        } else {
          assert.equal(kindOf(outcome), 'redirect', `${current}: kind`);
          assert.equal((outcome as Error).message, POST_NOT_SENT_AGAIN, `${current}: message`);
          assert.deepEqual(hits, ['POST /api/v4/projects/7/jobs/9/retry'], `${current}: one POST`);
        }
      }
    },
  );
  assert.deepEqual(followed, POST_FOLLOWS);
});

test('AC-12: a POST answered with 300 or 304 and a Location on another origin gets the gateway message, not the action message, and the other server receives nothing', async () => {
  for (const status of [300, 304]) {
    await withRawServer(
      () => ({ status: 200, json: { id: 9 } }),
      (other) =>
        withRawServer(
          (hit) => ({ status, headers: { location: `${other.baseUrl}${hit.path}` } }),
          async (instance) => {
            for (const action of WRITE_ACTIONS) {
              const label = `${status} ${action.name}`;
              instance.hits.length = 0;
              const error = await rejectionOf(action.call(new GitLabClient(instance.baseUrl, SENTINEL_TOKEN)), label);
              assert.equal(kindOf(error), 'redirect', `${label}: kind`);
              const message = (error as Error).message;
              assert.ok(message.startsWith('Redirected to ') && message.includes('127.0.0.1') && message.endsWith(GATEWAY_SUFFIX), `${label}: ${message}`);
              assert.equal(instance.hits.length, 1, `${label}: one POST at the instance`);
            }
            assert.deepEqual(other.hits, [], `${status}: nothing reached the other origin`);
          },
        ),
    );
  }
});

test('AC-12: a 3xx with no Location is an HTTP error with that status for a GET and for a POST, whatever its number: there is nothing to follow', async () => {
  for (const status of [300, 301, 302, 303, 304, 307, 308]) {
    await withRawServer(
      () => ({ status }),
      async (server) => {
        const get = await rejectionOf(new GitLabClient(server.baseUrl, SENTINEL_TOKEN).getUser(), `GET ${status}`);
        assert.ok(asGitLabError(get), `GET ${status}: a GitLabError`);
        assert.equal(kindOf(get), 'http', `GET ${status}: kind`);
        assert.equal(statusOf(get), status, `GET ${status}: status`);
        const post = await rejectionOf(new GitLabClient(server.baseUrl, SENTINEL_TOKEN).retryJob(7, 9), `POST ${status}`);
        assert.equal(kindOf(post), 'http', `POST ${status}: kind`);
        assert.equal(statusOf(post), status, `POST ${status}: status`);
        assert.notEqual((post as Error).message, POST_NOT_SENT_AGAIN, `POST ${status}: no redirect happened, so the action message would be wrong`);
        assert.deepEqual(server.hits.map((h) => h.method), ['GET', 'POST'], `${status}: no second request`);
      },
    );
  }
});

test('AC-12: of every status from 300 to 399 that comes with a Location inside the origin, a GET follows exactly 301, 302, 303, 307 and 308; any other is an HTTP error and the Location is not requested (F25)', async () => {
  let current = 300;
  const followed: number[] = [];
  const me = { id: 11, username: 'jane', name: 'Jane Doe', web_url: `${BASE_URL}/jane` };
  await withRawServer(
    (hit) => (hit.path.endsWith('-moved') ? { status: 200, json: me } : { status: current, headers: { location: `${hit.path}-moved` } }),
    async (server) => {
      for (current of ALL_3XX) {
        server.hits.length = 0;
        const outcome = await new GitLabClient(server.baseUrl, SENTINEL_TOKEN).getUser().then(
          () => 'followed' as const,
          (e: unknown) => e,
        );
        const hits = server.hits.map((h) => `${h.method} ${h.path}`);
        if (outcome === 'followed') {
          followed.push(current);
          assert.deepEqual(hits, ['GET /api/v4/user', 'GET /api/v4/user-moved'], String(current));
        } else {
          assert.ok(asGitLabError(outcome), `${current}: a GitLabError`);
          assert.equal(kindOf(outcome), 'http', `${current}: an HTTP error, not a redirect`);
          assert.equal(statusOf(outcome), current, `${current}: status`);
          const message = (outcome as Error).message;
          assert.ok(!message.startsWith('Redirected to ') && message !== POST_NOT_SENT_AGAIN && message !== 'Too many redirects', `${current}: ${message}`);
          assert.deepEqual(hits, ['GET /api/v4/user'], `${current}: one request, and nothing at the Location`);
        }
      }
    },
  );
  assert.deepEqual(followed, GET_FOLLOWS);
});

test('AC-12: a GET answered with 300 and a Location on another origin does not follow it: the other server receives nothing, no token', async () => {
  for (const status of [300, 304]) {
    await withTwoFakes(async (instance, other) => {
      other.route('GET', /.*/, { json: { id: 1, username: 'jane' } });
      instance.route('GET', `${instance.apiPath}/user`, { status, headers: { location: `${other.baseUrl}/api/v4/user` } });
      const error = await rejectionOf(clientFor(instance).getUser(), String(status));
      assert.ok(asGitLabError(error), `${status}: a GitLabError`);
      assert.equal(statusOf(error), status, `${status}: status`);
      assert.deepEqual(other.requests, [], `${status}: the other host heard nothing`);
    });
  }
});

test('AC-12: a merge request load that gets 300 with a Location fails with an HTTP error, the page calls it "other", and no second request is made (F25)', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  const { loadErrorFrom } = await loadMrPage();
  await withFake(async (fake) => {
    fake.route('GET', mrApiPath(fake), { status: 300, headers: { location: `${fake.baseUrl}/api/v4/elsewhere` } });
    fake.route('GET', `${fake.apiPath}/elsewhere`, { json: mr() });
    const error = await rejectionOf(loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 }), 'load');
    assert.equal(kindOf(error), 'http');
    assert.equal(statusOf(error), 300);
    assert.equal(loadErrorFrom(error).kind, 'other', '§7.5: any other HTTP error is "other"');
    assert.equal(fake.requests.length, 1, 'one request: the merge request. Commits, approvals and jobs are not asked for, and neither is the Location');
  });
});

test('AC-12: the token appears nowhere in the loaded detail, in the part errors of a partly failed load, in a rejection or in the console', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  const console_ = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) => mock.method(console, name, () => undefined));
  try {
    const seen: string[] = [];
    await withFake(async (fake) => {
      serveMergeRequest(fake);
      seen.push(JSON.stringify(await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 })));
      assert.ok(fake.requests.every((r) => r.headers['private-token'] === SENTINEL_TOKEN), 'the sentinel really was the token on the wire');
    });
    await withFake(async (fake) => {
      // Every part fails, one of them with a body that would show up in the message.
      serveMergeRequest(fake, {
        commits: { status: 500, json: { message: 'boom' } },
        approvals: { status: 403, json: { message: '403 Forbidden' } },
        jobs: { status: 403, json: { message: '403 Forbidden' } },
      });
      const loaded = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
      assert.equal(typeof loaded.commitsError, 'string');
      assert.equal(typeof loaded.jobsError, 'string');
      seen.push(JSON.stringify(loaded), loaded.commitsError ?? '', loaded.jobsError ?? '');
    });
    for (const reply of [{ status: 401, json: { message: '401 Unauthorized' } }, { status: 302, headers: { location: 'https://elsewhere.example.org/x' } }] satisfies FakeReply[]) {
      await withFake(async (fake) => {
        fake.route('GET', mrApiPath(fake, '42'), reply);
        const error = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 }).then(
          () => assert.fail('expected a rejection'),
          (e: unknown) => e,
        );
        seen.push(String((error as Error).message), String((error as Error).stack ?? ''), JSON.stringify(error, Object.getOwnPropertyNames(error as object)));
      });
    }
    for (const text of seen) assert.ok(!text.includes(SENTINEL_TOKEN), `the token leaked into: ${text.slice(0, 200)}`);
    const logged = console_.flatMap((spy) => spy.mock.calls.map((call) => call.arguments.map(String).join(' '))).join('\n');
    assert.ok(!logged.includes(SENTINEL_TOKEN), 'console output');
  } finally {
    mock.restoreAll();
  }
});

test('AC-12: the token appears nowhere in the page, the posted sections, the loaded detail or the console', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  const { renderSections, renderShell, loadErrorFrom } = await loadMrPage();
  const console_ = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) => mock.method(console, name, () => undefined));
  try {
    await withFake(async (fake) => {
      serveMergeRequest(fake);
      const loaded = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
      assert.ok(fake.requests.every((r) => r.headers['private-token'] === SENTINEL_TOKEN), 'the sentinel really was the token on the wire');
      const base = { accountLabel: ACCOUNT_LABEL, baseUrl: fake.baseUrl, iid: 510, refreshing: false, now: NOW };
      const ok = renderSections({ ...base, detail: loaded, lastUpdated: NOW });
      assert.ok(!allHtml(ok).includes(SENTINEL_TOKEN), 'page html');
      assert.ok(!JSON.stringify(ok).includes(SENTINEL_TOKEN), 'the message posted to the webview');
      assert.ok(!JSON.stringify(loaded).includes(SENTINEL_TOKEN), 'the loaded detail');
      assert.ok(!renderShell('n0nce').includes(SENTINEL_TOKEN), 'the shell');
    });
    await withFake(async (fake) => {
      fake.route('GET', mrApiPath(fake, '42'), { status: 401, json: { message: '401 Unauthorized' } });
      const error = await clientFor(fake).getMergeRequest(42, 510).then(
        () => assert.fail('expected a rejection'),
        (e: unknown) => e,
      );
      const failed = renderSections({ accountLabel: ACCOUNT_LABEL, baseUrl: fake.baseUrl, iid: 510, refreshing: false, now: NOW, error: loadErrorFrom(error) });
      assert.ok(!allHtml(failed).includes(SENTINEL_TOKEN), 'error panel html');
      assert.ok(!(error as Error).message.includes(SENTINEL_TOKEN), 'the error message');
    });
    const logged = console_.flatMap((spy) => spy.mock.calls.map((call) => call.arguments.map(String).join(' '))).join('\n');
    assert.ok(!logged.includes(SENTINEL_TOKEN), 'console output');
  } finally {
    mock.restoreAll();
  }
});

// ---------------------------------------------------------------------------------------------
// AC-13: the manifest (S4)
// ---------------------------------------------------------------------------------------------

test('AC-13: the package description is the string of §9.6, with approve, merge (ADR 0015) and comments (ADR 0016)', () => {
  assert.equal(
    readManifest().description,
    'One dashboard for pipelines and jobs across several self-hosted GitLab accounts — job logs, retry / cancel / play, merge request overviews with approve, merge and comments, and failure notifications',
  );
});

test('AC-13: the Merge Requests view is declared after Pipelines in the same container, visible by default', () => {
  const views = readManifest().contributes?.views?.gitlabPipelines ?? [];
  const pipelines = views.findIndex((v) => v.id === PIPELINES_VIEW);
  const requests = views.findIndex((v) => v.id === MR_VIEW);
  assert.ok(pipelines >= 0, 'the Pipelines view is still there');
  assert.ok(requests > pipelines, 'Merge Requests is listed after Pipelines');
  assert.equal(views[requests].name, 'Merge Requests');
  assert.equal(views[requests].contextualTitle, 'GitLab Pipelines');
  assert.equal(views[requests].icon, 'media/pipeline.svg');
  assert.ok(!['collapsed', 'hidden'].includes(views[requests].visibility ?? ''), 'R5: visible by default, not collapsed');
});

test('AC-13: the two commands are declared with the titles of §9.6, in category GitLab Pipelines, and are shown in the palette', () => {
  const manifest = readManifest();
  const commands = manifest.contributes?.commands ?? [];
  const open = commands.find((c) => c.command === 'gitlabPipelines.openMergeRequest');
  const refresh = commands.find((c) => c.command === 'gitlabPipelines.mr.refresh');
  assert.deepEqual(open, { command: 'gitlabPipelines.openMergeRequest', title: 'Open Merge Request', category: 'GitLab Pipelines', icon: '$(git-pull-request)' });
  assert.deepEqual(refresh, { command: 'gitlabPipelines.mr.refresh', title: 'Refresh Merge Requests', category: 'GitLab Pipelines', icon: '$(refresh)' });
  for (const command of ['gitlabPipelines.openMergeRequest', 'gitlabPipelines.mr.refresh']) {
    const hidden = menuItems('commandPalette').filter((i) => i.command === command && i.when === 'false');
    assert.deepEqual(hidden, [], `${command} is not hidden from the palette`);
  }
});

test('AC-13: the Merge Requests view menus use the groups of §9.1', () => {
  const mrNode = { view: MR_VIEW, viewItem: 'mr;' };
  const groupNode = { view: MR_VIEW, viewItem: 'mrgroup;' };
  const ctx = 'view/item/context';

  assert.ok(entriesFor(ctx, 'gitlabPipelines.openInBrowser', 'inline@9', mrNode).length >= 1, 'merge request: Open in GitLab inline@9');
  assert.equal(entriesFor(ctx, 'gitlabPipelines.openInBrowser', 'inline@9', groupNode).length, 0, 'a group has no inline button');
  assert.ok(entriesFor(ctx, 'gitlabPipelines.openMergeRequest', '1_open@1', mrNode).length >= 1, 'merge request: Open Merge Request 1_open@1');
  assert.ok(entriesFor(ctx, 'gitlabPipelines.openInBrowser', '1_open@2', mrNode).length >= 1, 'merge request: Open in GitLab 1_open@2');
  assert.ok(entriesFor(ctx, 'gitlabPipelines.openInBrowser', '1_open@2', groupNode).length >= 1, 'group: Open in GitLab 1_open@2');
  assert.equal(entriesFor(ctx, 'gitlabPipelines.openMergeRequest', '1_open@1', groupNode).length, 0, 'a group cannot open a merge request');

  const title = 'view/title';
  const onView = { view: MR_VIEW };
  assert.ok(entriesFor(title, 'gitlabPipelines.openMergeRequest', 'navigation@1', onView).length >= 1, 'title bar: Open Merge Request navigation@1');
  assert.ok(entriesFor(title, 'gitlabPipelines.mr.refresh', 'navigation@2', onView).length >= 1, 'title bar: Refresh Merge Requests navigation@2');
  assert.ok(entriesFor(title, 'gitlabPipelines.addAccount', '1_accounts@1', onView).length >= 1, 'overflow: Add Account 1_accounts@1');
  assert.ok(entriesFor(title, 'gitlabPipelines.openSettings', '2_settings@1', onView).length >= 1, 'overflow: Settings 2_settings@1');
  assert.equal(entriesFor(title, 'gitlabPipelines.mr.refresh', 'navigation@2', { view: PIPELINES_VIEW }).length, 0, 'the refresh button stays off the Pipelines view');
});

test('AC-13: the Merge Requests view shows no menu entry beyond §9.1: nothing leaks in from the Pipelines view, and account and info nodes have none', () => {
  const onView = (menu: string, ctx: { view: string; viewItem?: string }): string[] =>
    menuItems(menu)
      .filter((i) => whenAccepts(i.when, ctx))
      .map((i) => `${i.command} ${i.group}`)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(onView('view/title', { view: MR_VIEW }), [
    'gitlabPipelines.addAccount 1_accounts@1',
    'gitlabPipelines.mr.refresh navigation@2',
    'gitlabPipelines.openMergeRequest navigation@1',
    'gitlabPipelines.openSettings 2_settings@1',
  ]);
  assert.deepEqual(onView('view/item/context', { view: MR_VIEW, viewItem: 'mr;' }), [
    'gitlabPipelines.openInBrowser 1_open@2',
    'gitlabPipelines.openInBrowser inline@9',
    'gitlabPipelines.openMergeRequest 1_open@1',
  ]);
  assert.deepEqual(onView('view/item/context', { view: MR_VIEW, viewItem: 'mrgroup;' }), ['gitlabPipelines.openInBrowser 1_open@2']);
  for (const viewItem of ['mraccount;', 'info;']) assert.deepEqual(onView('view/item/context', { view: MR_VIEW, viewItem }), [], viewItem);
});

test('AC-13: the Merge Requests view has the welcome text of §9.1, shown when there are no accounts', () => {
  const welcome = (readManifest().contributes?.viewsWelcome ?? []).filter((w) => w.view === MR_VIEW);
  assert.equal(welcome.length, 1);
  assert.equal(welcome[0].when, '!gitlabPipelines.hasAccounts');
  assert.equal(
    welcome[0].contents,
    'No GitLab accounts yet.\n[Add Account](command:gitlabPipelines.addAccount)\nA token with `read_api` is enough to view merge requests.',
  );
});

// ADR 0008 (2026-12-02) added LICENSE.md to the allowlist, so the licence text travels with the .vsix: the six files of before plus that one.
test('AC-13: the shipped file list is the six files of before plus LICENSE.md, and nothing else (ADR 0008)', () => {
  if (!existsSync(join(ROOT, 'dist/extension.js'))) {
    const build = spawnSync(process.execPath, ['esbuild.mjs'], { cwd: ROOT, encoding: 'utf8', timeout: 120_000 });
    assert.equal(build.status, 0, `node esbuild.mjs failed (status ${build.status}): ${build.stdout}${build.stderr}`);
  }
  const ls = spawnSync(join(ROOT, 'node_modules/.bin/vsce'), ['ls', '--no-dependencies'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
  assert.equal(ls.status, 0, `vsce ls failed (status ${ls.status}): ${ls.stdout}${ls.stderr}`);
  const files = ls.stdout.split('\n').map((l) => l.trim().replaceAll('\\', '/')).filter(Boolean);
  assert.deepEqual([...files].sort(), ['CHANGELOG.md', 'LICENSE.md', 'README.md', 'dist/extension.js', 'media/icon.png', 'media/pipeline.svg', 'package.json']);
});

// ---------------------------------------------------------------------------------------------
// AC-14: README (S4)
// ---------------------------------------------------------------------------------------------

test('AC-14: the README documents the view, the overview, Open Merge Request, the vscode link format and that read_api is enough', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  assert.ok(/Merge Requests/.test(readme), 'the Merge Requests view');
  assert.ok(/merge request overview/i.test(readme), 'the merge request overview');
  assert.ok(readme.includes('Open Merge Request'), 'the Open Merge Request command');
  assert.ok(readme.includes('vscode://danglebz.gitlab-pipelines-multi-instance/mr?url='), 'the link format');
  assert.match(readme, /read_api[\s\S]{0,120}?\benough\b[\s\S]{0,120}?merge requests?/i, 'read_api is enough to view merge requests');
});

// The extension ID changed twice: the publisher rename (ADR 0007, 2026-12-02) took it from dabz.gitlab-pipelines-multi to
// danglebz.gitlab-pipelines-multi, and the taken Marketplace name (ADR 0014, 2026-12-07) to danglebz.gitlab-pipelines-multi-instance.
// VS Code keeps accounts and tokens per extension ID and every ID registers the same commands, so a user of an old ID has to
// uninstall it and add the accounts again. The README says so under Install.
const OLD_IDS = ['danglebz.gitlab-pipelines-multi', 'dabz.gitlab-pipelines-multi'];
const NEW_ID = 'danglebz.gitlab-pipelines-multi-instance';
/** An old ID on its own, not the start of the new one: `danglebz.gitlab-pipelines-multi-instance` doesn't match. */
const oldIdPattern = /(?<![\w.-])(?:dabz|danglebz)\.gitlab-pipelines-multi(?![\w-])/g;
const exactly = (id: string): RegExp => new RegExp(`(?<![\\w.-])${id.replaceAll('.', '\\.')}(?![\\w-])`);

test('AC-14: the README tells a user of an old extension ID, under Install, to uninstall it and add their accounts again, and names the new ID', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  const paragraphs = readme.split(/\n\s*\n/);
  const note = paragraphs.find((p) => OLD_IDS.every((id) => exactly(id).test(p)) && /uninstall/i.test(p));
  assert.ok(note, `a paragraph that names ${OLD_IDS.join(' and ')} and says to uninstall the old one`);
  assert.ok(note.includes(NEW_ID), 'the same paragraph names the new ID');
  assert.match(note, /add (?:your |their )?accounts again/i, 'and says to add the accounts again');
  assert.match(note, /uninstall the old one first|uninstall (?:it|the old (?:extension|one))/i, 'and to uninstall the old one');
  for (const id of OLD_IDS) {
    assert.ok(readme.includes(`code --uninstall-extension ${id}\n`), `with the command to uninstall ${id}`);
  }

  const before = readme.slice(0, readme.indexOf(note));
  const headings = [...before.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
  assert.equal(headings.at(-1), 'Install', 'the note sits in the Install section');
});

test('AC-14: an old extension ID appears in the README only in the migration note, never as a link format, an install command or a settings filter', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  const lines = readme.split('\n').filter((line) => new RegExp(oldIdPattern.source).test(line));
  assert.ok(lines.length >= 3, 'the note names them in its lead-in and in one uninstall command each');
  for (const line of lines) {
    assert.ok(/^\*\*Updating from\b/.test(line) || line.includes('--uninstall-extension'), `an old ID outside the migration note: ${line}`);
  }
  for (const id of OLD_IDS) {
    for (const prefix of ['vscode://', 'vscode-insiders://', '--install-extension ', '@ext:']) {
      assert.equal(readme.match(exactly(`${prefix}${id}`)), null, `README still has ${prefix}${id}`);
    }
  }
  assert.equal(readme.match(/"publisher"\s*:\s*"dabz"/), null, 'no manifest snippet with the old publisher');
});

test('AC-5: nothing the extension ships or runs names an old extension ID: not the manifest, not a source file, not the smoke script', () => {
  const files = ['package.json', 'scripts/smoke.ts', ...readdirSync(join(ROOT, 'src')).filter((f) => f.endsWith('.ts')).map((f) => `src/${f}`)];
  assert.ok(files.length > 10, `the scan found the sources: ${files.length} files`);
  for (const file of files) {
    const text = readFileSync(join(ROOT, file), 'utf8');
    assert.equal(text.match(oldIdPattern), null, `${file} names an old ID`);
    assert.equal(text.match(/"publisher"\s*:\s*"dabz"/), null, `${file} has the old publisher`);
  }
  const manifest = readManifest();
  assert.equal(`${manifest.publisher}.${manifest.name}`, NEW_ID, 'the manifest has the extension ID of ADR 0014: publisher danglebz (ADR 0007), name gitlab-pipelines-multi-instance');
});

// ---------------------------------------------------------------------------------------------
// AC-15: smoke (S5, here against the fake GitLab so it needs no real instance)
// ---------------------------------------------------------------------------------------------

interface SmokeRun {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Async on purpose: the fake GitLab runs in this process, so a blocking spawnSync would starve it. */
function runSmoke(env: Record<string, string>): Promise<SmokeRun> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', 'scripts/smoke.ts'], {
      cwd: ROOT,
      env: { PATH: process.env.PATH ?? '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60_000,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('error', fail);
    child.on('close', (code) => done({ code, stdout, stderr }));
  });
}

test('AC-15: pnpm smoke without GITLAB_URL and GITLAB_TOKEN prints its usage and exits 2, as before', async () => {
  const run = await runSmoke({});
  assert.equal(run.code, 2);
  assert.ok(run.stderr.includes('set GITLAB_URL and GITLAB_TOKEN'), run.stderr);
});

test('AC-15: pnpm smoke GETs the three merge request groups and the detail of the first merge request it finds, and never prints the token', async () => {
  await withFake(async (fake) => {
    const api = fake.apiPath;
    const jane = { id: 11, username: 'jane', name: 'Jane Doe', web_url: `${BASE_URL}/jane` };
    const reviewing = mr({ iid: 512, id: 9512, project_id: 42, web_url: `${fake.baseUrl}/${PROJECT_PATH}/-/merge_requests/512` });
    const assigned = mr({ iid: 510, project_id: 42, web_url: `${fake.baseUrl}/${PROJECT_PATH}/-/merge_requests/510` });
    const created = mr({ iid: 511, id: 9511, project_id: 42, web_url: `${fake.baseUrl}/${PROJECT_PATH}/-/merge_requests/511` });
    fake.route('GET', `${api}/user`, { json: jane });
    fake.route('GET', `${api}/personal_access_tokens/self`, { json: { id: 1, name: 'smoke', scopes: ['read_api'], active: true, expires_at: null } });
    fake.route('GET', `${api}/projects`, { json: [{ id: 42, name: 'api', path_with_namespace: PROJECT_PATH, name_with_namespace: 'Acme / Sub / api', web_url: `${fake.baseUrl}/${PROJECT_PATH}`, last_activity_at: '2026-12-02T10:00:00Z' }] });
    fake.route('GET', `${api}/projects/42/pipelines`, { json: [PIPELINE] });
    fake.route('GET', /\/pipelines\/\d+\/jobs$/, { json: [] });
    // One merge request per group. The first one found, in the order of AC-1 (Review requested, Assigned to me, Created by me), is !512.
    fake.route('GET', `${api}/merge_requests`, (req) => ({
      json: req.query.get('scope') === 'assigned_to_me' ? [assigned] : req.query.get('scope') === 'created_by_me' ? [created] : [reviewing],
    }));
    for (const m of [reviewing, assigned, created]) {
      const base = `${api}/projects/42/merge_requests/${m.iid}`;
      fake.route('GET', base, { json: m });
      fake.route('GET', `${base}/commits`, { json: COMMITS_3 });
      fake.route('GET', `${base}/approvals`, { json: { approved: false, approved_by: [] } });
    }

    const run = await runSmoke({ GITLAB_URL: fake.baseUrl, GITLAB_TOKEN: SENTINEL_TOKEN });
    assert.equal(run.code, 0, `${run.stdout}\n${run.stderr}`);
    assert.ok(fake.requests.every((r) => r.method === 'GET'), 'GET only');
    assert.ok(!run.stdout.includes(SENTINEL_TOKEN) && !run.stderr.includes(SENTINEL_TOKEN), 'the token is never printed');

    const lists = fake.requests.filter((r) => r.path === '/api/v4/merge_requests');
    const scopes = lists.map((r) => r.query.get('scope') ?? '').sort();
    assert.deepEqual(scopes, ['all', 'assigned_to_me', 'created_by_me'], 'the three groups');
    assert.equal(lists.find((r) => r.query.get('scope') === 'all')?.query.get('reviewer_username'), 'jane');
    assert.ok(lists.every((r) => r.query.get('state') === 'opened'));

    const details = fake.requests.filter((r) => /^\/api\/v4\/projects\/[^/]+\/merge_requests\/\d+$/.test(r.path));
    assert.ok(
      details.some((r) => r.path.endsWith('/merge_requests/512') && r.query.get('render_html') === 'true' && r.query.get('with_merge_status_recheck') === 'true'),
      'the detail of !512, asked for with render_html and the merge status recheck',
    );
    assert.ok(!fake.requests.some((r) => /\/merge_requests\/(?:510|511)/.test(r.path)), 'only the first merge request found');
    assert.match(run.stdout, /!512\b/, 'the output names the merge request it looked at');
    assert.ok(!/!(?:510|511)\b/.test(run.stdout), 'and not the others');
  });
});

// ---------------------------------------------------------------------------------------------
// RF-1: pasted URLs and the token's destination (S1, S2)
// ---------------------------------------------------------------------------------------------

test('RF-1: suffixes, tabs, fragments, spaces, an upper-case host and the default port all open the same merge request', async () => {
  const { matchMergeRequestUrl } = await loadMergeRequest();
  const accounts: AccountRef[] = [{ id: 'acc-1', baseUrl: BASE_URL }];
  const expected: MergeRequestUrl = { iid: 510, host: 'gitlab.example.com', candidates: [{ accountId: 'acc-1', projectPath: PROJECT_PATH }] };
  for (const input of [
    MR_WEB_URL,
    `${MR_WEB_URL}/diffs`,
    `${MR_WEB_URL}/commits`,
    `${MR_WEB_URL}/pipelines`,
    `${MR_WEB_URL}/`,
    `${MR_WEB_URL}?tab=pipelines`,
    `${MR_WEB_URL}#note_12`,
    `${MR_WEB_URL}/diffs?tab=x&y=1#note_12`,
    `  ${MR_WEB_URL}  `,
    `\t${MR_WEB_URL}\n`,
    'https://GITLAB.EXAMPLE.COM/acme/sub/api/-/merge_requests/510',
    'https://gitlab.example.com:443/acme/sub/api/-/merge_requests/510',
  ]) {
    assert.deepEqual(matchMergeRequestUrl(input, accounts), expected, JSON.stringify(input));
  }
  // The account's own base URL may be written in any equivalent way.
  for (const baseUrl of ['https://gitlab.example.com/', 'HTTPS://GITLAB.EXAMPLE.COM', 'https://gitlab.example.com/api/v4', 'gitlab.example.com']) {
    assert.deepEqual(matchMergeRequestUrl(MR_WEB_URL, [{ id: 'acc-1', baseUrl }]), expected, `account base ${baseUrl}`);
  }
});

test('RF-1: http versus https, another port, a lookalike host and userinfo never match the account', async () => {
  const { matchMergeRequestUrl } = await loadMergeRequest();
  const accounts: AccountRef[] = [{ id: 'acc-1', baseUrl: BASE_URL }];
  const noAccount = (input: string, host: string): void => {
    assert.deepEqual(matchMergeRequestUrl(input, accounts), { iid: 1, host, candidates: [] }, input);
  };
  noAccount('http://gitlab.example.com/acme/api/-/merge_requests/1', 'gitlab.example.com');
  noAccount('https://gitlab.example.com:8443/acme/api/-/merge_requests/1', 'gitlab.example.com:8443');
  noAccount('https://gitlab.example.com.evil.example/acme/api/-/merge_requests/1', 'gitlab.example.com.evil.example');
  noAccount('https://evilgitlab.example.com/acme/api/-/merge_requests/1', 'evilgitlab.example.com');
  noAccount('https://example.com/gitlab.example.com/acme/api/-/merge_requests/1', 'example.com');
  assert.deepEqual(matchMergeRequestUrl(MR_WEB_URL, [{ id: 'acc-http', baseUrl: 'http://gitlab.example.com' }]), { iid: 510, host: 'gitlab.example.com', candidates: [] }, 'an http account does not take an https URL');
  assert.deepEqual(matchMergeRequestUrl(MR_WEB_URL, [{ id: 'acc-port', baseUrl: 'https://gitlab.example.com:8443' }]), { iid: 510, host: 'gitlab.example.com', candidates: [] });

  // A URL with userinfo is rejected outright: the host the browser would contact is the one after the @.
  for (const input of [
    'https://gitlab.example.com@evil.example/acme/api/-/merge_requests/1',
    'https://user:pass@gitlab.example.com/acme/api/-/merge_requests/1',
    'https://gitlab.example.com:443@evil.example/acme/api/-/merge_requests/1',
  ]) {
    assert.equal(matchMergeRequestUrl(input, accounts), undefined, input);
  }
  // Other schemes and unparseable input are not merge request URLs.
  for (const input of ['ftp://gitlab.example.com/acme/api/-/merge_requests/1', 'javascript:alert(1)', 'file:///acme/api/-/merge_requests/1', 'gitlab.example.com/acme/api/-/merge_requests/1', '//gitlab.example.com/acme/api/-/merge_requests/1']) {
    assert.equal(matchMergeRequestUrl(input, accounts), undefined, input);
  }
});

test('RF-1: a sub-path install matches by its base URL, and the longest matching base URL wins', async () => {
  const { matchMergeRequestUrl } = await loadMergeRequest();
  const subPath = 'https://gitlab.example.com/gitlab/acme/api/-/merge_requests/7';
  assert.deepEqual(matchMergeRequestUrl(subPath, [{ id: 'sub', baseUrl: `${BASE_URL}/gitlab` }]), {
    iid: 7,
    host: 'gitlab.example.com',
    candidates: [{ accountId: 'sub', projectPath: 'acme/api' }],
  });
  assert.deepEqual(
    matchMergeRequestUrl(subPath, [
      { id: 'root', baseUrl: BASE_URL },
      { id: 'sub', baseUrl: `${BASE_URL}/gitlab` },
    ]),
    { iid: 7, host: 'gitlab.example.com', candidates: [{ accountId: 'sub', projectPath: 'acme/api' }] },
    'only the longest base URL counts, so the root account is not a candidate',
  );
  assert.deepEqual(
    matchMergeRequestUrl('https://gitlab.example.com/acme/api/-/merge_requests/7', [
      { id: 'root', baseUrl: BASE_URL },
      { id: 'sub', baseUrl: `${BASE_URL}/gitlab` },
    ]),
    { iid: 7, host: 'gitlab.example.com', candidates: [{ accountId: 'root', projectPath: 'acme/api' }] },
    'a URL outside the sub-path belongs to the root account',
  );
});

test('RF-1: a project path is percent-decoded once; a broken escape, an empty segment or no project make it not a merge request URL', async () => {
  const { matchMergeRequestUrl, isMergeRequestUrl } = await loadMergeRequest();
  const accounts: AccountRef[] = [{ id: 'acc-1', baseUrl: BASE_URL }];
  const path = (input: string): string | undefined => matchMergeRequestUrl(input, accounts)?.candidates[0]?.projectPath;
  assert.equal(path(`${BASE_URL}/acme/%61pi/-/merge_requests/1`), 'acme/api', 'decoded once');
  assert.equal(path(`${BASE_URL}/acme/%2561pi/-/merge_requests/1`), 'acme/%61pi', 'not decoded twice');
  assert.equal(path(`${BASE_URL}/acme/my.proj-1/-/merge_requests/3`), 'acme/my.proj-1');
  for (const input of [
    `${BASE_URL}/acme/%E0%A4%A/-/merge_requests/1`,
    `${BASE_URL}/acme//api/-/merge_requests/1`,
    `${BASE_URL}/acme/api//-/merge_requests/1`,
    `${BASE_URL}//acme/api/-/merge_requests/1`,
    `${BASE_URL}/-/merge_requests/1`,
    `${BASE_URL}//-/merge_requests/1`,
  ]) {
    assert.equal(matchMergeRequestUrl(input, accounts), undefined, input);
  }
  assert.equal(isMergeRequestUrl(`${BASE_URL}/acme/%E0%A4%A/-/merge_requests/1`), false, 'validation rejects the broken escape too');
  assert.equal(isMergeRequestUrl(`${BASE_URL}/acme//api/-/merge_requests/1`), false, 'and the empty segment');
});

test('RF-1: the already-decoded query a URI handler receives round-trips into a match, query and all', async () => {
  const { mergeRequestUrlFromUri, matchMergeRequestUrl } = await loadMergeRequest();
  const url = mergeRequestUrlFromUri('/mr', `url=${MR_WEB_URL}?tab=pipelines&x=1`);
  assert.equal(url, `${MR_WEB_URL}?tab=pipelines&x=1`);
  assert.deepEqual(matchMergeRequestUrl(url as string, [{ id: 'acc-1', baseUrl: BASE_URL }]), {
    iid: 510,
    host: 'gitlab.example.com',
    candidates: [{ accountId: 'acc-1', projectPath: PROJECT_PATH }],
  });
});

test('RF-1: a pasted URL reaches the account\'s instance as one GET with an encoded project path and the token, and a foreign host receives nothing', async () => {
  const { matchMergeRequestUrl, loadMergeRequestDetail } = await loadMergeRequest();
  await withTwoFakes(async (instance, foreign) => {
    serveMergeRequest(instance, { mr: { json: mr({ head_pipeline: null }) } });
    const accounts: AccountRef[] = [{ id: 'acc-1', baseUrl: instance.baseUrl }];

    // The pasted URL has a suffix, a fragment and surrounding spaces; the foreign URL is the same merge request on the other port.
    const pasted = `  ${instance.baseUrl}/${PROJECT_PATH}/-/merge_requests/510/diffs#note_12  `;
    const match = matchMergeRequestUrl(pasted, accounts);
    assert.ok(match);
    assert.equal(match.candidates.length, 1);
    await loadMergeRequestDetail(clientFor(instance), { project: match.candidates[0].projectPath, iid: match.iid });
    assert.ok(instance.requests.length >= 1);
    assert.equal(instance.requests[0].path, '/api/v4/projects/acme%2Fsub%2Fapi/merge_requests/510');
    assert.equal(instance.requests[0].query.get('render_html'), 'true');
    assert.equal(instance.requests[0].query.get('with_merge_status_recheck'), 'true');
    assert.ok(instance.requests.every((r) => r.method === 'GET' && r.headers['private-token'] === SENTINEL_TOKEN));

    const lookalike = matchMergeRequestUrl(`${foreign.baseUrl}/${PROJECT_PATH}/-/merge_requests/510`, accounts);
    assert.ok(lookalike);
    assert.deepEqual(lookalike.candidates, [], 'another port is another instance: no account, so no request is made');
    assert.deepEqual(foreign.requests, []);
  });
});

test('RF-1: a sub-path instance gets its requests under the sub-path, with the same encoded project path', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  await withFake(
    async (fake) => {
      serveMergeRequest(fake, { mr: { json: mr({ web_url: `${fake.baseUrl}/${PROJECT_PATH}/-/merge_requests/510`, head_pipeline: null }) } });
      const loaded = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
      assert.equal(loaded.projectPath, PROJECT_PATH, 'the sub-path is not part of the project path');
      assert.equal(fake.requests[0].path, '/gitlab/api/v4/projects/acme%2Fsub%2Fapi/merge_requests/510');
    },
    { basePath: '/gitlab' },
  );
});

test('RF-1: a 302 from the instance to another origin during a merge request load sends no token there', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  await withTwoFakes(async (instance, foreign) => {
    foreign.route('GET', /.*/, { json: mr() });
    instance.route('GET', mrApiPath(instance), { status: 302, headers: { location: `${foreign.baseUrl}${mrApiPath(foreign)}` } });
    await assert.rejects(loadMergeRequestDetail(clientFor(instance), { project: PROJECT_PATH, iid: 510 }), (e: unknown) => {
      assert.ok(asGitLabError(e));
      assert.equal(kindOf(e), 'redirect');
      return true;
    });
    assert.ok(!foreign.requests.some((r) => 'private-token' in r.headers), 'the foreign host got no PRIVATE-TOKEN');
    assert.equal(instance.requests.length, 1, 'nothing else was requested');
  });
});

// ---------------------------------------------------------------------------------------------
// RF-2: hostile content renders inert (S3)
// ---------------------------------------------------------------------------------------------

test('RF-2: a hostile description renders inert: nothing runs, nothing loads, every href is safe', async () => {
  const { sanitizeDescription } = await loadMrPage();
  const text = (out: string): string => textOf(out);
  const corpus: Array<{ name: string; input: string; check: (out: string) => void }> = [
    {
      name: '<script>',
      input: '<p>before</p><script>alert(1)</script><p>after</p>',
      check: (out) => {
        assert.ok(out.includes('<p>before</p>') && out.includes('<p>after</p>'));
        assert.ok(!out.includes('alert(1)'), 'dropped with its content');
      },
    },
    {
      name: 'onerror on an image',
      input: '<img src=x onerror=alert(1)>',
      check: (out) => {
        assert.deepEqual(linkTexts(out), [{ href: `${BASE_URL}/x`, text: 'Image: x' }]);
        assert.ok(!out.includes('onerror') && !out.includes('<img'));
      },
    },
    {
      name: 'javascript: link',
      input: '<a href="javascript:alert(1)">click</a>',
      check: (out) => assert.deepEqual(linkTexts(out), [{ href: undefined, text: 'click' }]),
    },
    {
      name: 'javascript: link with a tab, a newline, or upper case in the scheme',
      input: '<a href="java&#9;script:alert(1)">t</a><a href="jav&#x0A;ascript:alert(1)">n</a><a href="JaVaScRiPt:alert(1)">u</a>',
      check: (out) => assert.deepEqual(linkTexts(out), [{ href: undefined, text: 't' }, { href: undefined, text: 'n' }, { href: undefined, text: 'u' }]),
    },
    {
      name: '<iframe>',
      input: '<p>a</p><iframe src="https://evil.example/x">FRAME-TEXT</iframe><p>b</p>',
      check: (out) => {
        assert.ok(!/iframe|FRAME-TEXT|evil\.example/.test(out), out);
        assert.ok(out.includes('<p>a</p>') && out.includes('<p>b</p>'));
      },
    },
    {
      name: '<form> with an input and a button',
      input: '<form action="https://evil.example/steal">FORM-TEXT<input name="token" value="x"><button>PRESS-ME</button></form><p>t</p>',
      check: (out) => assert.ok(!/form|input|button|PRESS-ME|FORM-TEXT|evil\.example|steal/.test(out), out),
    },
    {
      name: '<style>',
      input: '<style>body{background:url(https://evil.example/px)}</style><p>t</p>',
      check: (out) => assert.ok(!/style|evil\.example|background/.test(out), out),
    },
    {
      name: '<svg onload>',
      input: '<svg onload=alert(1)><title>SVG-TITLE</title><text>SVG-TEXT</text><circle r="5"></circle></svg><p>s</p>',
      check: (out) => assert.ok(!/svg|onload|alert|circle|SVG-TITLE|SVG-TEXT/.test(out), out),
    },
    {
      name: 'command: link',
      input: '<a href="command:workbench.action.reloadWindow">run</a>',
      check: (out) => {
        assert.deepEqual(linkTexts(out), [{ href: undefined, text: 'run' }]);
        assert.ok(!out.includes('command:'));
      },
    },
    {
      name: 'vscode: and vscode-insiders: links',
      input: '<a href="vscode://danglebz.gitlab-pipelines-multi-instance/mr?url=x">v</a><a href="vscode-insiders://x/y">i</a>',
      check: (out) => {
        assert.deepEqual(linkTexts(out), [{ href: undefined, text: 'v' }, { href: undefined, text: 'i' }]);
        assert.ok(!out.includes('vscode'));
      },
    },
    {
      name: 'data: link',
      input: '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">d</a>',
      check: (out) => {
        assert.deepEqual(linkTexts(out), [{ href: undefined, text: 'd' }]);
        assert.ok(!out.includes('data:'));
      },
    },
    {
      name: '<base>',
      input: '<base href="https://evil.example/"><p>t</p>',
      check: (out) => assert.ok(!/base|evil\.example/.test(out), out),
    },
    {
      name: '<meta http-equiv=refresh>',
      input: '<meta http-equiv="refresh" content="0;url=https://evil.example"><p>t</p>',
      check: (out) => assert.ok(!/meta|refresh|evil\.example/.test(out), out),
    },
    {
      name: '//evil.example',
      input: '<a href="//evil.example/x">p</a>',
      check: (out) => {
        assert.deepEqual(linkTexts(out), [{ href: undefined, text: 'p' }]);
        assert.ok(!out.includes('evil.example'));
      },
    },
    {
      name: '/\\evil.example',
      input: '<a href="/\\evil.example/x">b</a>',
      check: (out) => {
        assert.deepEqual(linkTexts(out), [{ href: undefined, text: 'b' }]);
        assert.ok(!out.includes('evil.example'));
      },
    },
    {
      name: '\\\\evil.example',
      input: '<a href="\\\\evil.example\\x">u</a>',
      check: (out) => {
        assert.deepEqual(linkTexts(out), [{ href: undefined, text: 'u' }]);
        assert.ok(!out.includes('evil.example'));
      },
    },
    {
      name: 'mailto: with a query',
      input: '<a href="mailto:x@y.example?attach=/etc/passwd">m</a>',
      check: (out) => {
        assert.deepEqual(linkTexts(out), [{ href: 'mailto:x@y.example', text: 'm' }]);
        assert.ok(!out.includes('/etc/passwd') && !out.includes('attach'));
      },
    },
    {
      name: 'other elements that load or run: object, embed, video, audio, source, picture, link, textarea, select, math',
      input:
        '<object data="https://evil.example/o">OBJ-TEXT</object><embed src="https://evil.example/e"><video src="https://evil.example/v">VIDEO-TEXT</video><audio src="https://evil.example/a">AUDIO-TEXT</audio>' +
        '<picture><source srcset="https://evil.example/p"></picture><link rel="stylesheet" href="https://evil.example/x.css"><textarea>TA-TEXT</textarea><select><option>SEL-TEXT</option></select><math><mi>M-TEXT</mi></math><p>t</p>',
      check: (out) => assert.ok(!/object|embed|video|audio|source|picture|link|textarea|select|math|evil\.example|OBJ-TEXT|VIDEO-TEXT|AUDIO-TEXT|TA-TEXT|SEL-TEXT|M-TEXT/.test(out), out),
    },
    {
      name: 'event handlers and styling attributes on allowed tags',
      input: '<p onclick="alert(1)" style="color:red" class="x" id="y" data-z="1" onmouseover="alert(2)">t</p>',
      check: (out) => assert.equal(out, '<p>t</p>'),
    },
    {
      name: 'an image with a javascript: source',
      input: '<img src="javascript:alert(1)" alt="x">',
      check: (out) => {
        assert.equal(text(out), 'Image: x');
        assert.ok(!out.includes('<a') && !out.includes('javascript'));
      },
    },
    {
      name: 'tags written as entities stay text',
      input: '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>',
      check: (out) => assert.ok(!out.includes('<script'), out),
    },
    {
      name: 'unclosed markup',
      input: '<p>unclosed <b>bold <script>alert(1)',
      check: (out) => assert.ok(!out.includes('alert(1)') && !out.includes('<script'), out),
    },
    {
      name: 'a relative link on the instance',
      input: '<a href="/acme/api/-/issues/1">i</a>',
      check: (out) => assert.deepEqual(linkTexts(out), [{ href: `${BASE_URL}/acme/api/-/issues/1`, text: 'i' }]),
    },
  ];
  for (const { name, input, check } of corpus) {
    const out = sanitizeDescription(input, BASE_URL);
    assertSanitized(out, name);
    check(out);
  }
});

test('RF-2: a deeply nested description is cut at 100 levels and does not throw', async () => {
  const { sanitizeDescription } = await loadMrPage();
  const depth = 5_000;
  const out = sanitizeDescription('<blockquote>'.repeat(depth) + 'deep' + '</blockquote>'.repeat(depth), BASE_URL);
  assertSanitized(out, 'nested');
  assert.ok(countOf(out, '<blockquote') <= 100, `nestingLimit 100, got ${countOf(out, '<blockquote')} levels`);
});

test('RF-2: hostile titles, labels, branches, users, stages, jobs, commits and error messages are escaped in text and in attributes', async () => {
  const breakout = '"><x-injected onfocus=alert(1) autofocus>';
  const hostileMr: Partial<GlMergeRequestDetail> = {
    title: '<img src=x onerror=alert(1)>',
    source_branch: breakout,
    target_branch: `'${breakout}`,
    author: user(21, 'jane"><x-injected>', 'Jane" onmouseover="alert(1)'),
    labels: ['<script>alert(1)</script>', breakout],
    reviewers: [user(22, 'bob<x-injected>', 'Bob" onmouseover="alert(1)')],
    assignees: [user(23, "amy'><x-injected>", "Amy' onmouseover='alert(1)")],
    milestone: { id: 6, title: '<marquee>m</marquee>', web_url: 'javascript:alert(1)' },
    description_html: null,
    description: '<script>alert(1)</script>',
    head_pipeline: { ...PIPELINE, web_url: 'javascript:alert(1)' },
    web_url: 'javascript:alert(1)',
  };
  const hostileCommit: GlCommit = { ...COMMIT_A, title: '<script>alert(1)</script>', author_name: 'x" onclick="alert(1)<x-injected>', web_url: 'javascript:alert(1)' };
  const withJobs = await render({
    accountLabel: 'Acme <x-injected onfocus=alert(1)> "GitLab"',
    detail: detail(
      {
        pipeline: { ...PIPELINE, web_url: 'javascript:alert(1)' },
        jobs: [job(901, 'j"><x-injected>', 'a"><b>x', 'failed')],
        commits: [hostileCommit],
        approvedBy: [hostileMr.reviewers?.[0] as GlUser],
      },
      hostileMr,
    ),
  });
  const withErrors = await render({
    detail: detail({ jobs: [], jobsError: 'Not allowed <form action="https://evil.example"> (HTTP 403)', commits: [], commitsError: '<x-injected>' }),
    error: { kind: 'other', message: 'Oops <form action="https://evil.example"><input name="token"></form>' },
  });
  // The first load failed: the error panel, with a message from the server and an account label from the settings.
  const panelMessage = 'Oops <form action="https://evil.example"><input name="token"></form> "><x-injected autofocus>';
  const withPanel = await render({
    accountLabel: '<x-injected>Acme "GitLab"',
    detail: undefined,
    lastUpdated: undefined,
    webUrl: 'javascript:alert(1)',
    error: { kind: 'notFound', message: panelMessage },
  });
  const forbidden = ['script', 'img', 'iframe', 'form', 'input', 'svg', 'math', 'object', 'embed', 'textarea', 'video', 'audio', 'marquee', 'x-injected', 'base', 'meta', 'link', 'style'];
  // §9.3: the header's Refresh and Open in GitLab icons are the only svg allowed, fixed markup that hostile data leaves untouched
  // (cutToolbarIcons checks that); with them cut out, svg stays forbidden. Whether the error panel's header has the toolbar is not
  // the spec's to say, so only the two pages with data must have it.
  for (const [label, sections, toolbar] of [['with jobs', withJobs, true], ['with errors', withErrors, true], ['with the error panel', withPanel, false]] as const) {
    const { rest, icons } = await cutToolbarIcons(sections, label);
    if (toolbar) assert.equal(icons, 2, `${label}: the header has the Refresh and Open in GitLab icons`);
    assertInertHtml(rest, label, forbidden);
  }

  const html = allHtml(withJobs);
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'title escaped');
  assert.ok(html.includes('&quot;&gt;&lt;x-injected onfocus=alert(1) autofocus&gt;'), 'branch escaped');
  assert.ok(html.includes('title="Bob&quot; onmouseover=&quot;alert(1)"'), 'display name escaped inside the title attribute');
  assert.ok(html.includes('data-stage="a&quot;&gt;&lt;b&gt;x"'), 'stage name escaped inside the data-stage attribute');
  assert.ok(textOf(withJobs.aside).includes('<marquee>m</marquee>'), 'the milestone title is shown as text');
  assert.ok(textOf(withJobs.main).includes('<script>alert(1)</script>'), 'the commit title and the description are shown as text');
  assert.ok(!html.includes('javascript:'), 'a javascript: web_url never becomes an href');
  const stage = tagsOf(withJobs.main).find((t) => t.name === 'details' && hasAttr(t, 'data-stage'));
  assert.equal(decodeEntities(attrValue(stage as Tag, 'data-stage') ?? ''), 'a"><b>x', 'the stage name round-trips');
  assert.ok(textOf(withJobs.main).includes('a"><b>x — failed'), 'the stage name is also shown as text in its summary');
  assert.equal(tagsOf(withJobs.main).filter((t) => t.name === 'b').length, 0, 'and creates no element');
  assert.ok(textOf(withJobs.main).includes('x" onclick="alert(1)<x-injected>'), 'the commit author is shown as text');
  assert.ok(textOf(withJobs.header).includes('Acme <x-injected onfocus=alert(1)> "GitLab"'), 'the account label is shown as text in the overline');
  assert.ok(textOf(withPanel.main).includes('[<x-injected>Acme "GitLab"] Oops <form action="https://evil.example">'), textOf(withPanel.main));
  assert.ok(textOf(withPanel.main).includes('"><x-injected autofocus>'), 'the panel message is shown as text');
  assert.equal(controlsOf(withPanel.main).filter((c) => c.text === 'Open in GitLab').length, 0, 'a javascript: webUrl gives no Open in GitLab');

  const errors = allHtml(withErrors);
  assert.ok(errors.includes('&lt;form action=&quot;https://evil.example&quot;&gt;'), 'the error message is escaped');
  assert.ok(textOf(errors).includes('<form action="https://evil.example">'), 'and shown as text');
});

test('RF-2: a merge request URL that is not http(s) never becomes an href: not Open in GitLab, not the comments or commits links, not the panel', async () => {
  const tooLong = '<p>x</p>'.repeat(40_000); // over 262,144 characters: the page shows the plain text and a "too long" link to the merge request
  for (const hostile of ['javascript:alert(1)', 'vscode://danglebz.gitlab-pipelines-multi-instance/mr?url=x', 'command:workbench.action.reloadWindow', 'data:text/html,x', '//evil.example/x', '/\\evil.example/x', '\\\\evil.example\\x']) {
    const label = JSON.stringify(hostile);
    const loaded = await render({
      detail: detail({ commits: [COMMIT_B], moreCommits: true }, { web_url: hostile, description_html: tooLong, description: 'plain text' }),
    });
    const html = allHtml(loaded);
    assertInertHtml(html, label, ['script', 'iframe', 'form', 'img']);
    for (const href of hrefsOf(html)) assert.ok(!/evil\.example|^(?:javascript|vscode|command|data):/i.test(href), `${label}: href ${href}`);
    assert.ok(textOf(loaded.main).includes('Description too long — see it in GitLab'), `${label}: the too-long line is still there`);
    assert.equal(controlsOf(loaded.header).find((c) => c.text === 'Open in GitLab')?.attrs.href, undefined, `${label}: Open in GitLab has no href`);
    for (const text of ['View comments in GitLab', 'Showing the 20 most recent commits — see all in GitLab', 'Description too long — see it in GitLab']) {
      assert.ok(!controlsOf(loaded.main).some((c) => c.text === text && c.tag === 'a'), `${label}: "${text}" is not a link`);
    }
    const panel = await render({ detail: undefined, lastUpdated: undefined, webUrl: hostile, error: { kind: 'notJson', message: 'Expected JSON but got text/html' } });
    assert.equal(controlsOf(panel.main).some((c) => c.text === 'Open in GitLab'), false, `${label}: the panel has no Open in GitLab`);
    assert.deepEqual(hrefsOf(allHtml(panel)), [], `${label}: the panel has no href at all`);
  }
});

// ---------------------------------------------------------------------------------------------
// RF-3: the overview survives change while it is open (S3 rendering; the behaviour is M7)
// ---------------------------------------------------------------------------------------------

test('RF-3: a merged merge request shows the pill "merged", "· merged <age>" and the status "Merged into <target>"', async () => {
  const s = await render({ detail: detail({}, { state: 'merged', merged_at: '2026-12-02T11:00:00Z', detailed_merge_status: 'mergeable' }) });
  assert.match(textOf(s.header), /\bmerged\b/);
  assert.ok(textOf(s.header).includes('merged 1h ago'), textOf(s.header));
  assert.ok(textOf(sectionOf(s.main, 'Merge status')).includes('Merged into main'));
  assert.ok(!textOf(sectionOf(s.main, 'Merge status')).includes('Ready to merge'), 'the stale status is overridden');
});

test('RF-3: a closed merge request shows the pill "closed", "· closed <age>" and the status "Closed without merging"', async () => {
  const s = await render({ detail: detail({}, { state: 'closed', closed_at: '2026-12-02T11:30:00Z', detailed_merge_status: 'mergeable' }) });
  assert.match(textOf(s.header), /\bclosed\b/);
  assert.ok(textOf(s.header).includes('closed 30m ago'), textOf(s.header));
  assert.ok(textOf(sectionOf(s.main, 'Merge status')).includes('Closed without merging'));
});

test('RF-3: a 404 on refresh shows the banner and keeps the data', async () => {
  const s = await render({ error: { kind: 'notFound', message: 'Not found (HTTP 404)' } });
  assert.match(textOf(s.banner), /Could not refresh: Not found \(HTTP 404\) — showing data from \d{2}:\d{2}:\d{2}/);
  assert.ok(textOf(s.header).includes('!510 Fix retry button state'));
  assert.ok(textOf(sectionOf(s.main, 'Commits')).includes('Fix retry state'));
});

test('RF-3: a removed account shows "This account has been removed" with no buttons', async () => {
  const s = await render({ detail: undefined, lastUpdated: undefined, webUrl: MR_WEB_URL, error: { kind: 'removed', message: 'This account has been removed' } });
  const panel = s.main + s.banner;
  assert.ok(textOf(panel).includes('This account has been removed'), textOf(panel));
  assert.deepEqual(controlsOf(panel), [], 'no buttons');
  assert.match(panel, /role="alert"/);
});

test('RF-3: an account removed while the data is on screen also ends with the message and no button to press', async () => {
  // The tab keeps its last data when a load fails, so a removed account arrives as data plus a "removed" error (§9.4: no buttons).
  const s = await render({ error: { kind: 'removed', message: 'This account has been removed' } });
  const everything = allHtml(s);
  assert.ok(textOf(everything).includes('This account has been removed'), textOf(everything));
  assert.match(everything, /role="alert"/);
  assert.deepEqual(controlsOf(everything).filter((c) => c.tag === 'button'), [], 'no Refresh, no Update Token, nothing to press');
  assert.ok(!textOf(everything).includes('Could not refresh'), 'it is not the refresh-failed banner');
});

// ---------------------------------------------------------------------------------------------
// RF-4: one tab (S1/S2 part; the tab behaviour is M6)
// ---------------------------------------------------------------------------------------------

test('RF-4: a project path and a project id resolve to the same overview key through the merge request\'s own project_id', async () => {
  const { loadMergeRequestDetail, overviewKey } = await loadMergeRequest();
  await withFake(async (fake) => {
    serveMergeRequest(fake, { mr: { json: mr({ head_pipeline: null }) } });
    fake.route('GET', mrApiPath(fake, '42'), { json: mr({ head_pipeline: null }) });
    fake.route('GET', `${mrApiPath(fake, '42')}/commits`, { json: [] });
    fake.route('GET', `${mrApiPath(fake, '42')}/approvals`, { json: { approved_by: [] } });
    const byPath = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
    const byId = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.equal(overviewKey('acc-1', byPath.mr.project_id, byPath.mr.iid), 'acc-1:42:510');
    assert.equal(overviewKey('acc-1', byId.mr.project_id, byId.mr.iid), overviewKey('acc-1', byPath.mr.project_id, byPath.mr.iid));
  });
});

// ---------------------------------------------------------------------------------------------
// RF-5: big or empty data (S2, S3)
// ---------------------------------------------------------------------------------------------

test('RF-5: no pipeline, no description, no commits, no reviewers and no comments all render their empty states', async () => {
  const s = await render({
    detail: detail(
      { pipeline: undefined, jobs: [], commits: [], approvedBy: [] },
      { head_pipeline: null, description: null, description_html: null, user_notes_count: 0, reviewers: [], assignees: [], labels: [], milestone: null },
    ),
  });
  assert.ok(textOf(sectionOf(s.main, 'CI')).includes('No pipeline for this merge request'));
  assert.ok(textOf(sectionOf(s.main, 'Description')).includes('No description'));
  assert.ok(textOf(sectionOf(s.main, 'Commits')).startsWith('Commits (0)'));
  assert.ok(textOf(sectionOf(s.main, 'Comments')).includes('No comments'));
  assert.equal(countOf(textOf(s.aside), 'None'), 4);
});

test('RF-5: more than 20 commits: the loader asks for the first 20 and reports moreCommits', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  await withFake(async (fake) => {
    const twenty = Array.from({ length: 20 }, (_, i) => commitN(i + 1));
    serveMergeRequest(fake, { commits: { json: twenty, headers: { 'x-next-page': '2' } } });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
    assert.equal(loaded.commits.length, 20);
    assert.equal(loaded.moreCommits, true);
    assert.equal(loaded.commitsError, undefined);
    const commitsRequests = fake.requests.filter((r) => r.path.endsWith('/commits'));
    assert.equal(commitsRequests.length, 1, 'only the first page is requested');
    assert.deepEqual(Object.fromEntries(commitsRequests[0].query), { per_page: '20', page: '1' });
  });
  await withFake(async (fake) => {
    serveMergeRequest(fake, { commits: { json: Array.from({ length: 20 }, (_, i) => commitN(i + 1)) } }); // exactly 20 and no x-next-page
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
    assert.equal(loaded.commits.length, 20);
    assert.equal(loaded.moreCommits, false, 'exactly 20 commits is not "more"');
  });
});

// The page part of "more than 20 commits" ("Commits (20+)" and the link to all commits) is the AC-7 test of the same name, at fe-4.

test('RF-5: more than 40 jobs: the loader asks for every page of jobs and returns all of them', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  await withFake(async (fake) => {
    const jobs = jobsOf('test', 'success', 150, 1000);
    serveMergeRequest(fake);
    fake.route('GET', `${fake.apiPath}/projects/99/pipelines/5001/jobs`, (req) =>
      req.query.get('page') === '2' ? { json: jobs.slice(100) } : { json: jobs.slice(0, 100), headers: { 'x-next-page': '2' } },
    );
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
    assert.equal(loaded.jobs.length, 150);
    const pages = fake.requests.filter((r) => r.path.endsWith('/jobs')).map((r) => r.query.get('page'));
    assert.deepEqual(pages, ['1', '2']);
  });
});

test('RF-5: 45 jobs in one stage render as "45 jobs" with a button each', async () => {
  const s = await render({ detail: detail({ jobs: jobsOf('test', 'success', 45, 2000) }) });
  const text = textOf(sectionOf(s.main, 'CI'));
  assert.ok(text.includes('45 jobs — 45 passed'), text);
  assert.ok(text.includes('test — passed · 45 jobs'), text);
  assert.equal(controlsOf(s.main).filter((c) => c.tag === 'button' && c.attrs['data-job'] !== undefined).length, 45);
});

test('RF-5: an approvals request answering 403 or 404 leaves approvedBy undefined and does not touch the rest of the load', async () => {
  const { loadMergeRequestDetail } = await loadMergeRequest();
  for (const status of [403, 404]) {
    await withFake(async (fake) => {
      serveMergeRequest(fake, { approvals: { status, json: { message: `${status}` } } });
      const loaded = await loadMergeRequestDetail(clientFor(fake), { project: PROJECT_PATH, iid: 510 });
      assert.equal(loaded.approvedBy, undefined, String(status));
      assert.equal(loaded.commitsError, undefined, String(status));
      assert.equal(loaded.jobsError, undefined, String(status));
      assert.deepEqual(loaded.commits, overTheWire(COMMITS_3), String(status));
      assert.equal(loaded.jobs.length, 3, String(status));
      assert.equal(fake.requests.filter((r) => r.path.endsWith('/approvals')).length, 1, 'asked once, not retried');
    });
  }
});

test('RF-5: when approvals could not be read the sidebar has no ✓ and the page says nothing about approvals', async () => {
  const s = await render({ detail: detail({ approvedBy: undefined }) });
  const page = textOf(allHtml(s));
  assert.ok(!textOf(s.aside).includes('✓'), 'no ✓ next to a reviewer (✓ is also the glyph of a passed job, so only the sidebar is checked)');
  assert.ok(!/approv/i.test(page), `no approved mark and no message about approvals: ${page.slice(0, 200)}`);
  assert.equal(textOf(s.banner), '');
});

test('RF-5: an instance without detailed_merge_status shows the legacy merge status lines', async () => {
  const legacy = async (over: Partial<GlMergeRequestDetail>): Promise<string> =>
    textOf(sectionOf((await render({ detail: detail({}, { detailed_merge_status: undefined, ...over }) })).main, 'Merge status'));
  assert.ok((await legacy({ has_conflicts: true })).includes('Has conflicts with the target branch'));
  assert.ok((await legacy({ merge_status: 'can_be_merged' })).includes('No conflicts'));
  assert.ok((await legacy({ merge_status: 'cannot_be_merged' })).includes('Has conflicts with the target branch'));
  assert.ok((await legacy({ merge_status: 'checking' })).includes('Not checked yet'));
  assert.ok((await legacy({})).includes('Not checked yet'));
});

test('RF-5: a draft on an instance without detailed_merge_status reads "Draft — mark as ready to merge", not "No conflicts", and the pill agrees', async () => {
  for (const over of [
    { draft: true, merge_status: 'can_be_merged' },
    { work_in_progress: true, merge_status: 'can_be_merged' },
    { draft: true, has_conflicts: true },
    { draft: true, merge_status: 'cannot_be_merged' },
    { draft: true },
  ] satisfies Array<Partial<GlMergeRequestDetail>>) {
    const s = await render({ detail: detail({}, { detailed_merge_status: undefined, ...over }) });
    const status = textOf(sectionOf(s.main, 'Merge status'));
    assert.match(status, /!\s*Draft — mark as ready to merge/, `${JSON.stringify(over)}: ${status}`);
    assert.ok(!status.includes('No conflicts') && !status.includes('Has conflicts'), `${JSON.stringify(over)}: ${status}`);
    assert.match(textOf(s.header), /\bdraft\b/, `${JSON.stringify(over)}: the pill reads draft`);
  }
});

test('RF-5: a description_html over 256 KB shows the escaped description cut to 262,144 characters and a "too long" link', async () => {
  const limit = 262_144;
  const long = await render({
    detail: detail({}, { description_html: `<p>${'h'.repeat(limit + 1)}</p>`, description: `<b>${'y'.repeat(limit + 100)}` }),
  });
  const section = sectionOf(long.main, 'Description');
  const pre = /<pre\b[^>]*>([^<]*)<\/pre>/.exec(section);
  assert.ok(pre, 'a <pre> with the escaped description');
  assert.equal(decodeEntities(pre[1]).length, limit, 'cut to 262,144 characters');
  assert.ok(pre[1].startsWith('&lt;b&gt;yyy'), 'escaped, not parsed');
  assert.ok(!section.includes('hhhh'), 'the HTML was not rendered');
  assert.ok(textOf(section).includes('Description too long — see it in GitLab'));
  assert.equal(controlWithText(section, 'Description too long — see it in GitLab').attrs.href, MR_WEB_URL);

  const exact = await render({ detail: detail({}, { description_html: `<p>${'h'.repeat(limit - '<p></p>'.length)}</p>` }) });
  const exactSection = sectionOf(exact.main, 'Description');
  assert.ok(exactSection.includes('hhhh'), 'exactly 262,144 characters is still sanitized and shown');
  assert.ok(!textOf(exactSection).includes('too long'));
});

// R13 (spec §8.2, tightened): a description_html with more than 20,000 `<` is not sanitized either, however short it is.
// No timing is asserted (a clock makes a test flaky); the observable rule is which path the description takes.
test('RF-5: a description_html with more than 20,000 "<" shows the escaped description and the "too long" link; exactly 20,000 is still sanitized', async () => {
  const tagHeavy = (lessThans: number): string => '<b>x</b>'.repeat(Math.floor(lessThans / 2)) + (lessThans % 2 === 1 ? '<i>y' : ''); // `lessThans` "<" in all
  assert.equal(countOf(tagHeavy(20_001), '<'), 20_001);
  assert.ok(tagHeavy(20_001).length < 262_144, 'well under the 256 KB cap, so only the "<" count can send it to the plain path');

  const over = await render({ detail: detail({}, { description_html: tagHeavy(20_001), description: 'Plain <description> & more' }) });
  const section = sectionOf(over.main, 'Description');
  const pre = /<pre\b[^>]*>([^<]*)<\/pre>/.exec(section);
  assert.ok(pre, 'a <pre> with the escaped description');
  assert.equal(decodeEntities(pre[1]), 'Plain <description> & more');
  assert.ok(!textOf(section).includes('xxxx'), 'the HTML was not rendered');
  assert.equal(tagsOf(section).filter((t) => t.name === 'b' || t.name === 'i').length, 0, 'no element of the crafted HTML reached the page');
  assert.equal(controlWithText(section, 'Description too long — see it in GitLab').attrs.href, MR_WEB_URL);

  const exact = await render({ detail: detail({}, { description_html: tagHeavy(20_000), description: 'Plain <description> & more' }) });
  const exactSection = sectionOf(exact.main, 'Description');
  assert.ok(textOf(exactSection).includes('xxxx'), 'exactly 20,000 "<" is still sanitized and shown');
  assert.ok(!textOf(exactSection).includes('too long'));
  assert.ok(!textOf(exactSection).includes('Plain'), 'the plain description is not shown when the HTML is');
});

test('RF-5: sanitizeDescription itself does not parse more than 20,000 "<": it returns the escaped text in a <pre>', async () => {
  const { sanitizeDescription } = await loadMrPage();
  const input = '<b>x</b>'.repeat(10_000) + '<i>y'; // 20,001 "<", 80,004 characters
  const out = sanitizeDescription(input, BASE_URL);
  const pre = /^<pre\b[^>]*>([^<]*)<\/pre>$/.exec(out);
  assert.ok(pre, `a single <pre> holding only text: ${out.slice(0, 120)}`);
  assert.equal(decodeEntities(pre[1]), input, 'the input comes back as text, not as markup');
});

test('RF-5: a lazy-loaded image inside a link gives one "Image: …" link, not a link inside a link', async () => {
  const { sanitizeDescription } = await loadMrPage();
  const input =
    '<a class="no-attachment-icon" href="/uploads/abc/screen.png" target="_blank" rel="noopener noreferrer" data-canonical-src="/uploads/abc/screen.png">' +
    '<img class="lazy" data-src="/uploads/abc/screen.png" src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" alt="screen" data-canonical-src="/uploads/abc/screen.png"></a>';
  const out = sanitizeDescription(input, BASE_URL);
  assertSanitized(out, 'lazy image');
  assert.equal(countOf(out, '<a'), 1, `one link: ${out}`);
  assert.deepEqual(linkTexts(out), [{ href: `${BASE_URL}/uploads/abc/screen.png`, text: 'Image: screen' }]);
  assert.ok(!out.includes('<img') && !out.includes('data:'));
});

test('RF-5: more than 20 merge requests in a group: the client reports more with exactly 20 items', async () => {
  await withFake(async (fake) => {
    const twenty = Array.from({ length: 20 }, (_, i) => mr({ id: 9000 + i, iid: 100 + i }));
    fake.route('GET', `${fake.apiPath}/merge_requests`, { json: twenty, headers: { 'x-next-page': '2' } });
    const page = await clientFor(fake).listMyMergeRequests('review_requested', 'jane', 20);
    assert.equal(page.items.length, 20);
    assert.equal(page.more, true);
  });
});
