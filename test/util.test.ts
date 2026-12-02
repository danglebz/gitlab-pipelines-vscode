// Unit tests for the pure helpers in src/util.ts that have no other test file.
// Expected values are written out by hand from the rule in each JSDoc, not computed the way the code does it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { neutralizeLinks } from '../src/util.ts';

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

test('neutralizeLinks stays fast on long adversarial input', () => {
  // many "[" at the start of a line with no closing "]" must not make the definition rule quadratic
  const input = '[a\n'.repeat(20_000) + ']](' + '[a](b)'.repeat(5_000);
  const started = Date.now();
  const out = neutralizeLinks(input);
  assert.ok(Date.now() - started < 2_000, 'took too long');
  // (not survivesAsLink: the notification detector is itself quadratic on this input)
  assert.equal(out.includes(']('), false);
  assert.equal(out.length, input.length + 1 + 5_000, 'one space for "]](", one for each "[a](b)"');
});
