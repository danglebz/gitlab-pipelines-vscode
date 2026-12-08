// Unit tests for the pure helpers in src/util.ts that have no other test file.
// Expected values are written out by hand from the rule in each JSDoc, not computed the way the code does it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { neutralizeLinks, personName, personWithUsername, pipelineRowText, toMergeRequestSummary, type MergeRequestSummary } from '../src/util.ts';
import type { GlMergeRequest } from '../src/gitlab.ts';

// ---------------------------------------------------------------------------------------------
// neutralizeLinks (F19): server and user text in a notification must not become a `[label](command:…)` link
// ---------------------------------------------------------------------------------------------

/**
 * Link detectors written for the test, independent of the code under test:
 * - the inline link syntax of Markdown, `[label](target)` or `![alt](target)`, as VS Code's notification text parser
 *   and the CommonMark spec read it (the `(` must follow the `]` at once);
 * - an autolink `<scheme:…>`;
 * - a link reference definition `[label]: target` at the start of a line.
 */
const INLINE_LINK = /\]\(/;
const NOTIFICATION_LINK = /\[([^\]]+)\]\(((?:https?:\/\/|command:|file:)[^)\s]+)(?: (["'])(.+?)\3)?\)/i;
const AUTOLINK = /<[a-z][a-z0-9+.-]{1,31}:[^\s<>]*>/i;
const DEFINITION = /^[ \t]{0,3}\[(?:[^\]\\]|\\[\s\S]){0,999}\]:/m;

function survivesAsLink(text: string): string | undefined {
  if (INLINE_LINK.test(text)) return 'inline link';
  if (NOTIFICATION_LINK.test(text)) return 'notification link';
  if (AUTOLINK.test(text)) return 'autolink';
  if (DEFINITION.test(text)) return 'reference definition';
  return undefined;
}

const HOSTILE: string[] = [
  '[Click here](command:workbench.action.reloadWindow)',
  'Pipeline failed: [open the log](command:gitlabPipelines.openJobLog?%5B1%5D)',
  '[x](command:x)',
  '![img](command:x)',
  '[a](<command:x>)',
  '[a]( command:x )',
  '[a](command:x "a title")',
  "[a](command:x 'a title')",
  '[a](https://evil.example.org/login)',
  '[a](file:///etc/passwd)',
  '[[a](command:x)](command:y)',
  '[a](b)[c](d)',
  '[a]((command:x))',
  '[]()',
  '[](command:x)',
  ']](((',
  'a](command:x)',
  '\\[a\\](command:x)',
  'x\n[a](command:x)\ny',
  '<command:workbench.action.reloadWindow>',
  '<https://evil.example.org/>',
  'see <vscode:extension/x.y> now',
  '[a]: command:workbench.action.reloadWindow\n\n[a]',
  '  [a]: command:x',
  '[a\\]b]: command:x',
  'first line\n[ref]: command:x\n[text][ref]',
];

test('neutralizeLinks: the worked examples', () => {
  const cases: Array<[string, string]> = [
    ['[Click here](command:workbench.action.reloadWindow)', '[Click here] (command:workbench.action.reloadWindow)'],
    ['![img](command:x)', '![img] (command:x)'],
    ['[a](b)[c](d)', '[a] (b)[c] (d)'],
    ['a](command:x)', 'a] (command:x)'],
    ['[[a](command:x)](command:y)', '[[a] (command:x)] (command:y)'],
    [']](((', ']] ((('],
    ['<command:workbench.action.reloadWindow>', '< command:workbench.action.reloadWindow>'],
    ['[a]: command:x\n\n[a]', '[a] : command:x\n\n[a]'],
    ['x\n  [a]: command:x', 'x\n  [a] : command:x'],
  ];
  for (const [input, expected] of cases) assert.equal(neutralizeLinks(input), expected, JSON.stringify(input));
});

test('neutralizeLinks: no hostile input survives as a link, in any of the syntaxes', () => {
  for (const input of HOSTILE) {
    // the detectors really see the input as a link (the test would pass vacuously otherwise)
    assert.notEqual(survivesAsLink(input), undefined, `the detector missed ${JSON.stringify(input)}`);
    const out = neutralizeLinks(input);
    assert.equal(survivesAsLink(out), undefined, `${JSON.stringify(input)} -> ${JSON.stringify(out)} still a ${String(survivesAsLink(out))}`);
  }
});

test('neutralizeLinks: ordinary text, including brackets, parentheses and URLs, comes back unchanged', () => {
  for (const text of [
    '',
    'Retry started',
    'Not allowed (HTTP 403): 403 Forbidden',
    'GitLab server error (HTTP 500): boom',
    'Pipeline #12 [main] failed (2 jobs)',
    '[ERROR] build failed',
    'Cannot merge <feature/x> into <main>',
    'array[0] and f(x) and (a)[b]',
    'a [b] (c)',
    'Job "build [1/3]" was cancelled',
    'See https://gitlab.example.com/acme/api/-/jobs/9 for the log',
    'Redirected to sso.example.org — the token is not sent there; SSO or Cloudflare Access may be in the way',
    'Rendez-vous à 10h : réunion [équipe] (salle 3)',
    'line one\nline two\n  indented [note]',
    'mail <jane@example.com> about it',
    'a ]: b and c :[d]',
  ]) {
    assert.equal(neutralizeLinks(text), text, JSON.stringify(text));
  }
});

test('neutralizeLinks is idempotent and only ever inserts spaces', () => {
  for (const input of [...HOSTILE, 'Not allowed (HTTP 403): 403 Forbidden', 'a [b] (c)']) {
    const once = neutralizeLinks(input);
    assert.equal(neutralizeLinks(once), once, `idempotent: ${JSON.stringify(input)}`);
    assert.equal(once.replace(/ /g, ''), input.replace(/ /g, ''), `only spaces were added: ${JSON.stringify(input)}`);
  }
});

// F33: a guard against catastrophic backtracking that does not depend on how busy the machine is. A wall-clock bound
// ("under 2 seconds") fails when the test runs next to other work and passes a quadratic regex on a quiet machine.
// So the test compares the cost of two input sizes. Work that is linear in the input grows with it (8 times the input
// costs about 8 times, measured 8.5 to 9.8). The scan that the 999 character cap on a definition label prevents is
// quadratic (8 times the input costs about 64 times, measured 50 to 71). 30 sits well clear of both.

/** `n` line starts that each open a link reference label that is never closed, then a `](` and `n / 4` inline links. */
const OPEN_LABELS = (n: number): string => '[a\n'.repeat(n) + ']](' + '[a](b)'.repeat(n / 4);
/** The same, with an indent and an escape that swallows the line break, so a label runs on over the lines. */
const ESCAPED_LABELS = (n: number): string => '  [x\\\n'.repeat(n) + ']](' + '[a](b)'.repeat(n / 4);

/**
 * CPU time in microseconds (user + system) of the cheapest of `runs` calls. CPU time does not grow while the process
 * waits for a busy machine, and taking the minimum drops a run that was interrupted anyway.
 */
function cheapestCpuMicros(fn: () => void, runs = 5): number {
  let cheapest = Infinity;
  for (let i = 0; i < runs; i++) {
    const before = process.cpuUsage();
    fn();
    const used = process.cpuUsage(before);
    cheapest = Math.min(cheapest, used.user + used.system);
  }
  return cheapest;
}

test('neutralizeLinks costs about 8 times the work for 8 times the input, on input that invites backtracking', () => {
  for (const [name, build] of [['open labels', OPEN_LABELS], ['escaped labels', ESCAPED_LABELS]] as const) {
    const small = build(2_500);
    const large = build(20_000);
    neutralizeLinks(small); // warm up before anything is measured
    const smallCost = Math.max(cheapestCpuMicros(() => neutralizeLinks(small)), 1);
    const largeCost = cheapestCpuMicros(() => neutralizeLinks(large));
    const ratio = largeCost / smallCost;
    assert.ok(ratio < 30, `${name}: 8 times the input cost ${ratio.toFixed(1)} times the CPU time (linear is about 8, quadratic about 64)`);
  }
});

test('neutralizeLinks still breaks every link in a long adversarial input', () => {
  const input = OPEN_LABELS(20_000);
  const out = neutralizeLinks(input);
  // (not survivesAsLink: the notification detector is itself quadratic on this input)
  assert.equal(out.includes(']('), false);
  assert.equal(out.length, input.length + 1 + 5_000, 'one space for "]](", one for each "[a](b)"');
});

// ---------------------------------------------------------------------------------------------
// pipelineRowText: a merge request pipeline row names its merge request and author (Pipelines view)
// ---------------------------------------------------------------------------------------------

const NOW = Date.parse('2026-12-08T11:10:00Z');
const FOUR_MINUTES_AGO = '2026-12-08T11:06:00Z';
const pipeline = (over: Partial<Parameters<typeof pipelineRowText>[0]> = {}) => ({
  ref: 'refs/merge-requests/583/head',
  name: null,
  iid: 1979,
  source: 'merge_request_event',
  created_at: FOUR_MINUTES_AGO,
  ...over,
});
const MR_583: MergeRequestSummary = {
  iid: 583,
  title: 'refactor(petty-cash): enhance voucher management',
  author: { name: 'Jane Doe', username: 'jane' },
};

test('pipelineRowText: a known merge request reads "!583 <title>", then "<author> · #1979 · 4m ago", without the word MR', () => {
  assert.deepEqual(pipelineRowText(pipeline(), MR_583, NOW), {
    label: '!583 refactor(petty-cash): enhance voucher management',
    description: 'Jane Doe · #1979 · 4m ago',
  });
  for (const ref of ['refs/merge-requests/583/merge', 'refs/merge-requests/583/train']) {
    assert.equal(pipelineRowText(pipeline({ ref }), MR_583, NOW).label, '!583 refactor(petty-cash): enhance voucher management', ref);
  }
});

test('pipelineRowText: without the merge request, a merge request pipeline row stays as it was', () => {
  assert.deepEqual(pipelineRowText(pipeline(), undefined, NOW), { label: '!583', description: '#1979 · MR · 4m ago' });
  // A merge request of another iid is not this one
  assert.deepEqual(pipelineRowText(pipeline(), { ...MR_583, iid: 584 }, NOW), { label: '!583', description: '#1979 · MR · 4m ago' });
  // A title that is only blanks names nothing
  assert.deepEqual(pipelineRowText(pipeline(), { ...MR_583, title: ' \n ' }, NOW), { label: '!583', description: '#1979 · MR · 4m ago' });
});

test('pipelineRowText: a branch pipeline is unchanged, with or without a name and a source', () => {
  assert.deepEqual(pipelineRowText(pipeline({ ref: 'main', source: 'push' }), undefined, NOW), { label: 'main', description: '#1979 · 4m ago' });
  assert.deepEqual(pipelineRowText(pipeline({ ref: 'main', source: 'schedule', name: 'nightly' }), undefined, NOW), {
    label: 'main · nightly',
    description: '#1979 · schedule · 4m ago',
  });
  // A merge request passed for a branch pipeline is ignored
  assert.equal(pipelineRowText(pipeline({ ref: 'main', source: 'push' }), MR_583, NOW).label, 'main');
});

test('pipelineRowText: the author falls back to @username, goes when GitLab sends none, and a name and another source stay', () => {
  assert.equal(pipelineRowText(pipeline(), { ...MR_583, author: { name: ' ', username: 'jane' } }, NOW).description, '@jane · #1979 · 4m ago');
  assert.equal(pipelineRowText(pipeline(), { ...MR_583, author: null }, NOW).description, '#1979 · 4m ago');
  assert.equal(pipelineRowText(pipeline(), { ...MR_583, author: undefined }, NOW).description, '#1979 · 4m ago');
  assert.equal(pipelineRowText(pipeline({ name: 'e2e' }), MR_583, NOW).description, 'e2e · Jane Doe · #1979 · 4m ago');
  assert.equal(pipelineRowText(pipeline({ source: 'api' }), MR_583, NOW).description, 'Jane Doe · #1979 · API · 4m ago');
});

test('pipelineRowText: a title with line breaks or runs of spaces comes out on one line', () => {
  const mr = { ...MR_583, title: '  Fix\r\nthe   build\t ' };
  assert.equal(pipelineRowText(pipeline(), mr, NOW).label, '!583 Fix the build');
});

test('personName and personWithUsername: the display name, with the username in a tooltip, or @username alone', () => {
  assert.equal(personName({ name: 'Jane Doe', username: 'jane' }), 'Jane Doe');
  assert.equal(personName({ name: '  Jane Doe ', username: 'jane' }), 'Jane Doe');
  assert.equal(personName({ name: '', username: 'jane' }), '@jane');
  assert.equal(personWithUsername({ name: 'Jane Doe', username: 'jane' }), 'Jane Doe (@jane)');
  assert.equal(personWithUsername({ name: ' ', username: 'jane' }), '@jane');
});

test('toMergeRequestSummary keeps the iid, the title, and the name and username of the author, and a missing author as null', () => {
  const mr = {
    id: 9583,
    iid: 583,
    project_id: 42,
    title: 'T',
    state: 'opened',
    author: { id: 7, username: 'jane', name: 'Jane Doe', web_url: 'https://gitlab.example.com/jane' },
    source_branch: 'a',
    target_branch: 'main',
    created_at: FOUR_MINUTES_AGO,
    updated_at: FOUR_MINUTES_AGO,
    web_url: 'https://gitlab.example.com/g/p/-/merge_requests/583',
  } satisfies GlMergeRequest;
  assert.deepEqual(toMergeRequestSummary(mr), { iid: 583, title: 'T', author: { name: 'Jane Doe', username: 'jane' } });
  assert.deepEqual(toMergeRequestSummary({ ...mr, author: null as unknown as GlMergeRequest['author'] }), { iid: 583, title: 'T', author: null });
});
