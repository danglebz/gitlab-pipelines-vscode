import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatTrace } from '../src/logFormat.ts';
import { daysUntil, formatDuration, isExcluded, prettyRef } from '../src/util.ts';
import { normalizeBaseUrl, projectPathFromWebUrl } from '../src/gitlab.ts';

const E = '\x1b';

test('timestamped runner (19.x): joins "+" continuations, strips ANSI + section markers', () => {
  const raw = [
    `2026-11-23T06:25:33.441833Z 00O ${E}[0KRunning with gitlab-runner 19.3.1 (a16f5092)${E}[0;m`,
    `2026-11-23T06:25:33.441937Z 00O section_start:1795415133:prepare_executor\r${E}[0K`,
    `2026-11-23T06:25:33.441945Z 00O+${E}[0K${E}[36;1mPreparing the "kubernetes" executor${E}[0;m${E}[0;m`,
    `2026-11-23T06:25:33.442038Z 00O ${E}[0KUsing Kubernetes namespace: gitlab-runner${E}[0;m`,
    `2026-11-23T06:25:36.465331Z 00O section_end:1795415136:prepare_executor\r${E}[0K`,
    `2026-11-23T06:25:36.5Z 01E error: เกิดข้อผิดพลาด`,
    '',
  ].join('\n');

  const { lines, sections } = formatTrace(raw);
  assert.deepEqual(lines, [
    'Running with gitlab-runner 19.3.1 (a16f5092)',
    '▶ Preparing the "kubernetes" executor',
    'Using Kubernetes namespace: gitlab-runner',
    'error: เกิดข้อผิดพลาด',
  ]);
  assert.deepEqual(sections, [
    { name: 'prepare_executor', title: 'Preparing the "kubernetes" executor', startLine: 1, endLine: 2, durationSec: 3, collapsed: false, depth: 0 },
  ]);
});

test('legacy runner: nested + collapsed sections, carriage-return progress, CRLF', () => {
  const raw =
    `section_start:100:build[collapsed=true]\r${E}[0K${E}[0KBuilding\n` +
    'step 1\r\n' +
    `section_start:101:inner\r${E}[0KInner\n` +
    'progress 10%\rprogress 100%\n' +
    `section_end:102:inner\r${E}[0K\n` +
    `section_end:110:build\r${E}[0K\n` +
    'done\n';

  const { lines, sections } = formatTrace(raw);
  assert.deepEqual(lines, ['▶ Building', 'step 1', '▶ Inner', 'progress 100%', 'done']);
  assert.deepEqual(
    sections.map((s) => [s.name, s.startLine, s.endLine, s.durationSec, s.collapsed, s.depth]),
    [
      ['build', 0, 3, 10, true, 0],
      ['inner', 2, 3, 1, false, 1],
    ],
  );
});

test('unclosed section (job still running) extends to the last line', () => {
  const raw = `section_start:1:step_script\r${E}[0KExecuting step_script\n$ make\ncompiling…\n`;
  const { lines, sections } = formatTrace(raw);
  assert.equal(lines.length, 3);
  assert.equal(sections[0].endLine, 2);
  assert.equal(sections[0].durationSec, undefined);
});

test('timestamps option prefixes a local clock time', () => {
  const { lines } = formatTrace('2026-11-23T06:25:33.441833Z 00O hello\n', { timestamps: true });
  assert.match(lines[0], /^\d{2}:\d{2}:\d{2} hello$/);
});

test('empty trace', () => {
  assert.deepEqual(formatTrace(''), { lines: [], sections: [] });
});

test('formatDuration', () => {
  assert.equal(formatDuration(null), '');
  assert.equal(formatDuration(42.4), '42s');
  assert.equal(formatDuration(192), '3m 12s');
  assert.equal(formatDuration(3600 + 120), '1h 2m');
});

test('isExcluded: exact path, namespace prefix, glob', () => {
  assert.ok(isExcluded('example-corp/billing', ['example-corp/billing']));
  assert.ok(isExcluded('example-corp/sandbox/foo', ['example-corp/sandbox']));
  assert.ok(!isExcluded('example-corp/sandbox-2', ['example-corp/sandbox']));
  assert.ok(isExcluded('product/a-legacy', ['product/*-legacy']));
  assert.ok(!isExcluded('product/a-legacy/x', ['product/*-legacyy']));
  assert.ok(!isExcluded('a/b', ['  ']));
});

test('prettyRef shortens merge-request refs only', () => {
  assert.equal(prettyRef('refs/merge-requests/510/head'), '!510');
  assert.equal(prettyRef('refs/merge-requests/7/merge'), '!7');
  assert.equal(prettyRef('main'), 'main');
  assert.equal(prettyRef('feature/refs/merge-requests/1/head'), 'feature/refs/merge-requests/1/head');
});

test('daysUntil handles date-only expiry', () => {
  const now = Date.parse('2026-11-23T00:00:00Z');
  assert.equal(daysUntil('2026-11-30', now), 7);
  assert.equal(daysUntil(null, now), undefined);
  assert.ok((daysUntil('2026-11-01', now) ?? 0) < 0);
});

test('normalizeBaseUrl / projectPathFromWebUrl', () => {
  assert.equal(normalizeBaseUrl('gitlab.example.com/'), 'https://gitlab.example.com');
  assert.equal(normalizeBaseUrl('https://git.example.com/gitlab/api/v4/'), 'https://git.example.com/gitlab');
  assert.equal(
    projectPathFromWebUrl('https://gitlab.example.com/a/b/c/-/jobs/12', 'https://gitlab.example.com'),
    'a/b/c',
  );
  assert.equal(projectPathFromWebUrl('https://other.host/a/-/jobs/1', 'https://gitlab.example.com'), undefined);
});
