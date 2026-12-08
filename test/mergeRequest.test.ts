// Unit tests for the merge request additions to src/gitlab.ts and for src/mergeRequest.ts.
// The client runs unmodified against test/fakeGitLab.ts (a real node:http server); nothing of the project is mocked.
// Expected values come from the spec (docs/specs/merge-request-view.md §7.2, §7.3), not from the code under test.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { GitLabClient, GitLabError, NOTE_BODY_LIMIT, isAllowedRedirect, type GlMergeRequestDetail, type MergeRequestGroup } from '../src/gitlab.ts';
import {
  dashboardUrl,
  displayState,
  findMergeRequestUrls,
  isMergeRequestUrl,
  loadMergeRequestDetail,
  matchMergeRequestUrl,
  mergeRequestUrlFromUri,
  mergeStatusKey,
  overviewKey,
  quickActionsOf,
  type AccountRef,
  type MergeRequestDisplayState,
  type MergeRequestUrl,
} from '../src/mergeRequest.ts';
import { mergeRequestIidFromRef, prettyRef } from '../src/util.ts';
import { startFakeGitLab, type FakeGitLab, type FakeReply } from './fakeGitLab.ts';

/** Not a real token: only a string to look for. */
const TOKEN = 'not-a-real-secret-value';

async function withFake<T>(fn: (fake: FakeGitLab) => Promise<T>, opts: { basePath?: string } = {}): Promise<T> {
  const fake = await startFakeGitLab(opts);
  try {
    return await fn(fake);
  } finally {
    await fake.close();
  }
}

const clientFor = (fake: FakeGitLab, timeoutMs?: number): GitLabClient => new GitLabClient(fake.baseUrl, TOKEN, timeoutMs);

/** The error a promise rejects with; fails the test when it resolves. */
const rejection = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => assert.fail('expected a rejection'),
    (e: unknown) => e,
  );

test('GitLabError.kind defaults to network without a status and http with one', () => {
  assert.equal(new GitLabError('no connection', undefined).kind, 'network');
  assert.equal(new GitLabError('Not found', 404).kind, 'http');
  // dashboard.ts builds one like this: two arguments, so it keeps compiling and becomes 'http'
  assert.equal(new GitLabError('No token stored for this account — update the token', 401).kind, 'http');
});

test('GitLabError.kind takes an explicit third argument', () => {
  assert.equal(new GitLabError('x', 200, 'notJson').kind, 'notJson');
  assert.equal(new GitLabError('x', 200, 'unreadable').kind, 'unreadable');
  assert.equal(new GitLabError('x', 302, 'redirect').kind, 'redirect');
  assert.equal(new GitLabError('x', undefined, 'http').kind, 'http');
  const e = new GitLabError('boom', 500);
  assert.equal(e.name, 'GitLabError');
  assert.equal(e.status, 500);
  assert.equal(e.message, 'boom');
  assert.ok(e instanceof Error);
});


// ---------------------------------------------------------------------------------------------
// Error kinds of the client (spec §7.3: #json and #send)
// ---------------------------------------------------------------------------------------------

test('a 2xx that is not JSON is kind notJson, with the message and status it had before', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/user`, { body: '<html>sign in</html>', headers: { 'content-type': 'text/html' } });
    const e = await rejection(clientFor(fake).getUser());
    assert.ok(e instanceof GitLabError);
    assert.equal(e.kind, 'notJson');
    assert.equal(e.status, 200);
    assert.equal(e.message, 'Expected JSON but got text/html — the URL may not be GitLab, or SSO / Cloudflare Access is in the way');
  });
});

test('a 2xx with no content type is kind notJson and says so', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/user`, {});
    const e = await rejection(clientFor(fake).getUser());
    assert.ok(e instanceof GitLabError);
    assert.equal(e.kind, 'notJson');
    assert.match(e.message, /^Expected JSON but got no content type — /);
  });
});

test('a JSON content type with a body that does not parse is kind unreadable, not a raw SyntaxError', async () => {
  for (const body of ['{not json', '', '{"a":', '<html>']) {
    await withFake(async (fake) => {
      fake.route('GET', `${fake.apiPath}/user`, { body, headers: { 'content-type': 'application/json' } });
      const e = await rejection(clientFor(fake).getUser());
      assert.ok(e instanceof GitLabError, `body ${JSON.stringify(body)}: a GitLabError, got ${String(e)}`);
      assert.equal(e.kind, 'unreadable');
      assert.equal(e.status, 200);
      assert.equal(e.message, 'GitLab sent a response that could not be read');
    });
  }
});

test('an HTTP error status is kind http, message and status unchanged', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/user`, { status: 401, json: { message: '401 Unauthorized' } });
    const e = await rejection(clientFor(fake).getUser());
    assert.ok(e instanceof GitLabError);
    assert.equal(e.kind, 'http');
    assert.equal(e.status, 401);
    assert.equal(e.message, 'Token is invalid or expired (HTTP 401): 401 Unauthorized');
  });
});

test('a refused connection is kind network with no status', async () => {
  const closedUrl = await withFake(async (fake) => fake.baseUrl); // the server is closed again when this returns
  const e = await rejection(new GitLabClient(closedUrl, TOKEN).getUser());
  assert.ok(e instanceof GitLabError);
  assert.equal(e.kind, 'network');
  assert.equal(e.status, undefined);
  assert.match(e.message, /refused the connection/);
});

test('a body that stalls after the headers is kind network, not unreadable', async () => {
  // Headers promise 100 bytes, 5 arrive, then nothing: the client's own timeout ends the body read.
  const server: Server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100' });
    res.write('{"id"');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const { port } = server.address() as AddressInfo;
    const e = await rejection(new GitLabClient(`http://127.0.0.1:${port}`, TOKEN, 300).getUser());
    assert.ok(e instanceof GitLabError, String(e));
    assert.equal(e.kind, 'network');
    assert.equal(e.status, undefined);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

// ---------------------------------------------------------------------------------------------
// GitLabClient.getMergeRequest (spec §7.2: projects/<p>/merge_requests/<iid>?render_html=true&with_merge_status_recheck=true)
// ---------------------------------------------------------------------------------------------

const JANE = { id: 11, username: 'jane', name: 'Jane Doe', web_url: 'https://gitlab.example.com/jane' };

/** A merge request as GitLab sends it, with only what the types require. */
const mrBody = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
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
  web_url: 'https://gitlab.example.com/acme/sub/api/-/merge_requests/510',
  ...over,
});

/** "GET /path?a=1&b=2" per request, query keys sorted so the comparison does not depend on parameter order. */
const describeRequests = (fake: FakeGitLab): string[] =>
  fake.requests.map((r) => {
    const query = [...r.query].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `${r.method} ${r.path}${query.length ? `?${new URLSearchParams(query).toString()}` : ''}`;
  });

test('getMergeRequest asks for render_html and a merge status recheck with a numeric project id, as one GET with the token', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/projects/42/merge_requests/510`, { json: mrBody({ title_html: 'Fix <em>retry</em>' }) });
    const got = await clientFor(fake).getMergeRequest(42, 510);
    assert.equal(got.iid, 510);
    assert.equal(got.title_html, 'Fix <em>retry</em>');
    assert.deepEqual(describeRequests(fake), ['GET /api/v4/projects/42/merge_requests/510?render_html=true&with_merge_status_recheck=true']);
    assert.equal(fake.requests[0].headers['private-token'], TOKEN);
  });
});

test('getMergeRequest sends exactly two query parameters, both the string true, and no body (F37: unchecked must not stick)', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/projects/42/merge_requests/510`, { json: mrBody({ detailed_merge_status: 'mergeable' }) });
    const got = await clientFor(fake).getMergeRequest(42, 510);
    assert.equal(got.detailed_merge_status, 'mergeable');
    assert.equal(fake.requests.length, 1);
    assert.equal(fake.requests[0].method, 'GET');
    const query = [...fake.requests[0].query].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    assert.deepEqual(query, [
      ['render_html', 'true'],
      ['with_merge_status_recheck', 'true'],
    ]);
  });
});

test('getMergeRequest encodes a project path as one path segment', async () => {
  await withFake(async (fake) => {
    fake.route('GET', /.*/, { json: mrBody() });
    await clientFor(fake).getMergeRequest('acme/sub/api', 510);
    await clientFor(fake).getMergeRequest('acme/my project.v2', 3);
    await clientFor(fake).getMergeRequest('acme/ä?#%', 4);
    assert.deepEqual(
      fake.requests.map((r) => r.path),
      [
        '/api/v4/projects/acme%2Fsub%2Fapi/merge_requests/510',
        '/api/v4/projects/acme%2Fmy%20project.v2/merge_requests/3',
        '/api/v4/projects/acme%2F%C3%A4%3F%23%25/merge_requests/4',
      ],
    );
  });
});

test('getMergeRequest on a sub-path install keeps the base path before /api/v4', async () => {
  await withFake(
    async (fake) => {
      fake.route('GET', /.*/, { json: mrBody() });
      await clientFor(fake).getMergeRequest('acme/api', 7);
      assert.deepEqual(describeRequests(fake), ['GET /gitlab/api/v4/projects/acme%2Fapi/merge_requests/7?render_html=true&with_merge_status_recheck=true']);
    },
    { basePath: '/gitlab' },
  );
});

test('getMergeRequest throws before any request when the iid is not a positive safe integer', async () => {
  await withFake(async (fake) => {
    fake.route('GET', /.*/, { json: mrBody() });
    const client = clientFor(fake);
    for (const iid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(client.getMergeRequest('acme/api', iid), `iid ${iid}`);
    }
    assert.deepEqual(fake.requests, [], 'nothing reached the server');
    // the largest safe integer is fine
    await client.getMergeRequest('acme/api', Number.MAX_SAFE_INTEGER);
    assert.equal(fake.requests.length, 1);
  });
});

test('getMergeRequest throws before any request when the project is empty or not a positive safe integer id', async () => {
  await withFake(async (fake) => {
    fake.route('GET', /.*/, { json: mrBody() });
    const client = clientFor(fake);
    for (const project of ['', '   ', 0, -5, 2.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(client.getMergeRequest(project, 1), `project ${String(project)}`);
    }
    assert.deepEqual(fake.requests, [], 'nothing reached the server');
  });
});

test('getMergeRequest failures reject with the GitLabError of the request', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/projects/42/merge_requests/510`, { status: 404, json: { message: '404 Not found' } });
    const e = await rejection(clientFor(fake).getMergeRequest(42, 510));
    assert.ok(e instanceof GitLabError);
    assert.equal(e.status, 404);
    assert.equal(e.kind, 'http');
    assert.equal(e.message, 'Not found (HTTP 404): 404 Not found');
  });
});

test('getMergeRequest with a JSON body that does not parse is kind unreadable', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/projects/42/merge_requests/510`, { body: '{not json', headers: { 'content-type': 'application/json' } });
    const e = await rejection(clientFor(fake).getMergeRequest(42, 510));
    assert.ok(e instanceof GitLabError);
    assert.equal(e.kind, 'unreadable');
    assert.equal(e.message, 'GitLab sent a response that could not be read');
  });
});

// ---------------------------------------------------------------------------------------------
// URL matching (spec §7.3 "URL matching rules", review focus RF-1)
// ---------------------------------------------------------------------------------------------

const BASE = 'https://gitlab.example.com';
const MR_URL = `${BASE}/acme/sub/api/-/merge_requests/510`;
const ONE: AccountRef[] = [{ id: 'acc-1', baseUrl: BASE }];

test('isMergeRequestUrl accepts a merge request URL with or without a suffix, whatever the host', () => {
  for (const input of [
    'https://gitlab.example.com/acme/api/-/merge_requests/1',
    MR_URL,
    `${MR_URL}/diffs`,
    `${MR_URL}/`,
    `${MR_URL}?tab=pipelines`,
    `${MR_URL}#note_12`,
    `${MR_URL}/diffs?tab=x&y=1#note_12`,
    `  ${MR_URL}  `,
    'http://gitlab.example.com/acme/api/-/merge_requests/1',
    'https://other.example.com/acme/api/-/merge_requests/1', // validation does not know the accounts
    'https://gitlab.example.com/gitlab/acme/api/-/merge_requests/1', // a sub-path install looks like a longer project path
    'HTTPS://GITLAB.EXAMPLE.COM/acme/api/-/merge_requests/1',
  ]) {
    assert.equal(isMergeRequestUrl(input), true, JSON.stringify(input));
  }
});

test('isMergeRequestUrl rejects anything else', () => {
  for (const input of [
    '',
    '   ',
    'not a url',
    'gitlab.example.com/acme/api/-/merge_requests/1', // no scheme
    '//gitlab.example.com/acme/api/-/merge_requests/1',
    'https://gitlab.example.com',
    'https://gitlab.example.com/',
    'https://gitlab.example.com/acme/api',
    'https://gitlab.example.com/acme/api/-/issues/1',
    'https://gitlab.example.com/acme/api/-/merge_requests',
    'https://gitlab.example.com/acme/api/-/merge_requests/',
    'https://gitlab.example.com/acme/api/-/merge_requests/abc',
    'https://gitlab.example.com/acme/api/-/merge_requests/510abc',
    'https://gitlab.example.com/acme/api/-/merge_requests/-1',
    'https://gitlab.example.com/acme/api/-/merge_requests/0',
    'https://gitlab.example.com/acme/api/-/merge_requests/99999999999999999999', // not a safe integer
    'https://gitlab.example.com/acme/api/merge_requests/510', // no /-/
    'https://gitlab.example.com/-/merge_requests/510', // no project
    'ftp://gitlab.example.com/acme/api/-/merge_requests/1',
    'javascript:alert(1)',
    'file:///acme/api/-/merge_requests/1',
    'https://gitlab.example.com@evil.example/acme/api/-/merge_requests/1', // userinfo
    'https://user:pass@gitlab.example.com/acme/api/-/merge_requests/1',
  ]) {
    assert.equal(isMergeRequestUrl(input), false, JSON.stringify(input));
  }
});

/** The URLs findMergeRequestUrls reports, each with the text at its range, so the indexes are checked too. */
function linksIn(line: string, accounts: readonly AccountRef[]): Array<{ url: string; at: string }> {
  return findMergeRequestUrls(line, accounts).map(({ start, length, url }) => ({ url, at: line.slice(start, start + length) }));
}

test('findMergeRequestUrls finds a merge request URL of an instance with an account, at its exact place in the line', () => {
  const line = `View merge request at ${MR_URL}`;
  assert.deepEqual(findMergeRequestUrls(line, ONE), [{ start: 'View merge request at '.length, length: MR_URL.length, url: MR_URL }]);
});

test('findMergeRequestUrls leaves out the punctuation and brackets around a URL, and keeps its suffix, query and fragment', () => {
  const cases: Array<[string, string]> = [
    [`See ${MR_URL}.`, MR_URL],
    [`(${MR_URL}),`, MR_URL],
    [`[!510](${MR_URL})`, MR_URL],
    [`<${MR_URL}>`, MR_URL],
    [`"${MR_URL}"`, MR_URL],
    [`'${MR_URL}'`, MR_URL],
    [`\`${MR_URL}\``, MR_URL],
    [`${MR_URL}/diffs;`, `${MR_URL}/diffs`],
    [`${MR_URL}?tab=pipelines!`, `${MR_URL}?tab=pipelines`],
    [`${MR_URL}#note_42:`, `${MR_URL}#note_42`],
  ];
  for (const [line, url] of cases) {
    assert.deepEqual(linksIn(line, ONE), [{ url, at: url }], line);
  }
});

test('findMergeRequestUrls finds every merge request URL on a line, and only those', () => {
  const other = `${BASE}/acme/web/-/merge_requests/7`;
  const line = `${MR_URL} and ${other}, not ${BASE}/acme/web/-/pipelines/9 or ${BASE}/acme/web/-/merge_requests/new`;
  assert.deepEqual(linksIn(line, ONE), [
    { url: MR_URL, at: MR_URL },
    { url: other, at: other },
  ]);
});

test('findMergeRequestUrls leaves out a URL that no account can open, so the terminal keeps its own link', () => {
  for (const line of [
    'https://git.example.org/acme/api/-/merge_requests/510',
    'https://gitlab.example.com.evil.example/acme/api/-/merge_requests/510',
    'https://user@gitlab.example.com/acme/api/-/merge_requests/510',
    'http://gitlab.example.com/acme/api/-/merge_requests/510',
    'https://gitlab.example.com:8443/acme/api/-/merge_requests/510',
    'gitlab.example.com/acme/api/-/merge_requests/510',
    'ftp://gitlab.example.com/acme/api/-/merge_requests/510',
    'https://gitlab.example.com/acme/api/-/merge_requests/0',
  ]) {
    assert.deepEqual(findMergeRequestUrls(line, ONE), [], line);
  }
  assert.deepEqual(findMergeRequestUrls(`${MR_URL}`, []), [], 'no accounts at all');
});

test('findMergeRequestUrls matches an instance installed under a sub-path only below that path', () => {
  const sub: AccountRef[] = [{ id: 'acc-sub', baseUrl: 'https://example.com/gitlab' }];
  const url = 'https://example.com/gitlab/acme/api/-/merge_requests/3';
  assert.deepEqual(linksIn(`open ${url}`, sub), [{ url, at: url }]);
  assert.deepEqual(findMergeRequestUrls('https://example.com/acme/api/-/merge_requests/3', sub), []);
});

test('matchMergeRequestUrl matches the account by base URL and returns the project path and iid', () => {
  const accounts: AccountRef[] = [
    { id: 'acc-1', baseUrl: BASE },
    { id: 'acc-2', baseUrl: 'https://git.example.org' },
  ];
  assert.deepEqual(matchMergeRequestUrl(MR_URL, accounts), {
    iid: 510,
    host: 'gitlab.example.com',
    candidates: [{ accountId: 'acc-1', projectPath: 'acme/sub/api' }],
  });
});

test('matchMergeRequestUrl: suffixes, query, fragment, spaces, upper-case host and the default port open the same merge request', () => {
  const expected: MergeRequestUrl = { iid: 510, host: 'gitlab.example.com', candidates: [{ accountId: 'acc-1', projectPath: 'acme/sub/api' }] };
  for (const input of [
    MR_URL,
    `${MR_URL}/diffs`,
    `${MR_URL}/commits`,
    `${MR_URL}/pipelines`,
    `${MR_URL}/`,
    `${MR_URL}?tab=pipelines`,
    `${MR_URL}#note_12`,
    `${MR_URL}/diffs?tab=x&y=1#note_12`,
    `  ${MR_URL}  `,
    `\t${MR_URL}\n`,
    'https://GITLAB.EXAMPLE.COM/acme/sub/api/-/merge_requests/510',
    'https://gitlab.example.com:443/acme/sub/api/-/merge_requests/510',
  ]) {
    assert.deepEqual(matchMergeRequestUrl(input, ONE), expected, JSON.stringify(input));
  }
  // The account's own base URL may be written in any equivalent way.
  for (const baseUrl of ['https://gitlab.example.com/', 'HTTPS://GITLAB.EXAMPLE.COM', 'https://gitlab.example.com/api/v4', 'gitlab.example.com', ' https://gitlab.example.com ']) {
    assert.deepEqual(matchMergeRequestUrl(MR_URL, [{ id: 'acc-1', baseUrl }]), expected, `account base ${baseUrl}`);
  }
});

test('matchMergeRequestUrl: accounts on the same base URL are all candidates, in the order given', () => {
  const match = matchMergeRequestUrl(MR_URL, [
    { id: 'b', baseUrl: BASE },
    { id: 'other', baseUrl: 'https://git.example.org' },
    { id: 'a', baseUrl: `${BASE}/` },
  ]);
  assert.deepEqual(match?.candidates, [
    { accountId: 'b', projectPath: 'acme/sub/api' },
    { accountId: 'a', projectPath: 'acme/sub/api' },
  ]);
});

test('matchMergeRequestUrl: an instance with no account has no candidates and names the host', () => {
  assert.deepEqual(matchMergeRequestUrl('https://git.example.org/acme/api/-/merge_requests/3', ONE), { iid: 3, host: 'git.example.org', candidates: [] });
  assert.deepEqual(matchMergeRequestUrl(MR_URL, []), { iid: 510, host: 'gitlab.example.com', candidates: [] });
});

test('matchMergeRequestUrl: http versus https, another port, a lookalike host and a path trick never match the account', () => {
  const noAccount = (input: string, host: string): void => {
    assert.deepEqual(matchMergeRequestUrl(input, ONE), { iid: 1, host, candidates: [] }, input);
  };
  noAccount('http://gitlab.example.com/acme/api/-/merge_requests/1', 'gitlab.example.com');
  noAccount('https://gitlab.example.com:8443/acme/api/-/merge_requests/1', 'gitlab.example.com:8443');
  noAccount('https://gitlab.example.com.evil.example/acme/api/-/merge_requests/1', 'gitlab.example.com.evil.example');
  noAccount('https://evilgitlab.example.com/acme/api/-/merge_requests/1', 'evilgitlab.example.com');
  noAccount('https://example.com/gitlab.example.com/acme/api/-/merge_requests/1', 'example.com');
  // a whole URL in the path has an empty segment (`https:` then nothing), so it is not a merge request URL at all
  assert.equal(matchMergeRequestUrl('https://gitlab.example.com.evil.example/https://gitlab.example.com/acme/api/-/merge_requests/1', ONE), undefined);
  // The account's own scheme and port count as well.
  assert.deepEqual(matchMergeRequestUrl(MR_URL, [{ id: 'http', baseUrl: 'http://gitlab.example.com' }])?.candidates, []);
  assert.deepEqual(matchMergeRequestUrl(MR_URL, [{ id: 'port', baseUrl: 'https://gitlab.example.com:8443' }])?.candidates, []);
  assert.deepEqual(matchMergeRequestUrl('https://gitlab.example.com:8443/acme/api/-/merge_requests/1', [{ id: 'port', baseUrl: 'https://gitlab.example.com:8443' }])?.candidates, [
    { accountId: 'port', projectPath: 'acme/api' },
  ]);
  // A base URL that is only a prefix of the host is not the same instance.
  assert.deepEqual(matchMergeRequestUrl('https://gitlab.example.com.evil.example/acme/api/-/merge_requests/1', [{ id: 'a', baseUrl: 'https://gitlab.example.com' }])?.candidates, []);
});

test('matchMergeRequestUrl rejects userinfo, other schemes and input that does not parse', () => {
  for (const input of [
    'https://gitlab.example.com@evil.example/acme/api/-/merge_requests/1',
    'https://user:pass@gitlab.example.com/acme/api/-/merge_requests/1',
    'https://gitlab.example.com:443@evil.example/acme/api/-/merge_requests/1',
    'https://gitlab.example.com:pw@gitlab.example.com/acme/api/-/merge_requests/1',
    'ftp://gitlab.example.com/acme/api/-/merge_requests/1',
    'javascript:alert(1)',
    'file:///acme/api/-/merge_requests/1',
    'gitlab.example.com/acme/api/-/merge_requests/1',
    '//gitlab.example.com/acme/api/-/merge_requests/1',
    '',
    '   ',
    'not a url',
    `${BASE}/acme/api/-/issues/1`,
    `${BASE}/acme/api/-/merge_requests/abc`,
    BASE,
  ]) {
    assert.equal(matchMergeRequestUrl(input, ONE), undefined, JSON.stringify(input));
  }
});

test('matchMergeRequestUrl: a sub-path install matches by its base URL and the longest base URL wins', () => {
  const subPath = 'https://gitlab.example.com/gitlab/acme/api/-/merge_requests/7';
  assert.deepEqual(matchMergeRequestUrl(subPath, [{ id: 'sub', baseUrl: `${BASE}/gitlab` }]), {
    iid: 7,
    host: 'gitlab.example.com',
    candidates: [{ accountId: 'sub', projectPath: 'acme/api' }],
  });
  const both: AccountRef[] = [
    { id: 'root', baseUrl: BASE },
    { id: 'sub', baseUrl: `${BASE}/gitlab` },
    { id: 'sub2', baseUrl: `${BASE}/gitlab/` },
  ];
  assert.deepEqual(matchMergeRequestUrl(subPath, both)?.candidates, [
    { accountId: 'sub', projectPath: 'acme/api' },
    { accountId: 'sub2', projectPath: 'acme/api' },
  ]);
  assert.deepEqual(matchMergeRequestUrl('https://gitlab.example.com/acme/api/-/merge_requests/7', both)?.candidates, [{ accountId: 'root', projectPath: 'acme/api' }]);
  // "/gitlabx" is not under "/gitlab"
  assert.deepEqual(matchMergeRequestUrl('https://gitlab.example.com/gitlabx/acme/-/merge_requests/7', [{ id: 'sub', baseUrl: `${BASE}/gitlab` }])?.candidates, []);
});

test('matchMergeRequestUrl: when the longest base URL leaves no project path, the shorter one is used', () => {
  // /gitlab/-/merge_requests/7 is project "gitlab" on the root install, and nothing on the sub-path install.
  const accounts: AccountRef[] = [
    { id: 'root', baseUrl: BASE },
    { id: 'sub', baseUrl: `${BASE}/gitlab` },
  ];
  assert.deepEqual(matchMergeRequestUrl('https://gitlab.example.com/gitlab/-/merge_requests/7', accounts)?.candidates, [{ accountId: 'root', projectPath: 'gitlab' }]);
});

test('matchMergeRequestUrl: the project path is percent-decoded once; a broken escape, an empty or dot segment or no project is not a merge request URL', () => {
  const path = (input: string): string | undefined => matchMergeRequestUrl(input, ONE)?.candidates[0]?.projectPath;
  assert.equal(path(`${BASE}/acme/%61pi/-/merge_requests/1`), 'acme/api', 'decoded once');
  assert.equal(path(`${BASE}/acme/%2561pi/-/merge_requests/1`), 'acme/%61pi', 'not decoded twice');
  assert.equal(path(`${BASE}/acme%2Fapi/-/merge_requests/1`), 'acme/api', 'an encoded slash is a slash in the path');
  assert.equal(path(`${BASE}/acme/my.proj-1/-/merge_requests/3`), 'acme/my.proj-1');
  assert.equal(path(`${BASE}/acme/%C3%A4/-/merge_requests/3`), 'acme/ä');
  for (const input of [
    `${BASE}/acme/%E0%A4%A/-/merge_requests/1`,
    `${BASE}/acme//api/-/merge_requests/1`,
    `${BASE}/acme/api//-/merge_requests/1`,
    `${BASE}//acme/api/-/merge_requests/1`,
    `${BASE}/acme%2F%2Fapi/-/merge_requests/1`, // an empty segment once decoded
    `${BASE}/acme%2F..%2Fapi/-/merge_requests/1`, // a dot segment once decoded
    `${BASE}/acme/%2E%2E/-/merge_requests/1`, // the URL parser resolves this to /-/merge_requests/1: no project
    `${BASE}/-/merge_requests/1`,
    `${BASE}//-/merge_requests/1`,
  ]) {
    assert.equal(matchMergeRequestUrl(input, ONE), undefined, input);
    assert.equal(isMergeRequestUrl(input), false, `isMergeRequestUrl ${input}`);
  }
});

test('matchMergeRequestUrl: the iid must be a positive safe integer', () => {
  assert.equal(matchMergeRequestUrl(`${BASE}/acme/api/-/merge_requests/0`, ONE), undefined);
  assert.equal(matchMergeRequestUrl(`${BASE}/acme/api/-/merge_requests/9007199254740993`, ONE), undefined);
  assert.equal(matchMergeRequestUrl(`${BASE}/acme/api/-/merge_requests/9007199254740991`, ONE)?.iid, Number.MAX_SAFE_INTEGER);
});

test('matchMergeRequestUrl skips an account whose base URL is unusable instead of throwing', () => {
  const match = matchMergeRequestUrl(MR_URL, [
    { id: 'broken', baseUrl: 'http://' },
    { id: 'empty', baseUrl: '' },
    { id: 'acc-1', baseUrl: BASE },
  ]);
  assert.deepEqual(match?.candidates, [{ accountId: 'acc-1', projectPath: 'acme/sub/api' }]);
});

test('matchMergeRequestUrl does not mutate or depend on the order of unrelated accounts', () => {
  const accounts: readonly AccountRef[] = Object.freeze([
    { id: 'x', baseUrl: 'https://git.example.org' },
    { id: 'acc-1', baseUrl: BASE },
  ]);
  assert.deepEqual(matchMergeRequestUrl(MR_URL, accounts)?.candidates, [{ accountId: 'acc-1', projectPath: 'acme/sub/api' }]);
});

// ---------------------------------------------------------------------------------------------
// loadMergeRequestDetail: the merge request, its project path and its pipeline (spec §7.3)
// ---------------------------------------------------------------------------------------------

const PIPELINE = {
  id: 5001,
  iid: 1234,
  project_id: 99,
  sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
  ref: 'refs/merge-requests/510/head',
  status: 'failed',
  created_at: '2026-12-02T09:20:00Z',
  updated_at: '2026-12-02T09:30:40Z',
  web_url: 'https://gitlab.example.com/acme/sub/api-fork/-/pipelines/5001',
};
const OLD_PIPELINE = { ...PIPELINE, id: 4000, iid: 1100, status: 'success' };

/** Serves a merge request under the numeric id 42 and under the path, with a web_url on the fake itself. */
function serveMr(fake: FakeGitLab, over: Record<string, unknown> = {}): void {
  const json = mrBody({ web_url: `${fake.baseUrl}/acme/sub/api/-/merge_requests/510`, references: { short: '!510', relative: '!510', full: 'acme/sub/api!510' }, ...over });
  fake.route('GET', `${fake.apiPath}/projects/42/merge_requests/510`, { json });
  fake.route('GET', `${fake.apiPath}/projects/acme%2Fsub%2Fapi/merge_requests/510`, { json });
}

const BOB = { id: 12, username: 'bob', name: 'Bob Roe', web_url: 'https://gitlab.example.com/bob' };

const commitOf = (n: number): Record<string, unknown> => ({
  id: `${String(n).padStart(2, '0')}f0e1d2c3b4a5968778695a4b3c2d1e0f9a8b7c6d`,
  short_id: `${String(n).padStart(2, '0')}f0e1d2`,
  title: `Commit number ${n}`,
  author_name: 'Jane Doe',
  authored_date: '2026-12-02T09:00:00Z',
  created_at: '2026-12-02T09:00:05Z',
  web_url: `https://gitlab.example.com/acme/sub/api/-/commit/${n}`,
});
const COMMITS = [commitOf(3), commitOf(2), commitOf(1)] as Array<{ short_id: string; title: string }>;

const jobOf = (id: number, name: string, stage: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  name,
  stage,
  status: 'success',
  ref: 'refs/merge-requests/510/head',
  allow_failure: false,
  duration: 12.5,
  queued_duration: 0.4,
  created_at: '2026-12-02T09:20:00Z',
  started_at: '2026-12-02T09:20:05Z',
  finished_at: '2026-12-02T09:20:20Z',
  web_url: `https://gitlab.example.com/acme/sub/api-fork/-/jobs/${id}`,
  pipeline: { id: 5001, project_id: 99, ref: 'refs/merge-requests/510/head', status: 'failed' },
  ...over,
});
const JOBS = [jobOf(7001, 'lint', 'test'), jobOf(7002, 'unit', 'test'), jobOf(7003, 'build', 'build')];

/** A note as the notes API sends it, newest first in the fixture below. */
const noteOf = (id: number, body: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  body,
  author: BOB,
  created_at: `2026-12-02T09:${String(10 + (id % 50)).padStart(2, '0')}:00Z`,
  system: false,
  ...over,
});
/** Newest first, as the loader asks for them: two comments around a system note. */
const NOTES = [noteOf(903, 'Looks good to me'), noteOf(902, 'added 1 commit', { system: true }), noteOf(901, 'Why the retry?')];

/**
 * Serves what the loader asks for after the merge request: commits, approvals and notes under the merge request's path
 * (`<project>` as it appears on the wire), and the jobs of PIPELINE in its own project 99. Pass a reply to override one.
 */
function serveRest(
  fake: FakeGitLab,
  project: string,
  over: { commits?: FakeReply; approvals?: FakeReply; jobs?: FakeReply; notes?: FakeReply } = {},
): void {
  const base = `${fake.apiPath}/projects/${project}/merge_requests/510`;
  fake.route('GET', `${base}/commits`, over.commits ?? { json: COMMITS });
  fake.route('GET', `${base}/approvals`, over.approvals ?? { json: { approved: true, approved_by: [{ user: BOB }] } });
  fake.route('GET', `${base}/notes`, over.notes ?? { json: NOTES });
  fake.route('GET', `${fake.apiPath}/projects/99/pipelines/5001/jobs`, over.jobs ?? { json: JOBS });
}

test('loadMergeRequestDetail returns the merge request with its project path, head pipeline, jobs, commits and approvals', async () => {
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: PIPELINE, description: 'Why', description_html: '<p>Why</p>' });
    serveRest(fake, 'acme%2Fsub%2Fapi');
    const before = Date.now();
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 'acme/sub/api', iid: 510 });
    const after = Date.now();

    assert.equal(loaded.mr.iid, 510);
    assert.equal(loaded.mr.description_html, '<p>Why</p>');
    assert.equal(loaded.projectPath, 'acme/sub/api');
    assert.deepEqual(loaded.pipeline, PIPELINE);
    assert.ok(loaded.fetchedAt >= before && loaded.fetchedAt <= after, 'fetchedAt is the time of the load');
    assert.deepEqual(
      loaded.jobs.map((j) => [j.id, j.name, j.stage]),
      [
        [7001, 'lint', 'test'],
        [7002, 'unit', 'test'],
        [7003, 'build', 'build'],
      ],
    );
    assert.deepEqual(loaded.commits.map((c) => [c.short_id, c.title]), COMMITS.map((c) => [c.short_id, c.title]));
    assert.equal(loaded.moreCommits, false);
    assert.deepEqual(loaded.approvedBy, [BOB]);
    assert.equal(loaded.commitsError, undefined);
    assert.equal(loaded.jobsError, undefined);
    assert.equal('commitsError' in loaded || 'jobsError' in loaded, false, 'no error fields when nothing failed');
  });
});

test("loadMergeRequestDetail: the approval state of the token's user comes from the approvals, and is undefined when GitLab does not say", async () => {
  const cases: Array<[string, FakeReply, boolean | undefined, boolean | undefined]> = [
    ['approved', { json: { approved_by: [{ user: BOB }], user_has_approved: true, user_can_approve: false } }, true, false],
    ['can approve', { json: { approved_by: [], user_has_approved: false, user_can_approve: true } }, false, true],
    ['an older instance', { json: { approved_by: [] } }, undefined, undefined],
    ['not booleans', { json: { approved_by: [], user_has_approved: 'yes', user_can_approve: 1 } }, undefined, undefined],
    ['approvals fail', { status: 404, json: { message: '404 Not found' } }, undefined, undefined],
  ];
  for (const [name, approvals, hasApproved, canApprove] of cases) {
    await withFake(async (fake) => {
      serveMr(fake, {});
      serveRest(fake, 'acme%2Fsub%2Fapi', { approvals });
      const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 'acme/sub/api', iid: 510 });
      assert.equal(loaded.userHasApproved, hasApproved, `${name}: userHasApproved`);
      assert.equal(loaded.userCanApprove, canApprove, `${name}: userCanApprove`);
      assert.equal('userHasApproved' in loaded, hasApproved !== undefined, `${name}: no field when unknown`);
    });
  }
});

test('loadMergeRequestDetail takes a project id as well as a path', async () => {
  await withFake(async (fake) => {
    serveMr(fake);
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.equal(loaded.projectPath, 'acme/sub/api', 'the path comes from the merge request, not from the id');
    assert.equal(fake.requests[0].path, '/api/v4/projects/42/merge_requests/510');
  });
});

test('loadMergeRequestDetail: the pipeline is head_pipeline, else the older pipeline field, else undefined', async () => {
  const cases: Array<{ name: string; over: Record<string, unknown>; expected: unknown }> = [
    { name: 'head_pipeline wins over pipeline', over: { head_pipeline: PIPELINE, pipeline: OLD_PIPELINE }, expected: PIPELINE },
    { name: 'pipeline when head_pipeline is null', over: { head_pipeline: null, pipeline: OLD_PIPELINE }, expected: OLD_PIPELINE },
    { name: 'pipeline when head_pipeline is missing', over: { pipeline: OLD_PIPELINE }, expected: OLD_PIPELINE },
    { name: 'neither', over: { head_pipeline: null, pipeline: null }, expected: undefined },
    { name: 'neither field present', over: {}, expected: undefined },
  ];
  for (const c of cases) {
    await withFake(async (fake) => {
      serveMr(fake, c.over);
      const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
      assert.deepEqual(loaded.pipeline, c.expected, c.name);
    });
  }
});

test('loadMergeRequestDetail: projectPath comes from web_url on the account\'s instance', async () => {
  await withFake(async (fake) => {
    serveMr(fake);
    assert.equal((await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 })).projectPath, 'acme/sub/api');
  });
  // a sub-path install: the sub-path is not part of the project path
  await withFake(
    async (fake) => {
      serveMr(fake);
      const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 'acme/sub/api', iid: 510 });
      assert.equal(loaded.projectPath, 'acme/sub/api');
      assert.equal(fake.requests[0].path, '/gitlab/api/v4/projects/acme%2Fsub%2Fapi/merge_requests/510');
    },
    { basePath: '/gitlab' },
  );
});

test('loadMergeRequestDetail: projectPath falls back to references.full minus the !iid, then to the path asked for', async () => {
  await withFake(async (fake) => {
    serveMr(fake, { web_url: 'https://elsewhere.example.org/other/-/merge_requests/510' });
    assert.equal((await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 })).projectPath, 'acme/sub/api');
  });
  await withFake(async (fake) => {
    serveMr(fake, { web_url: 'https://elsewhere.example.org/other/-/merge_requests/510', references: undefined });
    const byPath = await loadMergeRequestDetail(clientFor(fake), { project: 'acme/sub/api', iid: 510 });
    assert.equal(byPath.projectPath, 'acme/sub/api', 'the path the caller asked for');
    const byId = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.equal(byId.projectPath, '', 'no path known: empty, never the numeric id');
  });
  await withFake(async (fake) => {
    // a web_url with no /-/ cannot give a path; a references.full without "!<digits>" is not trusted
    serveMr(fake, { web_url: `${fake.baseUrl}/acme/sub/api`, references: { short: '!510', relative: '!510', full: 'acme/sub/api' } });
    fake.route('GET', `${fake.apiPath}/projects/x%2Fy/merge_requests/510`, { json: mrBody({ web_url: `${fake.baseUrl}/acme/sub/api`, references: { short: '!510', relative: '!510', full: 'acme/sub/api' } }) });
    assert.equal((await loadMergeRequestDetail(clientFor(fake), { project: 'x/y', iid: 510 })).projectPath, 'x/y');
  });
});

test('loadMergeRequestDetail rejects with the GitLabError when the merge request request fails, after one request', async () => {
  for (const reply of [
    { status: 404, json: { message: '404 Not found' } },
    { status: 401, json: { message: '401 Unauthorized' } },
    { status: 500, json: { message: 'boom' } },
  ]) {
    await withFake(async (fake) => {
      fake.route('GET', `${fake.apiPath}/projects/42/merge_requests/510`, reply);
      const e = await rejection(loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 }));
      assert.ok(e instanceof GitLabError);
      assert.equal(e.status, reply.status);
      assert.equal(e.kind, 'http');
      assert.equal(fake.requests.length, 1, 'nothing else is requested when the merge request fails');
    });
  }
});

test('loadMergeRequestDetail with a response that is not JSON rejects with kind notJson or unreadable', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/projects/42/merge_requests/510`, { body: '<html>login</html>', headers: { 'content-type': 'text/html' } });
    const e = await rejection(loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 }));
    assert.ok(e instanceof GitLabError);
    assert.equal(e.kind, 'notJson');
  });
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/projects/42/merge_requests/510`, { body: '{', headers: { 'content-type': 'application/json' } });
    const e = await rejection(loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 }));
    assert.ok(e instanceof GitLabError);
    assert.equal(e.kind, 'unreadable');
  });
});

test('loadMergeRequestDetail throws before any request when the iid is not a positive safe integer', async () => {
  await withFake(async (fake) => {
    serveMr(fake);
    for (const iid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(loadMergeRequestDetail(clientFor(fake), { project: 'acme/sub/api', iid }), `iid ${iid}`);
    }
    assert.deepEqual(fake.requests, [], 'nothing reached the server');
  });
});

test('loadMergeRequestDetail sends only GET requests, to the account\'s own instance, with the token', async () => {
  await withFake(async (instance) => {
    await withFake(async (other) => {
      serveMr(instance, { head_pipeline: PIPELINE });
      await loadMergeRequestDetail(clientFor(instance), { project: 'acme/sub/api', iid: 510 });
      assert.ok(instance.requests.length >= 1);
      assert.ok(instance.requests.every((r) => r.method === 'GET' && r.headers['private-token'] === TOKEN));
      assert.deepEqual(other.requests, [], 'no other host is contacted');
    });
  });
});

test('overviewKey is accountId:projectId:iid', () => {
  assert.equal(overviewKey('acc-1', 42, 510), 'acc-1:42:510');
  assert.equal(overviewKey('acc-1', 42, 510), overviewKey('acc-1', 42, 510));
  assert.notEqual(overviewKey('acc-2', 42, 510), overviewKey('acc-1', 42, 510));
  assert.notEqual(overviewKey('acc-1', 43, 510), overviewKey('acc-1', 42, 510));
  assert.notEqual(overviewKey('acc-1', 42, 511), overviewKey('acc-1', 42, 510));
});

// ---------------------------------------------------------------------------------------------
// Redirect policy R12 (spec §7.2 "Redirects"): `#send` follows a redirect only to the instance's own origin
// ---------------------------------------------------------------------------------------------

/** Two fakes on two ports are two origins: `instance` is the account's GitLab, `other` stands for a login gateway. */
async function withTwoFakes<T>(fn: (instance: FakeGitLab, other: FakeGitLab) => Promise<T>): Promise<T> {
  return withFake((instance) => withFake((other) => fn(instance, other)));
}

const REDIRECT_TAIL = ' — the token is not sent there; SSO or Cloudflare Access may be in the way';

test('a 301, 302, 303, 307 or 308 to another origin is kind redirect with the status, and the other server is never contacted', async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    await withTwoFakes(async (instance, other) => {
      other.route('GET', /.*/, { json: JANE });
      instance.route('GET', `${instance.apiPath}/user`, { status, headers: { location: `${other.baseUrl}/api/v4/user` } });
      const e = await rejection(clientFor(instance).getUser());
      assert.ok(e instanceof GitLabError, `${status}: ${String(e)}`);
      assert.equal(e.kind, 'redirect', `${status}: kind`);
      assert.equal(e.status, status, `${status}: status`);
      assert.equal(e.message, `Redirected to ${new URL(other.baseUrl).host}${REDIRECT_TAIL}`, `${status}: message`);
      assert.deepEqual(other.requests, [], `${status}: the other server heard nothing, so it saw no token`);
      assert.equal(instance.requests.length, 1, `${status}: one request, not retried`);
    });
  }
});

test('a redirect to another host name or another port is refused, and the message names that host', async () => {
  await withFake(async (instance) => {
    const port = new URL(instance.baseUrl).port;
    const targets = [
      ['http://localhost:' + port + '/api/v4/user', `localhost:${port}`], // same machine, another host name
      ['http://127.0.0.2:' + port + '/api/v4/user', `127.0.0.2:${port}`],
      ['http://127.0.0.1:1/api/v4/user', '127.0.0.1:1'], // same host name, another port
      ['https://login.example.com/sso?next=%2Fapi%2Fv4%2Fuser', 'login.example.com'],
    ];
    for (const [location, host] of targets) {
      instance.requests.length = 0;
      instance.route('GET', `${instance.apiPath}/user`, { status: 302, headers: { location } });
      const e = await rejection(clientFor(instance).getUser());
      assert.ok(e instanceof GitLabError, `${location}: ${String(e)}`);
      assert.equal(e.kind, 'redirect', location);
      assert.equal(e.message, `Redirected to ${host}${REDIRECT_TAIL}`, location);
      assert.equal(instance.requests.length, 1, `${location}: the redirect target was not requested`);
    }
  });
});

test('a redirect inside the same origin, absolute or relative, is followed with the same token and headers', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/user`, { status: 302, headers: { location: `${fake.baseUrl}/api/v4/user-moved` } });
    fake.route('GET', `${fake.apiPath}/user-moved`, { status: 301, headers: { location: '/api/v4/user-final?x=1' } });
    fake.route('GET', `${fake.apiPath}/user-final`, { json: JANE });
    assert.deepEqual(await clientFor(fake).getUser(), JANE);
    assert.deepEqual(describeRequests(fake), ['GET /api/v4/user', 'GET /api/v4/user-moved', 'GET /api/v4/user-final?x=1']);
    for (const r of fake.requests) {
      assert.equal(r.headers['private-token'], TOKEN);
      assert.equal(r.headers.accept, 'application/json');
    }
  });
});

test('a redirect on a sub-path install may leave the sub-path as long as it stays on the origin', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/user`, { status: 307, headers: { location: 'moved' } }); // relative to /gitlab/api/v4/user
    fake.route('GET', `${fake.apiPath}/moved`, { json: JANE });
    assert.deepEqual(await clientFor(fake).getUser(), JANE);
    assert.deepEqual(describeRequests(fake), ['GET /gitlab/api/v4/user', 'GET /gitlab/api/v4/moved']);
  }, { basePath: '/gitlab' });
});

test('three redirect hops are followed; a fourth fails with "Too many redirects" and is not requested', async () => {
  const chain = (fake: FakeGitLab, hops: number): void => {
    for (let i = 0; i < hops; i++) fake.route('GET', `${fake.apiPath}/hop${i}`, { status: 302, headers: { location: `${fake.baseUrl}/api/v4/hop${i + 1}` } });
    fake.route('GET', `${fake.apiPath}/hop${hops}`, { json: JANE });
    fake.route('GET', `${fake.apiPath}/user`, { status: 302, headers: { location: `${fake.baseUrl}/api/v4/hop0` } });
  };
  await withFake(async (fake) => {
    chain(fake, 2); // user -> hop0 -> hop1 -> hop2: three redirects
    assert.deepEqual(await clientFor(fake).getUser(), JANE);
    assert.deepEqual(fake.requests.map((r) => r.path.replace('/api/v4/', '')), ['user', 'hop0', 'hop1', 'hop2']);
  });
  await withFake(async (fake) => {
    chain(fake, 3); // user -> hop0 -> hop1 -> hop2 -> hop3: four redirects
    const e = await rejection(clientFor(fake).getUser());
    assert.ok(e instanceof GitLabError, String(e));
    assert.equal(e.message, 'Too many redirects');
    assert.equal(e.kind, 'redirect');
    assert.equal(e.status, 302);
    assert.deepEqual(fake.requests.map((r) => r.path.replace('/api/v4/', '')), ['user', 'hop0', 'hop1', 'hop2'], 'hop3 was not requested');
  });
});

test('a redirect loop ends with "Too many redirects" after four requests', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/user`, { status: 302, headers: { location: `${fake.baseUrl}/api/v4/user` } });
    const e = await rejection(clientFor(fake).getUser());
    assert.ok(e instanceof GitLabError, String(e));
    assert.equal(e.message, 'Too many redirects');
    assert.equal(fake.requests.length, 4);
  });
});

test('the hop limit counts every request: a chain through the same origin is cut the same way for a list request', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/projects`, { status: 302, headers: { location: `${fake.baseUrl}/api/v4/projects` } });
    const e = await rejection(clientFor(fake).listProjects(5));
    assert.ok(e instanceof GitLabError && e.kind === 'redirect' && e.message === 'Too many redirects', String(e));
  });
});

test('a redirect to the other origin after same-origin hops is still refused, and the other server is never contacted', async () => {
  await withTwoFakes(async (instance, other) => {
    other.route('GET', /.*/, { json: JANE });
    instance.route('GET', `${instance.apiPath}/user`, { status: 302, headers: { location: '/api/v4/hop' } });
    instance.route('GET', `${instance.apiPath}/hop`, { status: 302, headers: { location: `${other.baseUrl}/api/v4/user` } });
    const e = await rejection(clientFor(instance).getUser());
    assert.ok(e instanceof GitLabError && e.kind === 'redirect', String(e));
    assert.equal(e.message, `Redirected to ${new URL(other.baseUrl).host}${REDIRECT_TAIL}`);
    assert.equal(instance.requests.length, 2);
    assert.deepEqual(other.requests, []);
  });
});

test('the hop limit is checked after the origin: a refused host is named even on the last hop', async () => {
  await withTwoFakes(async (instance, other) => {
    for (const p of ['user', 'a', 'b']) instance.route('GET', `${instance.apiPath}/${p}`, { status: 302, headers: { location: p === 'user' ? '/api/v4/a' : p === 'a' ? '/api/v4/b' : '/api/v4/c' } });
    instance.route('GET', `${instance.apiPath}/c`, { status: 302, headers: { location: `${other.baseUrl}/x` } });
    const e = await rejection(clientFor(instance).getUser());
    assert.ok(e instanceof GitLabError && e.kind === 'redirect', String(e));
    assert.equal(e.message, `Redirected to ${new URL(other.baseUrl).host}${REDIRECT_TAIL}`);
    assert.deepEqual(other.requests, []);
  });
});

// isAllowedRedirect(from, to, base) is pure, so the http -> https upgrade (which needs TLS on the other end) is covered here.
const allowed = (from: string, to: string, base: string): boolean => isAllowedRedirect(new URL(from), new URL(to), base);

test('isAllowedRedirect allows the origin of the base URL, whatever the path, query or spelling of the default port', () => {
  const base = 'https://gitlab.example.com';
  assert.equal(allowed(`${base}/api/v4/user`, `${base}/api/v4/user-moved?x=1#f`, base), true);
  assert.equal(allowed(`${base}/api/v4/user`, 'https://gitlab.example.com:443/other', base), true);
  assert.equal(allowed(`${base}/api/v4/user`, 'https://GITLAB.example.com/other', base), true);
  assert.equal(allowed(`${base}/api/v4/user`, `${base}/sign_in`, base), true); // the same origin may leave the sub-path
  assert.equal(allowed('https://gitlab.example.com/gitlab/api/v4/user', 'https://gitlab.example.com/login', 'https://gitlab.example.com/gitlab'), true);
});

test('isAllowedRedirect takes the base URL as the account stores it or as a user typed it', () => {
  const from = 'https://gitlab.example.com/api/v4/user';
  assert.equal(allowed(from, 'https://gitlab.example.com/x', 'https://gitlab.example.com/'), true);
  assert.equal(allowed(from, 'https://gitlab.example.com/x', 'gitlab.example.com'), true);
  assert.equal(allowed(from, 'https://gitlab.example.com/x', 'https://gitlab.example.com/api/v4'), true);
  assert.equal(allowed(from, 'https://login.example.com/x', 'gitlab.example.com'), false);
});

test('isAllowedRedirect allows the same host and port upgraded from http to https', () => {
  assert.equal(allowed('http://gitlab.example.com/api/v4/user', 'https://gitlab.example.com/api/v4/user', 'http://gitlab.example.com'), true);
  assert.equal(allowed('http://gitlab.example.com:8080/api/v4/user', 'https://gitlab.example.com:8080/api/v4/user', 'http://gitlab.example.com:8080'), true);
  // after the upgrade the chain lives on https://: its own redirects stay allowed
  assert.equal(allowed('https://gitlab.example.com/api/v4/user', 'https://gitlab.example.com/api/v4/user2', 'http://gitlab.example.com'), true);
  // and the upgrade keeps a sub-path install working
  assert.equal(allowed('http://gitlab.example.com/gitlab/api/v4/user', 'https://gitlab.example.com/gitlab/api/v4/user', 'http://gitlab.example.com/gitlab'), true);
});

test('isAllowedRedirect refuses an upgrade that changes the host or the port, and any downgrade', () => {
  const http = 'http://gitlab.example.com';
  assert.equal(allowed(`${http}/api/v4/user`, 'https://gitlab.example.com:8443/api/v4/user', http), false); // another port
  assert.equal(allowed('http://gitlab.example.com:8080/x', 'https://gitlab.example.com/x', 'http://gitlab.example.com:8080'), false); // 8080 -> 443
  assert.equal(allowed('http://gitlab.example.com:8080/x', 'https://gitlab.example.com:8443/x', 'http://gitlab.example.com:8080'), false);
  assert.equal(allowed(`${http}/x`, 'https://login.example.com/x', http), false);
  assert.equal(allowed(`${http}/x`, 'https://gitlab.example.com.evil.test/x', http), false);
  assert.equal(allowed(`${http}/x`, 'https://sub.gitlab.example.com/x', http), false);
  // https -> http is never an upgrade
  const https = 'https://gitlab.example.com';
  assert.equal(allowed(`${https}/x`, 'http://gitlab.example.com/x', https), false);
  assert.equal(allowed(`${https}/x`, 'http://gitlab.example.com:443/x', https), false);
  // the upgrade rule is only for an http base URL: an https base never "upgrades" to another port
  assert.equal(allowed(`${https}/x`, 'https://gitlab.example.com:8443/x', https), false);
  // from must be on the instance too
  assert.equal(allowed('http://login.example.com/x', 'https://gitlab.example.com/x', http), false);
});

test('isAllowedRedirect refuses every other host, port, scheme and look-alike', () => {
  const base = 'https://gitlab.example.com';
  const from = `${base}/api/v4/user`;
  for (const to of [
    'https://login.example.com/sso',
    'https://example.com/',
    'https://sub.gitlab.example.com/',
    'https://gitlab.example.com.evil.test/',
    'https://gitlab.example.com@evil.test/', // userinfo: the host is evil.test
    'https://evil.test/https://gitlab.example.com/',
    'https://gitlab.example.com:8443/',
    'http://gitlab.example.com/',
    'ftp://gitlab.example.com/',
    'data:text/html,hello',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'https://127.0.0.1/',
    'https://[::1]/',
  ]) {
    assert.equal(allowed(from, to, base), false, to);
  }
});

test('an http to https upgrade of the same host and port is followed: the client tries TLS, which the fake lacks, so it fails as network, not as redirect', async () => {
  await withFake(async (fake) => {
    const { host } = new URL(fake.baseUrl);
    fake.route('GET', `${fake.apiPath}/user`, { status: 301, headers: { location: `https://${host}/api/v4/user` } });
    const e = await rejection(clientFor(fake, 5000).getUser());
    assert.ok(e instanceof GitLabError, String(e));
    assert.equal(e.kind, 'network', e.message);
    assert.equal(e.status, undefined);
    assert.ok(e.message.includes(host), e.message);
    assert.equal(fake.requests.length, 1, 'the plain-http server saw only the first request');
  });
});

test('a 3xx without a Location is an HTTP error as before, not a redirect', async () => {
  for (const status of [300, 304]) {
    await withFake(async (fake) => {
      fake.route('GET', `${fake.apiPath}/user`, { status });
      const e = await rejection(clientFor(fake).getUser());
      assert.ok(e instanceof GitLabError, String(e));
      assert.equal(e.kind, 'http', `${status}`);
      assert.equal(e.status, status);
      assert.equal(e.message, `Request failed (HTTP ${status})`);
      assert.equal(fake.requests.length, 1);
    });
  }
});

// F25: a GET follows only 301, 302, 303, 307 and 308 (spec §7.2). Any other 3xx is not a redirect to this client.
test('a GET answered with a 300, 304, 305, 306 or 399 that has a Location is an HTTP error and the Location is not requested', async () => {
  for (const status of [300, 304, 305, 306, 399]) {
    for (const location of ['/api/v4/user-moved', 'http://127.0.0.1:1/elsewhere']) {
      await withFake(async (fake) => {
        fake.route('GET', `${fake.apiPath}/user`, { status, headers: { location } });
        fake.route('GET', `${fake.apiPath}/user-moved`, { status: 200, json: { id: 1 } });
        const e = await rejection(clientFor(fake).getUser());
        assert.ok(e instanceof GitLabError, `${status} ${location}: ${String(e)}`);
        assert.equal(e.kind, 'http', `${status} ${location}: kind`);
        assert.equal(e.status, status);
        assert.equal(e.message, `Request failed (HTTP ${status})`);
        assert.equal(fake.requests.length, 1, `${status} ${location}: nothing was followed`);
      });
    }
  }
});

test('a Location that does not parse is refused as kind redirect without echoing it', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/user`, { status: 302, headers: { location: 'http://' } });
    const e = await rejection(clientFor(fake).getUser());
    assert.ok(e instanceof GitLabError, String(e));
    assert.equal(e.kind, 'redirect');
    assert.equal(e.status, 302);
    assert.equal(e.message, `Redirected to an unreadable address${REDIRECT_TAIL}`);
    assert.equal(fake.requests.length, 1);
  });
});

test('a redirect to a URL with credentials in it is a GitLabError, and never reaches another server', async () => {
  await withTwoFakes(async (instance, other) => {
    other.route('GET', /.*/, { json: JANE });
    const otherHost = new URL(other.baseUrl).host;
    instance.route('GET', `${instance.apiPath}/user`, { status: 302, headers: { location: `http://jane:pw@${otherHost}/api/v4/user` } });
    const refused = await rejection(clientFor(instance).getUser());
    assert.ok(refused instanceof GitLabError && refused.kind === 'redirect', String(refused));
    assert.equal(refused.message, `Redirected to ${otherHost}${REDIRECT_TAIL}`);

    // on the instance's own origin the origin rule allows it, but `fetch` refuses such a URL: still a GitLabError, no raw TypeError
    const ownHost = new URL(instance.baseUrl).host;
    instance.route('GET', `${instance.apiPath}/user`, { status: 302, headers: { location: `http://jane:pw@${ownHost}/api/v4/user` } });
    const own = await rejection(clientFor(instance).getUser());
    assert.ok(own instanceof GitLabError, String(own));
    assert.deepEqual(other.requests, []);
  });
});

test('every client method that reads from GitLab refuses a cross-origin redirect and sends nothing to the other server', async () => {
  const calls: Array<[string, (c: GitLabClient) => Promise<unknown>]> = [
    ['getUser', (c) => c.getUser()],
    ['getTokenInfo', (c) => c.getTokenInfo()],
    ['listProjects', (c) => c.listProjects(10)],
    ['listPipelines', (c) => c.listPipelines(42, { perPage: 5 })],
    ['getPipeline', (c) => c.getPipeline(42, 7)],
    ['listPipelineJobs', (c) => c.listPipelineJobs(42, 7)],
    ['getJob', (c) => c.getJob(42, 9)],
    ['getTrace', (c) => c.getTrace(42, 9)],
    ['getMergeRequest', (c) => c.getMergeRequest('acme/sub/api', 510)],
  ];
  for (const [name, call] of calls) {
    await withTwoFakes(async (instance, other) => {
      other.route('GET', /.*/, { json: [] });
      instance.route('GET', /.*/, (req) => ({ status: 302, headers: { location: `${other.baseUrl}${req.path}` } }));
      const e = await rejection(call(clientFor(instance)));
      assert.ok(e instanceof GitLabError && e.kind === 'redirect', `${name}: ${String(e)}`);
      assert.equal(e.message, `Redirected to ${new URL(other.baseUrl).host}${REDIRECT_TAIL}`, name);
      assert.deepEqual(other.requests, [], `${name}: the other server heard nothing`);
      assert.equal(instance.requests.length, 1, name);
    });
  }
});

test('a paged request follows a same-origin redirect on every page and keeps the token', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/projects/42/pipelines/7/jobs`, (req) => ({
      status: 307,
      headers: { location: `/api/v4/moved-jobs?page=${req.query.get('page')}` },
    }));
    fake.route('GET', `${fake.apiPath}/moved-jobs`, (req) => {
      const page = req.query.get('page');
      return { json: [{ id: Number(page) }], headers: { 'x-next-page': page === '1' ? '2' : '' } };
    });
    const jobs = await clientFor(fake).listPipelineJobs(42, 7);
    assert.deepEqual(jobs.map((j) => j.id), [1, 2]);
    assert.equal(fake.requests.length, 4);
    assert.ok(fake.requests.every((r) => r.headers['private-token'] === TOKEN));
  });
});

test('the timeout covers the whole redirect chain, not each hop', async () => {
  // Three hops of 250 ms against a 500 ms timeout: with one timeout per hop the chain would finish after ~750 ms.
  const server: Server = createServer((req, res) => {
    const hop = Number((req.url ?? '').match(/hop(\d)/)?.[1] ?? -1) + 1;
    setTimeout(() => {
      if (hop >= 3) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(JANE));
      } else {
        res.statusCode = 302;
        res.setHeader('location', `/api/v4/hop${hop}`);
        res.end();
      }
    }, 250);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const { port } = server.address() as AddressInfo;
    const e = await rejection(new GitLabClient(`http://127.0.0.1:${port}`, TOKEN, 500).getUser());
    assert.ok(e instanceof GitLabError, String(e));
    assert.equal(e.kind, 'network');
    assert.match(e.message, /did not respond \(timeout\)/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test('a write request keeps its method across a same-origin redirect and is refused across origins', async () => {
  // test/fakeGitLab.ts has GET routes only, so these two servers are plain node:http.
  const seen: Array<{ who: string; method: string | undefined; token: string | string[] | undefined; url: string | undefined }> = [];
  const listen = async (who: string, handler: (url: string | undefined, method: string | undefined) => { status: number; location?: string; json?: unknown }): Promise<Server> => {
    const server = createServer((req, res) => {
      seen.push({ who, method: req.method, token: req.headers['private-token'], url: req.url });
      const reply = handler(req.url, req.method);
      res.statusCode = reply.status;
      if (reply.location) res.setHeader('location', reply.location);
      if (reply.json !== undefined) res.setHeader('content-type', 'application/json');
      res.end(reply.json === undefined ? '' : JSON.stringify(reply.json));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    return server;
  };
  const other = await listen('other', () => ({ status: 200, json: { id: 1 } }));
  const otherUrl = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
  const instance = await listen('instance', (url) => {
    if (url === '/api/v4/projects/42/jobs/9/retry') return { status: 307, location: '/api/v4/projects/42/jobs/9/retry-here' };
    if (url === '/api/v4/projects/42/jobs/9/cancel') return { status: 307, location: `${otherUrl}/api/v4/projects/42/jobs/9/cancel` };
    return { status: 200, json: { id: 9, status: 'pending' } };
  });
  try {
    const client = new GitLabClient(`http://127.0.0.1:${(instance.address() as AddressInfo).port}`, TOKEN);
    assert.equal((await client.retryJob(42, 9)).id, 9);
    assert.deepEqual(
      seen.map((r) => `${r.who} ${r.method} ${r.url}`),
      ['instance POST /api/v4/projects/42/jobs/9/retry', 'instance POST /api/v4/projects/42/jobs/9/retry-here'],
    );
    assert.ok(seen.every((r) => r.token === TOKEN));

    seen.length = 0;
    const e = await rejection(client.cancelJob(42, 9));
    assert.ok(e instanceof GitLabError && e.kind === 'redirect', String(e));
    assert.deepEqual(seen.map((r) => r.who), ['instance'], 'the other server received nothing');
  } finally {
    for (const s of [instance, other]) {
      s.closeAllConnections();
      await new Promise<void>((done) => s.close(() => done()));
    }
  }
});

// ---------------------------------------------------------------------------------------------
// F15: a write request (POST) follows only 307 and 308, which keep the method (spec §7.2 "Redirects")
// ---------------------------------------------------------------------------------------------

const POST_REDIRECT_MESSAGE = 'GitLab answered with a redirect — the action was not sent again';

interface RawRequest {
  who: string;
  method: string | undefined;
  url: string | undefined;
  token: string | string[] | undefined;
  /** The request body as text, '' when there was none. */
  body: string;
  contentType: string | undefined;
}
type RawReply = { status: number; location?: string; json?: unknown };

/** Two plain node:http servers on two ports (two origins), because test/fakeGitLab.ts has GET routes only. */
async function withRawServers<T>(
  instanceReply: (req: { url: string; method: string }, urls: { instance: string; other: string }) => RawReply,
  fn: (ctx: { client: GitLabClient; instanceUrl: string; otherUrl: string; seen: RawRequest[] }) => Promise<T>,
): Promise<T> {
  const seen: RawRequest[] = [];
  const listen = async (who: string, reply: (req: { url: string; method: string }) => RawReply): Promise<Server> => {
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        seen.push({ who, method: req.method, url: req.url, token: req.headers['private-token'], body, contentType: req.headers['content-type'] });
        const r = reply({ url: req.url ?? '', method: req.method ?? '' });
        res.statusCode = r.status;
        if (r.location !== undefined) res.setHeader('location', r.location);
        if (r.json !== undefined) res.setHeader('content-type', 'application/json');
        res.end(r.json === undefined ? '' : JSON.stringify(r.json));
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    return server;
  };
  const urlOf = (s: Server): string => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const other = await listen('other', () => ({ status: 200, json: { id: 1 } }));
  let instance: Server | undefined;
  try {
    instance = await listen('instance', (req) => instanceReply(req, { instance: urlOf(instance as Server), other: urlOf(other) }));
    return await fn({ client: new GitLabClient(urlOf(instance), TOKEN), instanceUrl: urlOf(instance), otherUrl: urlOf(other), seen });
  } finally {
    for (const s of [instance, other]) {
      if (!s) continue;
      s.closeAllConnections();
      await new Promise<void>((done) => s.close(() => done()));
    }
  }
}

/** Every client method that sends a POST, with the path it sends it to. */
const POST_METHODS: Array<[string, string, (c: GitLabClient) => Promise<unknown>]> = [
  ['retryJob', '/api/v4/projects/42/jobs/9/retry', (c) => c.retryJob(42, 9)],
  ['cancelJob', '/api/v4/projects/42/jobs/9/cancel', (c) => c.cancelJob(42, 9)],
  ['playJob', '/api/v4/projects/42/jobs/9/play', (c) => c.playJob(42, 9)],
  ['retryPipeline', '/api/v4/projects/42/pipelines/7/retry', (c) => c.retryPipeline(42, 7)],
  ['cancelPipeline', '/api/v4/projects/42/pipelines/7/cancel', (c) => c.cancelPipeline(42, 7)],
];

test('a POST answered with a same-origin 301, 302 or 303 throws kind redirect and is not sent again, for every write method', async () => {
  for (const status of [301, 302, 303]) {
    for (const [name, path, call] of POST_METHODS) {
      for (const spelling of ['relative', 'absolute']) {
        await withRawServers(
          (req, urls) => {
            if (req.url !== path) return { status: 200, json: { id: 9 } };
            return { status, location: spelling === 'relative' ? '/somewhere/else' : `${urls.instance}/somewhere/else` };
          },
          async ({ client, seen }) => {
            const label = `${status} ${name} ${spelling}`;
            const e = await rejection(call(client));
            assert.ok(e instanceof GitLabError, `${label}: ${String(e)}`);
            assert.equal(e.kind, 'redirect', `${label}: kind`);
            assert.equal(e.status, status, `${label}: status`);
            assert.equal(e.message, POST_REDIRECT_MESSAGE, `${label}: message`);
            assert.deepEqual(
              seen.map((r) => `${r.who} ${r.method} ${r.url}`),
              [`instance POST ${path}`],
              `${label}: exactly one POST, and nothing at the redirect target`,
            );
            assert.equal(seen[0]?.token, TOKEN);
          },
        );
      }
    }
  }
});

test('a POST answered with a 301, 302 or 303 to another origin throws the gateway message (origin check first), and the other server sees nothing', async () => {
  for (const status of [301, 302, 303]) {
    for (const [name, call] of [
      ['retryJob', (c: GitLabClient) => c.retryJob(42, 9)],
      ['cancelPipeline', (c: GitLabClient) => c.cancelPipeline(42, 7)],
    ] as const) {
      await withRawServers(
        (_req, urls) => ({ status, location: `${urls.other}/login?next=%2Fapi%2Fv4` }),
        async ({ client, otherUrl, seen }) => {
          const label = `${status} ${name}`;
          const e = await rejection(call(client));
          assert.ok(e instanceof GitLabError, `${label}: ${String(e)}`);
          assert.equal(e.kind, 'redirect', `${label}: kind`);
          assert.equal(e.status, status, `${label}: status`);
          assert.equal(e.message, `Redirected to ${new URL(otherUrl).host}${REDIRECT_TAIL}`, `${label}: message`);
          assert.notEqual(e.message, POST_REDIRECT_MESSAGE, label);
          assert.deepEqual(seen.map((r) => `${r.who} ${r.method}`), ['instance POST'], `${label}: one POST, and the other server received nothing, so no token`);
        },
      );
    }
  }
});

test('a POST answered with a 301, 302 or 303 to a Location that does not parse throws the redirect message without echoing it', async () => {
  for (const status of [301, 302, 303]) {
    await withRawServers(
      () => ({ status, location: 'http://[bad' }),
      async ({ client, seen }) => {
        const e = await rejection(client.retryJob(42, 9));
        assert.ok(e instanceof GitLabError, `${status}: ${String(e)}`);
        assert.equal(e.kind, 'redirect', `${status}: kind`);
        assert.equal(e.message, `Redirected to an unreadable address${REDIRECT_TAIL}`, `${status}: message`);
        assert.equal(seen.length, 1);
      },
    );
  }
});

test('a POST answered with a 301, 302 or 303 to the same host upgraded from http to https (allowed for a GET) throws the action message, and nothing else is requested', async () => {
  for (const status of [301, 302, 303]) {
    await withRawServers(
      (_req, urls) => ({ status, location: `https://${new URL(urls.instance).host}/api/v4/projects/42/jobs/9/retry` }),
      async ({ client, seen }) => {
        const e = await rejection(client.retryJob(42, 9));
        assert.ok(e instanceof GitLabError, `${status}: ${String(e)}`);
        assert.equal(e.kind, 'redirect', `${status}: kind`);
        assert.equal(e.status, status);
        assert.equal(e.message, POST_REDIRECT_MESSAGE, `${status}: message`);
        assert.equal(seen.length, 1, `${status}: the upgrade was not tried`);
      },
    );
  }
});

test('a POST answered with a 301, 302 or 303 without a Location is the HTTP error it was before', async () => {
  for (const status of [301, 302, 303]) {
    await withRawServers(
      () => ({ status }),
      async ({ client, seen }) => {
        const e = await rejection(client.retryJob(42, 9));
        assert.ok(e instanceof GitLabError, `${status}: ${String(e)}`);
        assert.equal(e.kind, 'http', `${status}: kind`);
        assert.equal(e.status, status);
        assert.equal(seen.length, 1);
      },
    );
  }
});

// F15 (N1): the allowlist is 307 and 308. Every other 3xx with a Location (300, 304, 305, 306, 399 ...) is refused for a POST.
const OTHER_3XX = [300, 304, 305, 306, 399];

test('a POST answered with a same-origin 300, 304, 305, 306 or 399 that has a Location throws kind redirect and is sent exactly once, for every write method', async () => {
  for (const status of OTHER_3XX) {
    for (const [name, path, call] of POST_METHODS) {
      for (const spelling of ['relative', 'absolute']) {
        await withRawServers(
          (req, urls) => {
            if (req.url !== path) return { status: 200, json: { id: 9 } };
            return { status, location: spelling === 'relative' ? '/somewhere/else' : `${urls.instance}/somewhere/else` };
          },
          async ({ client, seen }) => {
            const label = `${status} ${name} ${spelling}`;
            const e = await rejection(call(client));
            assert.ok(e instanceof GitLabError, `${label}: ${String(e)}`);
            assert.equal(e.kind, 'redirect', `${label}: kind`);
            assert.equal(e.status, status, `${label}: status`);
            assert.equal(e.message, POST_REDIRECT_MESSAGE, `${label}: message`);
            assert.deepEqual(
              seen.map((r) => `${r.who} ${r.method} ${r.url}`),
              [`instance POST ${path}`],
              `${label}: exactly one POST, and nothing at the Location`,
            );
          },
        );
      }
    }
  }
});

test('a POST answered with a 300 or 304 to another origin throws the gateway message (origin check first), and the other server sees nothing', async () => {
  for (const status of [300, 304]) {
    await withRawServers(
      (_req, urls) => ({ status, location: `${urls.other}/login` }),
      async ({ client, otherUrl, seen }) => {
        const e = await rejection(client.retryJob(42, 9));
        assert.ok(e instanceof GitLabError, `${status}: ${String(e)}`);
        assert.equal(e.kind, 'redirect', `${status}: kind`);
        assert.equal(e.message, `Redirected to ${new URL(otherUrl).host}${REDIRECT_TAIL}`, `${status}: message`);
        assert.deepEqual(seen.map((r) => `${r.who} ${r.method}`), ['instance POST'], `${status}: one POST, the other server received nothing`);
      },
    );
  }
});

test('a POST answered with a 300 or 304 without a Location is still the HTTP error it was before', async () => {
  for (const status of [300, 304]) {
    await withRawServers(
      () => ({ status }),
      async ({ client, seen }) => {
        const e = await rejection(client.retryJob(42, 9));
        assert.ok(e instanceof GitLabError, `${status}: ${String(e)}`);
        assert.equal(e.kind, 'http', `${status}: kind`);
        assert.equal(e.status, status);
        assert.equal(seen.length, 1);
      },
    );
  }
});

test('a POST answered with a same-origin 307 or 308 is sent again as a POST with the token, for every write method', async () => {
  for (const status of [307, 308]) {
    for (const [name, path, call] of POST_METHODS) {
      await withRawServers(
        (req) => (req.url === path ? { status, location: `${path}-here` } : { status: 200, json: { id: 9 } }),
        async ({ client, seen }) => {
          await call(client);
          assert.deepEqual(
            seen.map((r) => `${r.who} ${r.method} ${r.url}`),
            [`instance POST ${path}`, `instance POST ${path}-here`],
            `${status} ${name}`,
          );
          assert.ok(
            seen.every((r) => r.token === TOKEN),
            `${status} ${name}: token on both`,
          );
        },
      );
    }
  }
});

test('a POST chain of 307 and 308 follows three hops, and a fourth fails with "Too many redirects"', async () => {
  const hop = (n: number): string => `/api/v4/projects/42/jobs/9/hop${n}`;
  // retry -> hop1 (307) -> hop2 (308) -> hop3 (307) -> 200: three redirects, allowed.
  await withRawServers(
    (req) => {
      const next: Record<string, RawReply> = {
        '/api/v4/projects/42/jobs/9/retry': { status: 307, location: hop(1) },
        [hop(1)]: { status: 308, location: hop(2) },
        [hop(2)]: { status: 307, location: hop(3) },
      };
      return next[req.url] ?? { status: 200, json: { id: 9 } };
    },
    async ({ client, seen }) => {
      assert.equal((await client.retryJob(42, 9)).id, 9);
      assert.deepEqual(
        seen.map((r) => r.method),
        ['POST', 'POST', 'POST', 'POST'],
      );
    },
  );
  // a fourth redirect is one too many, and the fifth request is never sent
  await withRawServers(
    (req) => {
      const next: Record<string, RawReply> = {
        '/api/v4/projects/42/jobs/9/retry': { status: 307, location: hop(1) },
        [hop(1)]: { status: 308, location: hop(2) },
        [hop(2)]: { status: 307, location: hop(3) },
        [hop(3)]: { status: 308, location: hop(4) },
      };
      return next[req.url] ?? { status: 200, json: { id: 9 } };
    },
    async ({ client, seen }) => {
      const e = await rejection(client.retryJob(42, 9));
      assert.ok(e instanceof GitLabError);
      assert.equal(e.message, 'Too many redirects');
      assert.equal(e.kind, 'redirect');
      assert.equal(seen.length, 4);
    },
  );
});

test('a POST answered with a 307 or 308 to another origin is refused with the redirect message, and the other server sees nothing', async () => {
  for (const status of [307, 308]) {
    await withRawServers(
      (_req, urls) => ({ status, location: `${urls.other}/api/v4/projects/42/jobs/9/cancel` }),
      async ({ client, seen }) => {
        const e = await rejection(client.cancelJob(42, 9));
        assert.ok(e instanceof GitLabError, `${status}: ${String(e)}`);
        assert.equal(e.kind, 'redirect');
        assert.equal(e.status, status);
        assert.match(e.message, /^Redirected to 127\.0\.0\.1:\d+ — the token is not sent there/);
        assert.deepEqual(seen.map((r) => r.who), ['instance'], `${status}: the other server received nothing`);
      },
    );
  }
});

test('a GET still follows a same-origin 301, 302, 303, 307 and 308, as a GET with the token', async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    await withRawServers(
      (req) => (req.url === '/api/v4/user' ? { status, location: '/api/v4/user-moved' } : { status: 200, json: JANE }),
      async ({ client, seen }) => {
        assert.deepEqual(await client.getUser(), JANE, String(status));
        assert.deepEqual(
          seen.map((r) => `${r.method} ${r.url}`),
          ['GET /api/v4/user', 'GET /api/v4/user-moved'],
          String(status),
        );
        assert.ok(seen.every((r) => r.token === TOKEN));
      },
    );
  }
});

// ---------------------------------------------------------------------------------------------
// be-5: small pure helpers (spec §7.3: mergeRequestIidFromRef, mergeRequestUrlFromUri, displayState, mergeStatusKey)
// ---------------------------------------------------------------------------------------------

test('mergeRequestIidFromRef reads the iid of refs/merge-requests/<iid>/(head|merge|train)', () => {
  const cases: Array<[string, number]> = [
    ['refs/merge-requests/510/head', 510],
    ['refs/merge-requests/510/merge', 510],
    ['refs/merge-requests/510/train', 510],
    ['refs/merge-requests/7/head', 7],
    ['refs/merge-requests/1/merge', 1],
    [`refs/merge-requests/${Number.MAX_SAFE_INTEGER}/head`, Number.MAX_SAFE_INTEGER],
  ];
  for (const [ref, iid] of cases) assert.equal(mergeRequestIidFromRef(ref), iid, ref);
});

test('mergeRequestIidFromRef returns undefined for every other ref', () => {
  for (const ref of [
    '',
    'main',
    'refs/heads/main',
    'refs/tags/v1',
    'refs/merge-requests/510',
    'refs/merge-requests/510/',
    'refs/merge-requests/510/other',
    'refs/merge-requests/510/HEAD',
    'refs/merge-requests/510/heads',
    'refs/merge-requests/510/head/extra',
    'refs/merge-requests/abc/head',
    'refs/merge-requests//head',
    'refs/merge-requests/-1/head',
    'refs/merge-requests/1.5/head',
    'refs/merge-requests/1e3/head',
    'refs/merge-requests/ 510/head',
    ' refs/merge-requests/510/head',
    'refs/merge-requests/510/head ',
    'refs/merge-requests/510/head\n',
    'refs/heads/refs/merge-requests/510/head',
    'x/refs/merge-requests/510/head',
    'refs/merge-request/510/head',
    '!510',
  ]) {
    assert.equal(mergeRequestIidFromRef(ref), undefined, JSON.stringify(ref));
  }
});

test('mergeRequestIidFromRef refuses an iid the request layer would refuse: zero, or beyond a safe integer', () => {
  assert.equal(mergeRequestIidFromRef('refs/merge-requests/0/head'), undefined);
  assert.equal(mergeRequestIidFromRef('refs/merge-requests/00/head'), undefined);
  assert.equal(mergeRequestIidFromRef(`refs/merge-requests/${Number.MAX_SAFE_INTEGER + 1}/head`), undefined);
  assert.equal(mergeRequestIidFromRef('refs/merge-requests/99999999999999999999/head'), undefined);
});

test('mergeRequestIidFromRef accepts the same refs as prettyRef, which shows them as !<iid>', () => {
  for (const [ref, iid] of [
    ['refs/merge-requests/510/head', 510],
    ['refs/merge-requests/510/merge', 510],
    ['refs/merge-requests/510/train', 510],
  ] as const) {
    assert.equal(prettyRef(ref), `!${iid}`, ref);
    assert.equal(mergeRequestIidFromRef(ref), iid, ref);
  }
  for (const ref of ['main', 'refs/merge-requests/510', 'refs/merge-requests/510/other', 'refs/merge-requests/abc/head', 'x/refs/merge-requests/510/head']) {
    assert.equal(prettyRef(ref), ref, ref);
    assert.equal(mergeRequestIidFromRef(ref), undefined, ref);
  }
});

test('mergeRequestUrlFromUri returns the url of a /mr link exactly as VS Code decoded it, query and all', () => {
  const cases: Array<[string, string]> = [
    // §7.3 JSDoc: ?url=https%3A%2F%2Fh%2Fa%2Fb%2F-%2Fmerge_requests%2F1%3Ftab%3Dx%26y%3D1 arrives like this
    ['url=https://h/a/b/-/merge_requests/1?tab=x&y=1', 'https://h/a/b/-/merge_requests/1?tab=x&y=1'],
    ['url=https://gitlab.example.com/acme/sub/api/-/merge_requests/510', 'https://gitlab.example.com/acme/sub/api/-/merge_requests/510'],
    ['url=https://gitlab.example.com/acme/api/-/merge_requests/510/diffs#note_12', 'https://gitlab.example.com/acme/api/-/merge_requests/510/diffs#note_12'],
    ['url=https://h/a/-/merge_requests/1#', 'https://h/a/-/merge_requests/1#'],
    ['url=http://h:8080/gitlab/a/-/merge_requests/1', 'http://h:8080/gitlab/a/-/merge_requests/1'],
    // not touched: no second decoding, no trimming, no validation (the caller matches it against the accounts)
    ['url=https://h/a%2Fb/-/merge_requests/1', 'https://h/a%2Fb/-/merge_requests/1'],
    ['url= https://h/a/-/merge_requests/1 ', ' https://h/a/-/merge_requests/1 '],
    ['url=not a url', 'not a url'],
    ['url=javascript:alert(1)', 'javascript:alert(1)'],
  ];
  for (const [query, url] of cases) assert.equal(mergeRequestUrlFromUri('/mr', query), url, query);
});

test('mergeRequestUrlFromUri: url= need not be the first parameter, and everything after the first url= is the URL', () => {
  const mr = 'https://h/a/-/merge_requests/1';
  assert.equal(mergeRequestUrlFromUri('/mr', `other=1&url=${mr}`), mr);
  assert.equal(mergeRequestUrlFromUri('/mr', `a=1&b=2&url=${mr}?x=1&y=2`), `${mr}?x=1&y=2`);
  // a parameter that merely ends in "url" is not the url parameter
  assert.equal(mergeRequestUrlFromUri('/mr', `xurl=evil&url=${mr}`), mr);
  assert.equal(mergeRequestUrlFromUri('/mr', `callurl=${mr}`), undefined);
  // the first url= wins; whatever follows it, a later "&url=" included, belongs to the URL
  assert.equal(mergeRequestUrlFromUri('/mr', `url=${mr}&url=https://evil.example/b/-/merge_requests/2`), `${mr}&url=https://evil.example/b/-/merge_requests/2`);
});

test('mergeRequestUrlFromUri returns undefined unless the path is exactly /mr', () => {
  const query = 'url=https://h/a/-/merge_requests/1';
  for (const path of ['', '/', '/other', '/mrx', '/mr/', '/mr/extra', '//mr', '/MR', '/Mr', 'mr', ' /mr', '/mr ', '/%6dr', '/mr?x']) {
    assert.equal(mergeRequestUrlFromUri(path, query), undefined, JSON.stringify(path));
  }
});

test('mergeRequestUrlFromUri returns undefined when the query has no url parameter with a value', () => {
  for (const query of ['', 'other=1', 'uri=x', 'URL=https://h/a/-/merge_requests/1', 'url', 'url=', '&', 'a=b&c=url=', 'link=https://h/a/-/merge_requests/1']) {
    assert.equal(mergeRequestUrlFromUri('/mr', query), undefined, JSON.stringify(query));
  }
});

/** The fields the types require, with state-related ones overridden. */
const mergeRequestOf = (over: Partial<GlMergeRequestDetail> = {}): GlMergeRequestDetail =>
  ({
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
    web_url: 'https://gitlab.example.com/acme/sub/api/-/merge_requests/510',
    ...over,
  }) satisfies GlMergeRequestDetail;

test('displayState: opened and locked are open, or draft when flagged draft or work_in_progress; merged and closed stay', () => {
  const cases: Array<[Partial<GlMergeRequestDetail>, MergeRequestDisplayState]> = [
    [{ state: 'opened' }, 'open'],
    [{ state: 'locked' }, 'open'],
    [{ state: 'opened', draft: false, work_in_progress: false }, 'open'],
    [{ state: 'opened', draft: true }, 'draft'],
    [{ state: 'opened', work_in_progress: true }, 'draft'],
    [{ state: 'opened', draft: true, work_in_progress: true }, 'draft'],
    [{ state: 'opened', draft: false, work_in_progress: true }, 'draft'],
    [{ state: 'locked', draft: true }, 'draft'],
    [{ state: 'locked', work_in_progress: true }, 'draft'],
    [{ state: 'merged' }, 'merged'],
    [{ state: 'merged', draft: true }, 'merged'],
    [{ state: 'merged', work_in_progress: true }, 'merged'],
    [{ state: 'closed' }, 'closed'],
    [{ state: 'closed', draft: true }, 'closed'],
    [{ state: 'closed', work_in_progress: true }, 'closed'],
  ];
  for (const [over, expected] of cases) assert.equal(displayState(mergeRequestOf(over)), expected, JSON.stringify(over));
});

test('displayState treats a state it does not know as closed, like mergeStatusKey does', () => {
  assert.equal(displayState(mergeRequestOf({ state: 'something_new' })), 'closed');
  assert.equal(displayState(mergeRequestOf({ state: '' })), 'closed');
  assert.equal(displayState(mergeRequestOf({ state: 'something_new', draft: true })), 'closed');
  assert.equal(mergeStatusKey(mergeRequestOf({ state: 'something_new', detailed_merge_status: 'mergeable' })), 'not_open');
});

test('mergeStatusKey is not_open unless the merge request is opened or locked, otherwise detailed_merge_status as it is', () => {
  const cases: Array<[Partial<GlMergeRequestDetail>, string]> = [
    [{ state: 'opened', detailed_merge_status: 'mergeable' }, 'mergeable'],
    [{ state: 'locked', detailed_merge_status: 'checking' }, 'checking'],
    [{ state: 'opened', detailed_merge_status: 'ci_must_pass' }, 'ci_must_pass'],
    [{ state: 'opened', detailed_merge_status: 'a_key_from_a_newer_gitlab' }, 'a_key_from_a_newer_gitlab'],
    [{ state: 'opened', draft: true, detailed_merge_status: 'draft_status' }, 'draft_status'],
    [{ state: 'merged', detailed_merge_status: 'mergeable' }, 'not_open'],
    [{ state: 'closed', detailed_merge_status: 'mergeable' }, 'not_open'],
    [{ state: 'merged' }, 'not_open'],
    [{ state: 'closed', has_conflicts: true, merge_status: 'cannot_be_merged' }, 'not_open'],
  ];
  for (const [over, expected] of cases) assert.equal(mergeStatusKey(mergeRequestOf(over)), expected, JSON.stringify(over));
});

test('mergeStatusKey without detailed_merge_status falls back to has_conflicts, then merge_status (§9.5 legacy fallback)', () => {
  const legacy: Array<[Partial<GlMergeRequestDetail>, string]> = [
    // 1. has_conflicts true -> conflict, whatever merge_status says
    [{ has_conflicts: true }, 'conflict'],
    [{ has_conflicts: true, merge_status: 'can_be_merged' }, 'conflict'],
    [{ has_conflicts: true, merge_status: 'cannot_be_merged' }, 'conflict'],
    [{ has_conflicts: true, merge_status: 'checking' }, 'conflict'],
    // 2. can_be_merged -> no_conflicts
    [{ merge_status: 'can_be_merged' }, 'no_conflicts'],
    [{ has_conflicts: false, merge_status: 'can_be_merged' }, 'no_conflicts'],
    // 3. cannot_be_merged -> conflict
    [{ merge_status: 'cannot_be_merged' }, 'conflict'],
    [{ has_conflicts: false, merge_status: 'cannot_be_merged' }, 'conflict'],
    // 4. anything else -> unchecked
    [{ merge_status: 'unchecked' }, 'unchecked'],
    [{ merge_status: 'checking' }, 'unchecked'],
    [{ merge_status: 'cannot_be_merged_recheck' }, 'unchecked'],
    [{ merge_status: 'something_new' }, 'unchecked'],
    [{ merge_status: '' }, 'unchecked'],
    [{ has_conflicts: false }, 'unchecked'],
    [{}, 'unchecked'],
  ];
  for (const [over, expected] of legacy) {
    assert.equal(mergeStatusKey(mergeRequestOf({ detailed_merge_status: undefined, ...over })), expected, JSON.stringify(over));
    // an empty or null detailed_merge_status is as good as a missing one
    assert.equal(mergeStatusKey(mergeRequestOf({ detailed_merge_status: '', ...over })), expected, `"" ${JSON.stringify(over)}`);
    assert.equal(mergeStatusKey(mergeRequestOf({ detailed_merge_status: null as unknown as undefined, ...over })), expected, `null ${JSON.stringify(over)}`);
  }
});

test('mergeStatusKey legacy step 0: a draft is draft_status before conflicts and merge_status are looked at (§9.5, F13)', () => {
  const draft: Array<[Partial<GlMergeRequestDetail>, string]> = [
    [{ draft: true }, 'draft_status'],
    [{ work_in_progress: true }, 'draft_status'],
    [{ draft: true, work_in_progress: true }, 'draft_status'],
    [{ draft: true, merge_status: 'can_be_merged' }, 'draft_status'],
    [{ draft: true, merge_status: 'cannot_be_merged' }, 'draft_status'],
    [{ draft: true, has_conflicts: true }, 'draft_status'],
    [{ work_in_progress: true, has_conflicts: true, merge_status: 'cannot_be_merged' }, 'draft_status'],
    [{ state: 'locked', draft: true, merge_status: 'can_be_merged' }, 'draft_status'],
    // flagged false is not a draft: the old rules apply
    [{ draft: false, work_in_progress: false, merge_status: 'can_be_merged' }, 'no_conflicts'],
    [{ draft: false, has_conflicts: true }, 'conflict'],
  ];
  for (const [over, expected] of draft) {
    for (const detailed of [undefined, '', null as unknown as undefined]) {
      assert.equal(mergeStatusKey(mergeRequestOf({ detailed_merge_status: detailed, ...over })), expected, `${String(detailed)} ${JSON.stringify(over)}`);
    }
  }
});

test('mergeStatusKey: a draft that is not open stays not_open, and a detailed status stays as it is (step 0 is legacy only)', () => {
  assert.equal(mergeStatusKey(mergeRequestOf({ state: 'merged', draft: true })), 'not_open');
  assert.equal(mergeStatusKey(mergeRequestOf({ state: 'closed', work_in_progress: true, merge_status: 'can_be_merged' })), 'not_open');
  assert.equal(mergeStatusKey(mergeRequestOf({ draft: true, detailed_merge_status: 'mergeable' })), 'mergeable');
  assert.equal(mergeStatusKey(mergeRequestOf({ work_in_progress: true, detailed_merge_status: 'ci_must_pass' })), 'ci_must_pass');
});

test('mergeStatusKey: detailed_merge_status wins over the legacy fields when it is there', () => {
  assert.equal(mergeStatusKey(mergeRequestOf({ detailed_merge_status: 'mergeable', has_conflicts: true, merge_status: 'cannot_be_merged' })), 'mergeable');
  assert.equal(mergeStatusKey(mergeRequestOf({ detailed_merge_status: 'checking', merge_status: 'can_be_merged' })), 'checking');
});

// ---------------------------------------------------------------------------------------------
// be-3: commits, approvals and the full loader (spec §7.2, §7.3)
// ---------------------------------------------------------------------------------------------

const COMMITS_PATH = (fake: FakeGitLab, project = '42'): string => `${fake.apiPath}/projects/${project}/merge_requests/510/commits`;
const APPROVALS_PATH = (fake: FakeGitLab, project = '42'): string => `${fake.apiPath}/projects/${project}/merge_requests/510/approvals`;

test('listMergeRequestCommits sends one GET with per_page and page=1, and the token', async () => {
  await withFake(async (fake) => {
    fake.route('GET', COMMITS_PATH(fake), { json: COMMITS });
    const page = await clientFor(fake).listMergeRequestCommits(42, 510, 20);
    assert.deepEqual(describeRequests(fake), ['GET /api/v4/projects/42/merge_requests/510/commits?page=1&per_page=20']);
    assert.equal(fake.requests[0].headers['private-token'], TOKEN);
    assert.deepEqual(page.items.map((c) => c.title), ['Commit number 3', 'Commit number 2', 'Commit number 1']);
    assert.equal(page.items[0].short_id, '03f0e1d2');
    assert.equal(page.more, false);
  });
});

test('listMergeRequestCommits asks for 20 by default and for the page size it is given', async () => {
  await withFake(async (fake) => {
    fake.route('GET', /.*/, { json: [] });
    const client = clientFor(fake);
    await client.listMergeRequestCommits(42, 510);
    await client.listMergeRequestCommits(42, 510, 5);
    await client.listMergeRequestCommits(42, 510, 100);
    assert.deepEqual(fake.requests.map((r) => r.query.get('per_page')), ['20', '5', '100']);
    assert.ok(fake.requests.every((r) => r.query.get('page') === '1'));
  });
});

test('listMergeRequestCommits reports more only when x-next-page is there and not empty', async () => {
  await withFake(async (fake) => {
    let reply: FakeReply = { json: COMMITS, headers: { 'x-next-page': '2' } };
    fake.route('GET', COMMITS_PATH(fake), () => reply);
    const client = clientFor(fake);
    assert.equal((await client.listMergeRequestCommits(42, 510)).more, true);
    reply = { json: COMMITS };
    assert.equal((await client.listMergeRequestCommits(42, 510)).more, false, 'no header');
    reply = { json: COMMITS, headers: { 'x-next-page': '' } };
    assert.equal((await client.listMergeRequestCommits(42, 510)).more, false, 'empty header');
    // x-total-pages and x-total say nothing: only x-next-page does
    reply = { json: COMMITS, headers: { 'x-total-pages': '3', 'x-total': '50', 'x-page': '1' } };
    assert.equal((await client.listMergeRequestCommits(42, 510)).more, false, 'other pagination headers');
  });
});

test('listMergeRequestCommits encodes a project path as one segment and keeps a sub-path install\'s base path', async () => {
  await withFake(
    async (fake) => {
      fake.route('GET', /.*/, { json: [] });
      await clientFor(fake).listMergeRequestCommits('acme/sub/api', 510);
      await clientFor(fake).listMergeRequestCommits('acme/ä?#%', 4);
      assert.deepEqual(fake.requests.map((r) => r.path), [
        '/gitlab/api/v4/projects/acme%2Fsub%2Fapi/merge_requests/510/commits',
        '/gitlab/api/v4/projects/acme%2F%C3%A4%3F%23%25/merge_requests/4/commits',
      ]);
    },
    { basePath: '/gitlab' },
  );
});

test('listMergeRequestCommits throws before any request for a bad iid, project or page size', async () => {
  await withFake(async (fake) => {
    fake.route('GET', /.*/, { json: [] });
    const client = clientFor(fake);
    for (const iid of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(client.listMergeRequestCommits('acme/api', iid), `iid ${iid}`);
    }
    for (const project of ['', '   ', 0, -5, 2.5, Number.NaN]) {
      await assert.rejects(client.listMergeRequestCommits(project, 1), `project ${String(project)}`);
    }
    for (const perPage of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(client.listMergeRequestCommits('acme/api', 1, perPage), `perPage ${perPage}`);
    }
    assert.deepEqual(fake.requests, [], 'nothing reached the server');
  });
});

test('listMergeRequestCommits rejects with the GitLabError of the request, and with unreadable for a body that is not a list', async () => {
  await withFake(async (fake) => {
    fake.route('GET', COMMITS_PATH(fake), { status: 500, json: { message: 'boom' } });
    const e = await rejection(clientFor(fake).listMergeRequestCommits(42, 510));
    assert.ok(e instanceof GitLabError);
    assert.equal(e.kind, 'http');
    assert.equal(e.status, 500);
  });
  for (const json of [{}, { message: 'x' }, null, 'text', 7]) {
    await withFake(async (fake) => {
      fake.route('GET', COMMITS_PATH(fake), { json });
      const e = await rejection(clientFor(fake).listMergeRequestCommits(42, 510));
      assert.ok(e instanceof GitLabError, JSON.stringify(json));
      assert.equal(e.kind, 'unreadable', JSON.stringify(json));
      assert.equal(e.message, 'GitLab sent a response that could not be read');
    });
  }
});

test('getMergeRequestApprovals sends one GET with no query, and returns the body', async () => {
  await withFake(async (fake) => {
    fake.route('GET', APPROVALS_PATH(fake), { json: { approved: true, approved_by: [{ user: BOB }] } });
    const approvals = await clientFor(fake).getMergeRequestApprovals(42, 510);
    assert.deepEqual(approvals, { approved: true, approved_by: [{ user: BOB }] });
    assert.deepEqual(describeRequests(fake), ['GET /api/v4/projects/42/merge_requests/510/approvals']);
    assert.equal(fake.requests[0].headers['private-token'], TOKEN);
  });
  await withFake(async (fake) => {
    fake.route('GET', APPROVALS_PATH(fake, 'acme%2Fsub%2Fapi'), { json: { approved_by: [] } });
    assert.deepEqual(await clientFor(fake).getMergeRequestApprovals('acme/sub/api', 510), { approved_by: [] });
  });
});

test('getMergeRequestApprovals gives undefined for every failure of the request, and never throws', async () => {
  const failures: Array<[string, FakeReply]> = [
    ['401', { status: 401, json: { message: '401 Unauthorized' } }],
    ['403', { status: 403, json: { message: '403 Forbidden' } }],
    ['404', { status: 404, json: { message: '404 Not found' } }],
    ['429', { status: 429, json: { message: 'slow down' } }],
    ['500', { status: 500, json: { message: 'boom' } }],
    ['html', { body: '<html>sign in</html>', headers: { 'content-type': 'text/html' } }],
    ['no content type', {}],
    ['broken json', { body: '{not json', headers: { 'content-type': 'application/json' } }],
    ['302 without a location', { status: 302 }],
  ];
  for (const [name, reply] of failures) {
    await withFake(async (fake) => {
      fake.route('GET', APPROVALS_PATH(fake), reply);
      assert.equal(await clientFor(fake).getMergeRequestApprovals(42, 510), undefined, name);
    });
  }
});

test('getMergeRequestApprovals gives undefined for a redirect to another origin, and that origin sees no token', async () => {
  await withFake(async (instance) => {
    await withFake(async (other) => {
      other.route('GET', /.*/, { json: { approved_by: [{ user: BOB }] } });
      instance.route('GET', APPROVALS_PATH(instance), { status: 302, headers: { location: `${other.baseUrl}/api/v4/projects/42/merge_requests/510/approvals` } });
      assert.equal(await clientFor(instance).getMergeRequestApprovals(42, 510), undefined);
      assert.deepEqual(other.requests, [], 'the other origin was not contacted');
    });
  });
});

test('getMergeRequestApprovals gives undefined when the connection fails or times out', async () => {
  const closedUrl = await withFake(async (fake) => fake.baseUrl);
  assert.equal(await new GitLabClient(closedUrl, TOKEN).getMergeRequestApprovals(42, 510), undefined, 'refused');
  const server: Server = createServer(() => undefined); // never answers
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const { port } = server.address() as AddressInfo;
    assert.equal(await new GitLabClient(`http://127.0.0.1:${port}`, TOKEN, 200).getMergeRequestApprovals(42, 510), undefined, 'timeout');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test('getMergeRequestApprovals gives undefined for a body that is not an approvals object with an approved_by list', async () => {
  for (const json of [null, [], 'text', 7, {}, { approved: true }, { approved_by: null }, { approved_by: 'bob' }, { approved_by: {} }]) {
    await withFake(async (fake) => {
      fake.route('GET', APPROVALS_PATH(fake), { json });
      assert.equal(await clientFor(fake).getMergeRequestApprovals(42, 510), undefined, JSON.stringify(json));
    });
  }
});

test('getMergeRequestApprovals throws before any request for a bad iid or project: that is a caller bug, not a failed request', async () => {
  await withFake(async (fake) => {
    fake.route('GET', /.*/, { json: { approved_by: [] } });
    const client = clientFor(fake);
    for (const iid of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) await assert.rejects(client.getMergeRequestApprovals('acme/api', iid), `iid ${iid}`);
    for (const project of ['', '   ', 0, -5, 2.5]) await assert.rejects(client.getMergeRequestApprovals(project, 1), `project ${String(project)}`);
    assert.deepEqual(fake.requests, []);
  });
});

test('loadMergeRequestDetail sends the merge request first, then commits, approvals, notes and the pipeline\'s jobs, all GETs with the token', async () => {
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: PIPELINE });
    serveRest(fake, 'acme%2Fsub%2Fapi');
    await loadMergeRequestDetail(clientFor(fake), { project: 'acme/sub/api', iid: 510 });
    const requests = describeRequests(fake);
    assert.equal(requests[0], 'GET /api/v4/projects/acme%2Fsub%2Fapi/merge_requests/510?render_html=true&with_merge_status_recheck=true');
    assert.deepEqual(
      [...requests.slice(1)].sort(),
      [
        'GET /api/v4/projects/acme%2Fsub%2Fapi/merge_requests/510/approvals',
        'GET /api/v4/projects/acme%2Fsub%2Fapi/merge_requests/510/commits?page=1&per_page=20',
        'GET /api/v4/projects/acme%2Fsub%2Fapi/merge_requests/510/notes?order_by=created_at&page=1&per_page=100&sort=desc',
        // the pipeline's own project (a fork: 99), not the merge request's project 42
        'GET /api/v4/projects/99/pipelines/5001/jobs?page=1&per_page=100',
      ].sort(),
    );
    assert.ok(fake.requests.every((r) => r.method === 'GET' && r.headers['private-token'] === TOKEN));
  });
});

test('loadMergeRequestDetail asks for commits and approvals with the project as it was given: an id stays an id', async () => {
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: null });
    serveRest(fake, '42');
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.deepEqual(
      [...describeRequests(fake).slice(1)].sort(),
      ['GET /api/v4/projects/42/merge_requests/510/approvals', 'GET /api/v4/projects/42/merge_requests/510/commits?page=1&per_page=20', 'GET /api/v4/projects/42/merge_requests/510/notes?order_by=created_at&page=1&per_page=100&sort=desc'],
    );
    assert.equal(loaded.commits.length, 3);
    assert.deepEqual(loaded.approvedBy, [BOB]);
  });
});

test('loadMergeRequestDetail on a sub-path install keeps every request under the sub-path', async () => {
  await withFake(
    async (fake) => {
      serveMr(fake, { head_pipeline: PIPELINE });
      serveRest(fake, 'acme%2Fsub%2Fapi');
      const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 'acme/sub/api', iid: 510 });
      assert.equal(fake.requests.length, 5);
      assert.ok(fake.requests.every((r) => r.path.startsWith('/gitlab/api/v4/projects/')));
      assert.equal(loaded.jobs.length, 3);
      assert.equal(loaded.commits.length, 3);
    },
    { basePath: '/gitlab' },
  );
});

test('loadMergeRequestDetail requests commits, approvals, notes and jobs in parallel, once the merge request has answered', async () => {
  // The four answers are held back until all four requests are in. A loader that asked one after the other would
  // wait for an answer that never comes, and the client's own timeout would turn that into errors.
  const held: Array<() => void> = [];
  const log: string[] = [];
  let mrAnswered = false;
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    const send = (json: unknown, headers: Record<string, string> = {}): void => {
      res.writeHead(200, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(json));
    };
    if (path.endsWith('/merge_requests/510')) {
      log.push('mr');
      res.on('finish', () => {
        mrAnswered = true;
      });
      send(mrBody({ web_url: 'https://gitlab.example.com/acme/sub/api/-/merge_requests/510', head_pipeline: PIPELINE }));
      return;
    }
    log.push(mrAnswered ? 'after-mr' : 'BEFORE-MR');
    held.push(() => {
      if (path.endsWith('/commits')) send(COMMITS);
      else if (path.endsWith('/approvals')) send({ approved_by: [{ user: BOB }] });
      else if (path.endsWith('/notes')) send(NOTES);
      else send(JOBS);
    });
    if (held.length === 4) for (const release of held) release();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const { port } = server.address() as AddressInfo;
    const loaded = await loadMergeRequestDetail(new GitLabClient(`http://127.0.0.1:${port}`, TOKEN, 1500), { project: 42, iid: 510 });
    assert.deepEqual(log, ['mr', 'after-mr', 'after-mr', 'after-mr', 'after-mr']);
    assert.equal(loaded.notesError, undefined);
    assert.deepEqual(loaded.notes?.map((n) => n.id), [901, 903]);
    assert.equal(loaded.commitsError, undefined);
    assert.equal(loaded.jobsError, undefined);
    assert.equal(loaded.commits.length, 3);
    assert.equal(loaded.jobs.length, 3);
    assert.deepEqual(loaded.approvedBy, [BOB]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

test('loadMergeRequestDetail: a failed commits request sets commitsError and leaves the rest', async () => {
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: PIPELINE });
    serveRest(fake, '42', { commits: { status: 500, json: { message: 'boom' } } });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.equal(loaded.commitsError, 'GitLab server error (HTTP 500): boom');
    assert.deepEqual(loaded.commits, []);
    assert.equal(loaded.moreCommits, false);
    assert.equal(loaded.jobsError, undefined);
    assert.equal(loaded.jobs.length, 3);
    assert.deepEqual(loaded.approvedBy, [BOB]);
    assert.equal(loaded.mr.iid, 510);
    assert.deepEqual(loaded.pipeline, PIPELINE);
  });
});

test('loadMergeRequestDetail: commitsError says what went wrong for each kind of failure', async () => {
  const cases: Array<[string, FakeReply, string]> = [
    ['403', { status: 403, json: { message: '403 Forbidden' } }, 'Not allowed (HTTP 403): 403 Forbidden'],
    ['404', { status: 404, json: { message: '404 Not found' } }, 'Not found (HTTP 404): 404 Not found'],
    ['html', { body: '<html>sign in</html>', headers: { 'content-type': 'text/html' } }, 'Expected JSON but got text/html — the URL may not be GitLab, or SSO / Cloudflare Access is in the way'],
    ['broken json', { body: '{not json', headers: { 'content-type': 'application/json' } }, 'GitLab sent a response that could not be read'],
    ['not a list', { json: { commits: [] } }, 'GitLab sent a response that could not be read'],
  ];
  for (const [name, commits, message] of cases) {
    await withFake(async (fake) => {
      serveMr(fake, { head_pipeline: null });
      serveRest(fake, '42', { commits });
      const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
      assert.equal(loaded.commitsError, message, name);
      assert.deepEqual(loaded.commits, [], name);
      assert.equal(loaded.moreCommits, false, name);
    });
  }
});

test('loadMergeRequestDetail: a commits request redirected to another origin is a commitsError, and that origin sees no token', async () => {
  await withFake(async (instance) => {
    await withFake(async (other) => {
      other.route('GET', /.*/, { json: COMMITS });
      serveMr(instance, { head_pipeline: null });
      serveRest(instance, '42');
      instance.route('GET', COMMITS_PATH(instance), { status: 302, headers: { location: `${other.baseUrl}/api/v4/projects/42/merge_requests/510/commits` } });
      const loaded = await loadMergeRequestDetail(clientFor(instance), { project: 42, iid: 510 });
      assert.match(loaded.commitsError ?? '', /^Redirected to 127\.0\.0\.1:\d+ — the token is not sent there/);
      assert.deepEqual(loaded.approvedBy, [BOB], 'the rest still loaded');
      assert.deepEqual(other.requests, [], 'the other origin was not contacted');
    });
  });
});

test('loadMergeRequestDetail: more than one page of commits sets moreCommits and keeps the first page', async () => {
  await withFake(async (fake) => {
    const twenty = Array.from({ length: 20 }, (_, i) => commitOf(i + 1));
    serveMr(fake, { head_pipeline: null });
    serveRest(fake, '42', { commits: { json: twenty, headers: { 'x-next-page': '2' } } });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.equal(loaded.commits.length, 20);
    assert.equal(loaded.moreCommits, true);
    assert.equal(loaded.commitsError, undefined);
    assert.equal(fake.requests.filter((r) => r.path.endsWith('/commits')).length, 1, 'only the first page is requested');
  });
});

test('loadMergeRequestDetail: a failed jobs request sets jobsError and leaves the rest', async () => {
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: PIPELINE });
    serveRest(fake, '42', { jobs: { status: 403, json: { message: '403 Forbidden' } } });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.equal(loaded.jobsError, 'Not allowed (HTTP 403): 403 Forbidden');
    assert.deepEqual(loaded.jobs, []);
    assert.deepEqual(loaded.pipeline, PIPELINE, 'the pipeline itself is still known');
    assert.equal(loaded.commitsError, undefined);
    assert.equal(loaded.commits.length, 3);
    assert.deepEqual(loaded.approvedBy, [BOB]);
  });
});

test('loadMergeRequestDetail: a failure on a later page of jobs is a jobsError, with none of the jobs of the first page', async () => {
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: PIPELINE });
    serveRest(fake, '42', {});
    fake.route('GET', `${fake.apiPath}/projects/99/pipelines/5001/jobs`, (req) =>
      req.query.get('page') === '2' ? { status: 500, json: { message: 'boom' } } : { json: JOBS, headers: { 'x-next-page': '2' } },
    );
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.equal(loaded.jobsError, 'GitLab server error (HTTP 500): boom');
    assert.deepEqual(loaded.jobs, []);
  });
});

test('loadMergeRequestDetail: every page of jobs is loaded', async () => {
  await withFake(async (fake) => {
    const jobs = Array.from({ length: 150 }, (_, i) => jobOf(1000 + i, `job-${i}`, 'test'));
    serveMr(fake, { head_pipeline: PIPELINE });
    serveRest(fake, '42');
    fake.route('GET', `${fake.apiPath}/projects/99/pipelines/5001/jobs`, (req) =>
      req.query.get('page') === '2' ? { json: jobs.slice(100) } : { json: jobs.slice(0, 100), headers: { 'x-next-page': '2' } },
    );
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.equal(loaded.jobs.length, 150);
    assert.deepEqual(fake.requests.filter((r) => r.path.endsWith('/jobs')).map((r) => r.query.get('page')), ['1', '2']);
  });
});

test('loadMergeRequestDetail: any failure of approvals leaves approvedBy undefined, with no error anywhere', async () => {
  const failures: Array<[string, FakeReply]> = [
    ['401', { status: 401, json: { message: '401 Unauthorized' } }],
    ['403', { status: 403, json: { message: '403 Forbidden' } }],
    ['404', { status: 404, json: { message: '404 Not found' } }],
    ['500', { status: 500, json: { message: 'boom' } }],
    ['html', { body: '<html>sign in</html>', headers: { 'content-type': 'text/html' } }],
    ['broken json', { body: '{not json', headers: { 'content-type': 'application/json' } }],
    ['no approved_by list', { json: { approved: true } }],
  ];
  for (const [name, approvals] of failures) {
    await withFake(async (fake) => {
      serveMr(fake, { head_pipeline: PIPELINE });
      serveRest(fake, '42', { approvals });
      const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
      assert.equal(loaded.approvedBy, undefined, name);
      assert.equal(loaded.commitsError, undefined, name);
      assert.equal(loaded.jobsError, undefined, name);
      assert.equal(loaded.commits.length, 3, name);
      assert.equal(loaded.jobs.length, 3, name);
    });
  }
});

test('loadMergeRequestDetail: approvedBy is the users of approved_by, an empty list when nobody approved, and skips entries without a user', async () => {
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: null });
    serveRest(fake, '42', { approvals: { json: { approved: false, approved_by: [] } } });
    assert.deepEqual((await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 })).approvedBy, []);
  });
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: null });
    serveRest(fake, '42', { approvals: { json: { approved_by: [{ user: BOB }, { user: JANE }] } } });
    assert.deepEqual((await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 })).approvedBy, [BOB, JANE]);
  });
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: null });
    serveRest(fake, '42', { approvals: { json: { approved_by: [{ user: BOB }, {}, null, { user: null }, { user: 'jane' }] } } });
    assert.deepEqual((await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 })).approvedBy, [BOB]);
  });
});

// F27: whatever GitLab, a proxy or an API change puts in a list, nothing downstream ever meets a null or a non-object entry.
// Not objects: null, strings, numbers, booleans and arrays. The expected lists are written out, not derived.
const NOT_OBJECTS = [null, 'jane', 7, true, ['x']];

test('loadMergeRequestDetail: commits and jobs drop entries that are not objects and keep the others in order', async () => {
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: PIPELINE });
    serveRest(fake, '42', {
      commits: { json: [commitOf(3), ...NOT_OBJECTS, commitOf(2), null, commitOf(1)] },
      jobs: { json: [null, jobOf(7001, 'lint', 'test'), ...NOT_OBJECTS, jobOf(7003, 'build', 'build')] },
    });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.deepEqual(loaded.commits.map((c) => c.short_id), ['03f0e1d2', '02f0e1d2', '01f0e1d2']);
    assert.deepEqual(loaded.jobs.map((j) => j.id), [7001, 7003]);
    assert.equal(loaded.moreCommits, false);
    assert.equal(loaded.commitsError, undefined);
    assert.equal(loaded.jobsError, undefined);
  });
});

test('loadMergeRequestDetail: a null entry on any page of jobs is dropped, and so is one in a page of commits that has more', async () => {
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: PIPELINE });
    serveRest(fake, '42', { commits: { json: [commitOf(3), null, commitOf(2)], headers: { 'x-next-page': '2' } } });
    fake.route('GET', `${fake.apiPath}/projects/99/pipelines/5001/jobs`, (req) =>
      req.query.get('page') === '2'
        ? { json: [null, jobOf(3, 'c', 'test')] }
        : { json: [jobOf(1, 'a', 'test'), null, jobOf(2, 'b', 'test')], headers: { 'x-next-page': '2' } },
    );
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.deepEqual(loaded.jobs.map((j) => j.id), [1, 2, 3]);
    assert.deepEqual(loaded.commits.map((c) => c.short_id), ['03f0e1d2', '02f0e1d2']);
    assert.equal(loaded.moreCommits, true);
  });
});

test('loadMergeRequestDetail: approvedBy drops every entry whose user is not an object, and an entry that is not an object', async () => {
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: null });
    serveRest(fake, '42', {
      approvals: {
        json: {
          approved_by: [{ user: BOB }, ...NOT_OBJECTS, ...NOT_OBJECTS.map((user) => ({ user })), {}, { user: JANE }],
        },
      },
    });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.deepEqual(loaded.approvedBy, [BOB, JANE]);
  });
});

test('loadMergeRequestDetail: reviewers and assignees keep only objects, labels keep only strings, in order', async () => {
  await withFake(async (fake) => {
    serveMr(fake, {
      head_pipeline: null,
      reviewers: [BOB, ...NOT_OBJECTS, JANE],
      assignees: [null, JANE, ...NOT_OBJECTS],
      labels: ['bug', null, 7, { name: 'ui' }, 'ui', true, ['x'], '', 'p1'],
    });
    serveRest(fake, '42');
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.deepEqual(loaded.mr.reviewers, [BOB, JANE]);
    assert.deepEqual(loaded.mr.assignees, [JANE]);
    assert.deepEqual(loaded.mr.labels, ['bug', 'ui', '', 'p1']);
  });
});

test('loadMergeRequestDetail: reviewers, assignees and labels that are not lists read as empty lists; absent ones stay absent', async () => {
  for (const value of [null, 'bob', 7, true, { 0: BOB, length: 1 }]) {
    await withFake(async (fake) => {
      serveMr(fake, { head_pipeline: null, reviewers: value, assignees: value, labels: value });
      serveRest(fake, '42');
      const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
      assert.deepEqual([loaded.mr.reviewers, loaded.mr.assignees, loaded.mr.labels], [[], [], []], JSON.stringify(value));
    });
  }
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: null });
    serveRest(fake, '42');
    const { mr } = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.deepEqual(['reviewers' in mr, 'assignees' in mr, 'labels' in mr], [false, false, false]);
  });
});

test('loadMergeRequestDetail: cleaning the lists leaves the rest of the merge request, the pipeline and the project path as they were', async () => {
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: PIPELINE, reviewers: [null, BOB], assignees: [], labels: ['bug'], description: 'Why', milestone: { id: 3, title: 'M1' } });
    serveRest(fake, '42');
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.deepEqual(loaded.mr.assignees, []);
    assert.deepEqual(loaded.mr.labels, ['bug']);
    assert.deepEqual(loaded.mr.milestone, { id: 3, title: 'M1' });
    assert.deepEqual(
      [loaded.mr.iid, loaded.mr.title, loaded.mr.author, loaded.mr.description, loaded.mr.state],
      [510, 'Fix retry button state', JANE, 'Why', 'opened'],
    );
    assert.deepEqual(loaded.pipeline, PIPELINE);
    assert.equal(loaded.projectPath, 'acme/sub/api');
  });
});

test('loadMergeRequestDetail: all three parts failing at once still returns the merge request', async () => {
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: PIPELINE });
    serveRest(fake, '42', {
      commits: { status: 500, json: { message: 'boom' } },
      approvals: { status: 403, json: { message: 'no' } },
      jobs: { body: '<html>sign in</html>', headers: { 'content-type': 'text/html' } },
    });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.equal(loaded.mr.iid, 510);
    assert.equal(loaded.projectPath, 'acme/sub/api');
    assert.deepEqual(loaded.pipeline, PIPELINE);
    assert.equal(loaded.commitsError, 'GitLab server error (HTTP 500): boom');
    assert.match(loaded.jobsError ?? '', /^Expected JSON but got text\/html/);
    assert.equal(loaded.approvedBy, undefined);
    assert.deepEqual([loaded.commits, loaded.jobs, loaded.moreCommits], [[], [], false]);
  });
});

test('loadMergeRequestDetail: with no pipeline no jobs are requested and there is no jobsError', async () => {
  for (const over of [{ head_pipeline: null, pipeline: null }, { head_pipeline: null }, {}]) {
    await withFake(async (fake) => {
      serveMr(fake, over);
      serveRest(fake, '42');
      const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
      assert.equal(loaded.pipeline, undefined, JSON.stringify(over));
      assert.deepEqual(loaded.jobs, [], JSON.stringify(over));
      assert.equal(loaded.jobsError, undefined, JSON.stringify(over));
      assert.ok(!fake.requests.some((r) => r.path.includes('/pipelines/')), `no jobs request: ${JSON.stringify(over)}`);
      assert.equal(fake.requests.length, 4, 'the merge request, commits, approvals and notes');
    });
  }
});

test('loadMergeRequestDetail: head_pipeline gives the jobs, else the older pipeline field does', async () => {
  const OLD = { ...PIPELINE, id: 4000, project_id: 77 };
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: PIPELINE, pipeline: OLD });
    serveRest(fake, '42');
    fake.route('GET', `${fake.apiPath}/projects/77/pipelines/4000/jobs`, { json: [jobOf(1, 'old', 'test')] });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.deepEqual(loaded.pipeline, PIPELINE);
    assert.deepEqual(loaded.jobs.map((j) => j.name), ['lint', 'unit', 'build']);
    assert.ok(!fake.requests.some((r) => r.path.includes('/pipelines/4000/')), 'the older pipeline is not asked for');
  });
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: null, pipeline: OLD });
    serveRest(fake, '42');
    fake.route('GET', `${fake.apiPath}/projects/77/pipelines/4000/jobs`, { json: [jobOf(1, 'old', 'test')] });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.deepEqual(loaded.pipeline, OLD);
    assert.deepEqual(loaded.jobs.map((j) => j.name), ['old']);
  });
});

test('loadMergeRequestDetail: a pipeline with no usable project_id has its jobs asked for in the merge request\'s project', async () => {
  await withFake(async (fake) => {
    const { project_id: _omitted, ...withoutProject } = PIPELINE;
    serveMr(fake, { head_pipeline: withoutProject });
    serveRest(fake, '42');
    fake.route('GET', `${fake.apiPath}/projects/42/pipelines/5001/jobs`, { json: JOBS });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.equal(loaded.jobs.length, 3);
    assert.equal(loaded.jobsError, undefined);
    assert.ok(!fake.requests.some((r) => r.path.includes('undefined')), 'no request has "undefined" in its path');
  });
});

test('loadMergeRequestDetail: a failed merge request request rejects after one request, whatever the other routes would answer', async () => {
  await withFake(async (fake) => {
    serveRest(fake, '42');
    fake.route('GET', `${fake.apiPath}/projects/42/merge_requests/510`, { status: 404, json: { message: '404 Not found' } });
    const e = await rejection(loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 }));
    assert.ok(e instanceof GitLabError);
    assert.equal(e.status, 404);
    assert.equal(fake.requests.length, 1);
  });
});

test('loadMergeRequestDetail: a cross-origin redirect of the merge request request rejects and nothing else is sent', async () => {
  await withFake(async (instance) => {
    await withFake(async (other) => {
      other.route('GET', /.*/, { json: mrBody() });
      instance.route('GET', `${instance.apiPath}/projects/42/merge_requests/510`, { status: 302, headers: { location: `${other.baseUrl}/api/v4/projects/42/merge_requests/510` } });
      const e = await rejection(loadMergeRequestDetail(clientFor(instance), { project: 42, iid: 510 }));
      assert.ok(e instanceof GitLabError);
      assert.equal(e.kind, 'redirect');
      assert.equal(instance.requests.length, 1);
      assert.deepEqual(other.requests, []);
    });
  });
});

test('loadMergeRequestDetail: fetchedAt is taken when the load is complete, not when it started', async () => {
  await withFake(async (fake) => {
    serveMr(fake, { head_pipeline: PIPELINE });
    serveRest(fake, '42');
    let answeredAt = 0;
    fake.route('GET', `${fake.apiPath}/projects/99/pipelines/5001/jobs`, () => {
      answeredAt = Date.now();
      return { json: JOBS };
    });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 42, iid: 510 });
    assert.ok(answeredAt > 0);
    assert.ok(loaded.fetchedAt >= answeredAt, 'not before the last answer was sent');
  });
});

// ---------------------------------------------------------------------------------------------
// be-4: the three groups of the Merge Requests view and the dashboard URL (spec §7.2, R8)
// ---------------------------------------------------------------------------------------------

/** The query exactly as it went over the wire: names, values and their order (spec §7.2 lists them in this order). */
const wireQuery = (fake: FakeGitLab, index = fake.requests.length - 1): Array<[string, string]> => [...fake.requests[index].query];

const GROUP_QUERIES: Array<{ group: MergeRequestGroup; query: Array<[string, string]> }> = [
  {
    group: 'review_requested',
    query: [['scope', 'all'], ['reviewer_username', 'jane'], ['state', 'opened'], ['order_by', 'updated_at'], ['sort', 'desc'], ['per_page', '20']],
  },
  {
    group: 'assigned',
    query: [['scope', 'assigned_to_me'], ['state', 'opened'], ['order_by', 'updated_at'], ['sort', 'desc'], ['per_page', '20']],
  },
  {
    group: 'created',
    query: [['scope', 'created_by_me'], ['state', 'opened'], ['order_by', 'updated_at'], ['sort', 'desc'], ['per_page', '20']],
  },
];

/** A merge request of a list: what the types require, and nothing that only the detail has. */
const listItem = (n: number): Record<string, unknown> => {
  const { description: _d, ...item } = mrBody({ id: 9000 + n, iid: n, title: `Merge request ${n}` }) as Record<string, unknown>;
  return item;
};

test('listMyMergeRequests sends the exact query of §7.2 for each group, as one GET with the token', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/merge_requests`, { json: [listItem(1)] });
    const client = clientFor(fake);
    for (const { group, query } of GROUP_QUERIES) {
      const page = await client.listMyMergeRequests(group, 'jane', 20);
      assert.equal(page.items.length, 1, group);
      assert.deepEqual(wireQuery(fake), query, group);
      const request = fake.requests[fake.requests.length - 1];
      assert.equal(request.method, 'GET', group);
      assert.equal(request.path, '/api/v4/merge_requests', group);
      assert.equal(request.headers['private-token'], TOKEN, group);
    }
    assert.equal(fake.requests.length, 3, 'one request per call');
  });
});

test('listMyMergeRequests asks for 20 by default, and for the page size it is given', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/merge_requests`, { json: [] });
    const client = clientFor(fake);
    for (const { group } of GROUP_QUERIES) {
      await client.listMyMergeRequests(group, 'jane');
      assert.equal(wireQuery(fake).find(([k]) => k === 'per_page')?.[1], '20', `${group} default`);
      await client.listMyMergeRequests(group, 'jane', 5);
      assert.equal(wireQuery(fake).find(([k]) => k === 'per_page')?.[1], '5', `${group} given`);
      assert.equal(wireQuery(fake).at(-1)?.[0], 'per_page', 'still the last parameter');
    }
  });
});

test('listMyMergeRequests sends the username only for the review group, as one encoded value that adds no parameter', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/merge_requests`, { json: [] });
    const client = clientFor(fake);
    for (const username of ['jane', 'jane.doe-2_x', 'ja ne&scope=all', 'jä#ne?x=1', 'a+b%20c']) {
      await client.listMyMergeRequests('review_requested', username, 20);
      const query = wireQuery(fake);
      assert.equal(query.length, 6, username);
      assert.deepEqual(query.map(([k]) => k), ['scope', 'reviewer_username', 'state', 'order_by', 'sort', 'per_page'], username);
      assert.equal(query[0][1], 'all', username);
      assert.equal(query[1][1], username, `the value is the username, whatever characters it has: ${username}`);
    }
    // the other groups say who "me" is with the token, so the username is not part of the request
    await client.listMyMergeRequests('assigned', 'jane', 20);
    await client.listMyMergeRequests('created', 'jane', 20);
    for (const index of [fake.requests.length - 2, fake.requests.length - 1]) {
      assert.ok(!wireQuery(fake, index).some(([k, v]) => k.includes('username') || v === 'jane'), JSON.stringify(wireQuery(fake, index)));
    }
  });
});

test('listMyMergeRequests: more is true only when x-next-page is there and not empty; the items are as GitLab sent them', async () => {
  await withFake(async (fake) => {
    const twenty = Array.from({ length: 20 }, (_, i) => listItem(100 + i));
    let reply: FakeReply = { json: twenty, headers: { 'x-next-page': '2' } };
    fake.route('GET', `${fake.apiPath}/merge_requests`, () => reply);
    const client = clientFor(fake);

    const withNext = await client.listMyMergeRequests('assigned', 'jane', 20);
    assert.equal(withNext.items.length, 20);
    assert.equal(withNext.more, true);
    assert.deepEqual(withNext.items, twenty, 'items unchanged, in order');

    reply = { json: twenty };
    assert.equal((await client.listMyMergeRequests('assigned', 'jane', 20)).more, false, 'no header');
    reply = { json: twenty, headers: { 'x-next-page': '' } };
    assert.equal((await client.listMyMergeRequests('assigned', 'jane', 20)).more, false, 'empty header');
    reply = { json: [], headers: { 'x-total-pages': '5', 'x-total': '100' } };
    const empty = await client.listMyMergeRequests('created', 'jane', 20);
    assert.deepEqual(empty, { items: [], more: false }, 'other pagination headers say nothing');
  });
});

test('listMyMergeRequests on a sub-path install keeps the base path before /api/v4', async () => {
  await withFake(
    async (fake) => {
      fake.route('GET', /.*/, { json: [] });
      await clientFor(fake).listMyMergeRequests('created', 'jane');
      assert.equal(fake.requests[0].path, '/gitlab/api/v4/merge_requests');
    },
    { basePath: '/gitlab' },
  );
});

test('listMyMergeRequests throws before any request for a bad page size, an empty review username or an unknown group', async () => {
  await withFake(async (fake) => {
    fake.route('GET', /.*/, { json: [] });
    const client = clientFor(fake);
    for (const perPage of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      await assert.rejects(client.listMyMergeRequests('assigned', 'jane', perPage), `perPage ${perPage}`);
    }
    for (const username of ['', '   ']) {
      await assert.rejects(client.listMyMergeRequests('review_requested', username, 20), `review username ${JSON.stringify(username)}`);
    }
    for (const group of ['', 'all', 'ASSIGNED', 'constructor', '__proto__']) {
      await assert.rejects(client.listMyMergeRequests(group as MergeRequestGroup, 'jane', 20), `group ${group}`);
    }
    assert.deepEqual(fake.requests, [], 'nothing reached the server');
    // the username is not used by the other groups, so an empty one is not an error there
    await client.listMyMergeRequests('assigned', '', 20);
    await client.listMyMergeRequests('created', '', 20);
    assert.equal(fake.requests.length, 2);
  });
});

test('listMyMergeRequests rejects with the GitLabError of the request, and with unreadable for a body that is not a list', async () => {
  for (const status of [401, 403, 404, 500]) {
    await withFake(async (fake) => {
      fake.route('GET', `${fake.apiPath}/merge_requests`, { status, json: { message: `${status}` } });
      const e = await rejection(clientFor(fake).listMyMergeRequests('created', 'jane'));
      assert.ok(e instanceof GitLabError);
      assert.equal(e.status, status);
      assert.equal(e.kind, 'http');
    });
  }
  for (const json of [{}, { message: 'x' }, null, 'text', 7]) {
    await withFake(async (fake) => {
      fake.route('GET', `${fake.apiPath}/merge_requests`, { json });
      const e = await rejection(clientFor(fake).listMyMergeRequests('created', 'jane'));
      assert.ok(e instanceof GitLabError, JSON.stringify(json));
      assert.equal(e.kind, 'unreadable', JSON.stringify(json));
    });
  }
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/merge_requests`, { body: '<html>sign in</html>', headers: { 'content-type': 'text/html' } });
    const e = await rejection(clientFor(fake).listMyMergeRequests('created', 'jane'));
    assert.ok(e instanceof GitLabError);
    assert.equal(e.kind, 'notJson');
  });
});

test('listMyMergeRequests refuses a redirect to another origin, and that origin sees no token', async () => {
  await withFake(async (instance) => {
    await withFake(async (other) => {
      other.route('GET', /.*/, { json: [listItem(1)] });
      instance.route('GET', `${instance.apiPath}/merge_requests`, { status: 302, headers: { location: `${other.baseUrl}/api/v4/merge_requests` } });
      const e = await rejection(clientFor(instance).listMyMergeRequests('review_requested', 'jane'));
      assert.ok(e instanceof GitLabError);
      assert.equal(e.kind, 'redirect');
      assert.deepEqual(other.requests, []);
    });
  });
});

test('dashboardUrl is the dashboard filtered by reviewer, assignee or author, for opened merge requests (R8)', () => {
  const base = 'https://gitlab.example.com';
  assert.equal(dashboardUrl(base, 'review_requested', 'jane'), 'https://gitlab.example.com/dashboard/merge_requests?state=opened&reviewer_username=jane');
  assert.equal(dashboardUrl(base, 'assigned', 'jane'), 'https://gitlab.example.com/dashboard/merge_requests?state=opened&assignee_username=jane');
  assert.equal(dashboardUrl(base, 'created', 'jane'), 'https://gitlab.example.com/dashboard/merge_requests?state=opened&author_username=jane');
});

test('dashboardUrl takes the base URL as the account stores it or as it was typed, and keeps a sub-path install\'s sub-path', () => {
  const expected = 'https://gitlab.example.com/dashboard/merge_requests?state=opened&author_username=jane';
  for (const base of ['https://gitlab.example.com', 'https://gitlab.example.com/', 'https://gitlab.example.com//', 'https://gitlab.example.com/api/v4', 'gitlab.example.com', 'GITLAB.example.com', '  https://gitlab.example.com  ']) {
    assert.equal(dashboardUrl(base, 'created', 'jane'), expected, JSON.stringify(base));
  }
  assert.equal(dashboardUrl('https://gitlab.example.com/gitlab', 'created', 'jane'), 'https://gitlab.example.com/gitlab/dashboard/merge_requests?state=opened&author_username=jane');
  assert.equal(dashboardUrl('https://gitlab.example.com/gitlab/api/v4', 'assigned', 'jane'), 'https://gitlab.example.com/gitlab/dashboard/merge_requests?state=opened&assignee_username=jane');
  assert.equal(dashboardUrl('http://127.0.0.1:8080', 'review_requested', 'jane'), 'http://127.0.0.1:8080/dashboard/merge_requests?state=opened&reviewer_username=jane');
});

test('dashboardUrl encodes the username as one query value, so it cannot add or change a parameter', () => {
  const filters: Array<[MergeRequestGroup, string]> = [['review_requested', 'reviewer_username'], ['assigned', 'assignee_username'], ['created', 'author_username']];
  for (const [group, name] of filters) {
    for (const username of ['jane', 'jane.doe-2_x', 'ja ne', 'a&state=merged', 'x#frag', 'x?y=1', 'jä', 'a+b', '100%']) {
      const url = new URL(dashboardUrl('https://gitlab.example.com', group, username));
      assert.equal(url.origin, 'https://gitlab.example.com', username);
      assert.equal(url.pathname, '/dashboard/merge_requests', username);
      assert.equal(url.hash, '', username);
      assert.deepEqual([...url.searchParams.keys()], ['state', name], username);
      assert.equal(url.searchParams.get('state'), 'opened', username);
      assert.equal(url.searchParams.get(name), username, `${group}: the filter value is the username`);
    }
  }
});

test('dashboardUrl throws for an empty username or an unknown group, rather than link to an unfiltered dashboard', () => {
  for (const group of ['review_requested', 'assigned', 'created'] as const) {
    for (const username of ['', '   ']) assert.throws(() => dashboardUrl('https://gitlab.example.com', group, username), RangeError, `${group} ${JSON.stringify(username)}`);
  }
  for (const group of ['', 'all', 'CREATED', 'constructor', '__proto__']) {
    assert.throws(() => dashboardUrl('https://gitlab.example.com', group as MergeRequestGroup, 'jane'), RangeError, `group ${group}`);
  }
});

// ---------------------------------------------------------------------------------------------
// Approve, revoke and merge from the overview: one request each, the head SHA as the only query, the write redirect rules
// ---------------------------------------------------------------------------------------------

const HEAD_SHA = 'a'.repeat(40);
/** The overview's writes: name, method, what goes on the wire (path and query), and the call. */
const MR_WRITES: Array<[string, string, string, (c: GitLabClient) => Promise<unknown>]> = [
  ['approveMergeRequest', 'POST', `/api/v4/projects/42/merge_requests/29/approve?sha=${HEAD_SHA}`, (c) => c.approveMergeRequest(42, 29, HEAD_SHA)],
  ['unapproveMergeRequest', 'POST', '/api/v4/projects/42/merge_requests/29/unapprove', (c) => c.unapproveMergeRequest(42, 29)],
  ['mergeMergeRequest', 'PUT', `/api/v4/projects/42/merge_requests/29/merge?sha=${HEAD_SHA}`, (c) => c.mergeMergeRequest(42, 29, HEAD_SHA)],
];

test('approve, unapprove and merge send one request each with the token, and only the head SHA as query: merge sends no branch or squash setting', async () => {
  for (const [name, method, url, call] of MR_WRITES) {
    for (const reply of [{ status: 201, json: { id: 1 } }, { status: 200 }, { status: 204 }] satisfies RawReply[]) {
      await withRawServers(
        () => reply,
        async ({ client, seen }) => {
          assert.equal(await call(client), undefined, `${name} ${reply.status}`);
          assert.deepEqual(seen.map((r) => `${r.who} ${r.method} ${r.url}`), [`instance ${method} ${url}`], `${name} ${reply.status}`);
          assert.equal(seen[0]?.token, TOKEN);
        },
      );
    }
  }
});

test('a SHA-256 head SHA (64 hex digits) is sent as it is', async () => {
  const sha256 = 'b'.repeat(64);
  await withRawServers(
    () => ({ status: 200, json: {} }),
    async ({ client, seen }) => {
      await client.mergeMergeRequest(42, 29, sha256);
      assert.deepEqual(seen.map((r) => r.url), [`/api/v4/projects/42/merge_requests/29/merge?sha=${sha256}`]);
    },
  );
});

test('approve and merge reject a head SHA that is not 40 or 64 lower-case hex digits, and every write a bad project id or iid, before any request', async () => {
  const badShas = ['', 'abc1234', 'A'.repeat(40), 'g'.repeat(40), 'a'.repeat(39), 'a'.repeat(41), 'a'.repeat(63), ` ${HEAD_SHA}`, `${HEAD_SHA}\n`, `${HEAD_SHA}&squash=true`];
  await withRawServers(
    () => ({ status: 200, json: {} }),
    async ({ client, seen }) => {
      for (const sha of badShas) {
        for (const call of [() => client.approveMergeRequest(42, 29, sha), () => client.mergeMergeRequest(42, 29, sha)]) {
          const e = await rejection(call());
          assert.ok(e instanceof RangeError, `${JSON.stringify(sha)}: ${String(e)}`);
        }
      }
      for (const [project, iid] of [[0, 29], [-1, 29], [1.5, 29], [Number.NaN, 29], [42, 0], [42, -2], [42, 2.5]]) {
        for (const call of [
          () => client.approveMergeRequest(project, iid, HEAD_SHA),
          () => client.unapproveMergeRequest(project, iid),
          () => client.mergeMergeRequest(project, iid, HEAD_SHA),
        ]) {
          const e = await rejection(call());
          assert.ok(e instanceof RangeError, `${project}/${iid}: ${String(e)}`);
        }
      }
      assert.deepEqual(seen, [], 'nothing was sent');
    },
  );
});

test('approve, unapprove and merge answered with a same-origin 301, 302 or 303 throw kind redirect and are not sent again', async () => {
  for (const status of [301, 302, 303]) {
    for (const [name, method, url, call] of MR_WRITES) {
      await withRawServers(
        (req) => (req.url === url ? { status, location: '/somewhere/else' } : { status: 200, json: {} }),
        async ({ client, seen }) => {
          const e = await rejection(call(client));
          assert.ok(e instanceof GitLabError, `${status} ${name}: ${String(e)}`);
          assert.equal(e.kind, 'redirect', `${status} ${name}: kind`);
          assert.equal(e.message, POST_REDIRECT_MESSAGE, `${status} ${name}: message`);
          assert.deepEqual(seen.map((r) => `${r.who} ${r.method} ${r.url}`), [`instance ${method} ${url}`], `${status} ${name}: sent once`);
        },
      );
    }
  }
});

test('approve, unapprove and merge follow a same-origin 307 or 308 with the same method, and never a redirect to another origin', async () => {
  for (const status of [307, 308]) {
    for (const [name, method, url, call] of MR_WRITES) {
      await withRawServers(
        (req) => (req.url === url ? { status, location: '/moved/here' } : { status: 200, json: {} }),
        async ({ client, seen }) => {
          await call(client);
          assert.deepEqual(seen.map((r) => `${r.who} ${r.method} ${r.url}`), [`instance ${method} ${url}`, `instance ${method} /moved/here`], `${status} ${name}`);
          assert.ok(seen.every((r) => r.token === TOKEN));
        },
      );
      await withRawServers(
        (req, urls) => (req.url === url ? { status, location: `${urls.other}/moved` } : { status: 200, json: {} }),
        async ({ client, seen }) => {
          const e = await rejection(call(client));
          assert.ok(e instanceof GitLabError && e.kind === 'redirect', `${status} ${name} cross-origin: ${String(e)}`);
          assert.deepEqual(seen.map((r) => r.who), ['instance'], `${status} ${name}: the other origin received nothing`);
        },
      );
    }
  }
});

test('a 409 (the source branch moved on) and other error statuses reject with the status and GitLab\'s message', async () => {
  for (const [status, message] of [
    [409, 'SHA does not match HEAD of source branch: 0123abc'],
    [405, '405 Method Not Allowed'],
    [401, '401 Unauthorized'],
    [422, 'Branch cannot be merged'],
  ] as const) {
    for (const [name, , , call] of MR_WRITES) {
      await withRawServers(
        () => ({ status, json: { message } }),
        async ({ client, seen }) => {
          const e = await rejection(call(client));
          assert.ok(e instanceof GitLabError, `${status} ${name}: ${String(e)}`);
          assert.equal(e.status, status, `${status} ${name}`);
          assert.ok(e.message.includes(message), `${status} ${name}: ${e.message}`);
          assert.equal(seen.length, 1, `${status} ${name}: sent once`);
        },
      );
    }
  }
});

// ---------------------------------------------------------------------------------------------
// Comments: the notes the overview shows, and the comment it posts
// ---------------------------------------------------------------------------------------------

const NOTES_URL = '/api/v4/projects/42/merge_requests/29/notes';

test('createMergeRequestNote posts the comment as JSON in the body, never in the URL, with the token, and sends it once', async () => {
  const body = 'Looks good.\n\n- one\n- two\n\nCafé ✓ & <b>not html</b> ?x=1#y';
  await withRawServers(
    () => ({ status: 201, json: { id: 1, body } }),
    async ({ client, seen }) => {
      assert.equal(await client.createMergeRequestNote(42, 29, body), undefined);
      assert.deepEqual(seen.map((r) => `${r.who} ${r.method} ${r.url}`), [`instance POST ${NOTES_URL}`]);
      assert.equal(seen[0]?.token, TOKEN);
      assert.equal(seen[0]?.contentType, 'application/json');
      assert.deepEqual(JSON.parse(seen[0]?.body ?? ''), { body }, 'the text as typed');
    },
  );
});

test('createMergeRequestNote accepts any 2xx, with or without a JSON body (a comment of quick actions only gets 202)', async () => {
  for (const reply of [{ status: 201, json: { id: 1 } }, { status: 202, json: { commands_changes: {} } }, { status: 200 }, { status: 204 }] satisfies RawReply[]) {
    await withRawServers(
      () => reply,
      async ({ client }) => {
        assert.equal(await client.createMergeRequestNote(42, 29, '/approve'), undefined, String(reply.status));
      },
    );
  }
});

test('createMergeRequestNote rejects a blank comment, one over GitLab\'s limit, and a bad project or iid, before any request', async () => {
  await withRawServers(
    () => ({ status: 201, json: {} }),
    async ({ client, seen }) => {
      for (const body of ['', ' ', '\n\t ', 'x'.repeat(NOTE_BODY_LIMIT + 1)]) {
        const e = await rejection(client.createMergeRequestNote(42, 29, body));
        assert.ok(e instanceof RangeError, `${body.length} chars: ${String(e)}`);
      }
      for (const body of [undefined, null, 7, ['x'], { body: 'x' }]) {
        const e = await rejection(client.createMergeRequestNote(42, 29, body as unknown as string));
        assert.ok(e instanceof RangeError, `${JSON.stringify(body)}: ${String(e)}`);
      }
      for (const [project, iid] of [[0, 29], [-1, 29], [1.5, 29], [42, 0], [42, 2.5]]) {
        const e = await rejection(client.createMergeRequestNote(project, iid, 'x'));
        assert.ok(e instanceof RangeError, `${project}/${iid}: ${String(e)}`);
      }
      assert.deepEqual(seen, [], 'nothing was sent');
      assert.equal(await client.createMergeRequestNote(42, 29, 'x'.repeat(NOTE_BODY_LIMIT)), undefined, 'exactly the limit is fine');
    },
  );
});

test('createMergeRequestNote: a 301, 302 or 303 throws kind redirect and is not sent again; a same-origin 307 or 308 sends the same body again', async () => {
  for (const status of [301, 302, 303]) {
    await withRawServers(
      (req) => (req.url === NOTES_URL ? { status, location: '/elsewhere' } : { status: 201, json: {} }),
      async ({ client, seen }) => {
        const e = await rejection(client.createMergeRequestNote(42, 29, 'hello'));
        assert.ok(e instanceof GitLabError && e.kind === 'redirect', `${status}: ${String(e)}`);
        assert.equal(e.message, POST_REDIRECT_MESSAGE);
        assert.equal(seen.length, 1, `${status}: sent once`);
      },
    );
  }
  for (const status of [307, 308]) {
    await withRawServers(
      (req) => (req.url === NOTES_URL ? { status, location: '/moved/notes' } : { status: 201, json: {} }),
      async ({ client, seen }) => {
        await client.createMergeRequestNote(42, 29, 'hello');
        assert.deepEqual(seen.map((r) => `${r.who} ${r.method} ${r.url} ${r.body}`), [
          `instance POST ${NOTES_URL} {"body":"hello"}`,
          'instance POST /moved/notes {"body":"hello"}',
        ]);
      },
    );
    await withRawServers(
      (req, urls) => (req.url === NOTES_URL ? { status, location: `${urls.other}/notes` } : { status: 201, json: {} }),
      async ({ client, seen }) => {
        const e = await rejection(client.createMergeRequestNote(42, 29, 'hello'));
        assert.ok(e instanceof GitLabError && e.kind === 'redirect', `${status} cross-origin: ${String(e)}`);
        assert.deepEqual(seen.map((r) => r.who), ['instance'], 'the other origin got neither the token nor the comment');
      },
    );
  }
});

test('createMergeRequestNote: an error status rejects with the status and GitLab\'s message', async () => {
  for (const [status, message] of [[403, '403 Forbidden'], [404, '404 Not found'], [422, 'Note is too long']] as const) {
    await withRawServers(
      () => ({ status, json: { message } }),
      async ({ client }) => {
        const e = await rejection(client.createMergeRequestNote(42, 29, 'hello'));
        assert.ok(e instanceof GitLabError && e.status === status, `${status}: ${String(e)}`);
        assert.ok(e.message.includes(message), e.message);
      },
    );
  }
});

test('the GETs send no body and no content type: only a write with a body says it is JSON', async () => {
  await withRawServers(
    () => ({ status: 200, json: [] }),
    async ({ client, seen }) => {
      await client.listMergeRequestNotes(42, 29);
      await client.approveMergeRequest(42, 29, 'a'.repeat(40)).catch(() => undefined);
      assert.deepEqual(seen.map((r) => [r.method, r.body, r.contentType]), [
        ['GET', '', undefined],
        ['POST', '', undefined],
      ]);
      assert.equal(seen[0]?.url, `${NOTES_URL}?sort=desc&order_by=created_at&per_page=100&page=1`, 'newest first, one page of 100');
    },
  );
});

test('loadMergeRequestDetail: notes are the comments, oldest first, without system notes or entries that are not comments', async () => {
  await withFake(async (fake) => {
    serveMr(fake, {});
    serveRest(fake, 'acme%2Fsub%2Fapi', {
      notes: { json: [noteOf(905, 'newest'), null, 'x', noteOf(904, 'merged', { system: true }), { id: 9, body: 7 }, noteOf(903, 'older'), [noteOf(1, 'array')]] },
    });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 'acme/sub/api', iid: 510 });
    assert.deepEqual(loaded.notes?.map((n) => [n.id, n.body]), [
      [903, 'older'],
      [905, 'newest'],
    ]);
    assert.equal(loaded.moreNotes, false);
    assert.equal(loaded.notesError, undefined);
  });
});

test('loadMergeRequestDetail: only the 50 most recent comments, with moreNotes when there are more or GitLab has another page', async () => {
  const many = Array.from({ length: 60 }, (_, i) => noteOf(1000 - i, `comment ${60 - i}`)); // newest first: comment 60 … comment 1
  await withFake(async (fake) => {
    serveMr(fake, {});
    serveRest(fake, 'acme%2Fsub%2Fapi', { notes: { json: many } });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 'acme/sub/api', iid: 510 });
    assert.equal(loaded.notes?.length, 50);
    assert.equal(loaded.notes?.[0]?.body, 'comment 11', 'the oldest of the 50 most recent first');
    assert.equal(loaded.notes?.[49]?.body, 'comment 60', 'the newest last');
    assert.equal(loaded.moreNotes, true);
  });
  await withFake(async (fake) => {
    serveMr(fake, {});
    serveRest(fake, 'acme%2Fsub%2Fapi', { notes: { json: NOTES, headers: { 'x-next-page': '2' } } });
    const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 'acme/sub/api', iid: 510 });
    assert.equal(loaded.notes?.length, 2);
    assert.equal(loaded.moreNotes, true, 'GitLab has a next page');
  });
});

test('loadMergeRequestDetail: a failed notes request is notesError with no comments, and the rest still loads', async () => {
  for (const notes of [{ status: 500, json: { message: 'boom' } }, { status: 200, body: '<html>', headers: { 'content-type': 'text/html' } }, { json: { not: 'a list' } }] as FakeReply[]) {
    await withFake(async (fake) => {
      serveMr(fake, {});
      serveRest(fake, 'acme%2Fsub%2Fapi', { notes });
      const loaded = await loadMergeRequestDetail(clientFor(fake), { project: 'acme/sub/api', iid: 510 });
      assert.deepEqual(loaded.notes, [], JSON.stringify(notes));
      assert.ok(typeof loaded.notesError === 'string' && loaded.notesError !== '', JSON.stringify(notes));
      assert.equal(loaded.commits.length, 3, 'commits still load');
      assert.deepEqual(loaded.approvedBy, [BOB]);
    });
  }
});

test('quickActionsOf: each line that starts with /word, lower-cased, once, outside fenced code', () => {
  assert.deepEqual(quickActionsOf('LGTM'), []);
  assert.deepEqual(quickActionsOf('/approve'), ['/approve']);
  assert.deepEqual(quickActionsOf('Ship it\n/merge\n/APPROVE\n/merge'), ['/merge', '/approve']);
  assert.deepEqual(quickActionsOf('Ship it\r\n/close'), ['/close'], 'CRLF');
  assert.deepEqual(quickActionsOf('see /merge in the docs'), [], 'not at the start of a line');
  assert.deepEqual(quickActionsOf(' /merge'), [], 'GitLab needs it at the very start');
  assert.deepEqual(quickActionsOf('/assign_reviewer @bob'), ['/assign_reviewer']);
  assert.deepEqual(quickActionsOf('```\n/merge\n```\n/approve'), ['/approve'], 'a fenced block hides it');
  assert.deepEqual(quickActionsOf('~~~sh\n/merge\n~~~\n'), [], 'tilde fences too');
  assert.deepEqual(quickActionsOf('````\n```\n/merge\n````\n/close'), ['/close'], 'a shorter fence does not close a longer one');
  assert.deepEqual(quickActionsOf('```\n/merge'), [], 'an unclosed fence hides the rest');
  assert.deepEqual(quickActionsOf('/etc/hosts is wrong'), ['/etc'], 'a path counts: the cost is one dialog');
  assert.deepEqual(quickActionsOf('/ merge\n/1abc'), [], 'not a command name');
});

// ---------------------------------------------------------------------------------------------
// listMergeRequestsByIid: the titles and authors of the Pipelines view's merge request pipelines
// ---------------------------------------------------------------------------------------------

test('listMergeRequestsByIid asks one project for the given iids, once each, in any state, as one GET with the token', async () => {
  await withFake(async (fake) => {
    fake.route('GET', `${fake.apiPath}/projects/42/merge_requests`, { json: [listItem(583), listItem(229)] });
    const items = await clientFor(fake).listMergeRequestsByIid(42, [583, 229, 583]);
    assert.deepEqual(
      items.map((mr) => [mr.iid, mr.title]),
      [
        [583, 'Merge request 583'],
        [229, 'Merge request 229'],
      ],
    );
    assert.equal(fake.requests.length, 1);
    const request = fake.requests[0];
    assert.equal(request.method, 'GET');
    assert.equal(request.path, '/api/v4/projects/42/merge_requests');
    assert.equal(request.headers['private-token'], TOKEN);
    assert.deepEqual(wireQuery(fake), [
      ['iids[]', '583'],
      ['iids[]', '229'],
      ['state', 'all'],
      ['per_page', '2'],
    ]);
  });
});

test('listMergeRequestsByIid sends nothing for no iids, and refuses a bad iid, a bad project or more than 100 iids before sending', async () => {
  await withFake(async (fake) => {
    const client = clientFor(fake);
    assert.deepEqual(await client.listMergeRequestsByIid(42, []), []);
    for (const iid of [0, -1, 1.5, Number.NaN, 2 ** 53]) {
      assert.ok((await rejection(client.listMergeRequestsByIid(42, [iid]))) instanceof RangeError, String(iid));
    }
    assert.ok((await rejection(client.listMergeRequestsByIid(0, [1]))) instanceof RangeError, 'project 0');
    const many = Array.from({ length: 101 }, (_, i) => i + 1);
    assert.ok((await rejection(client.listMergeRequestsByIid(42, many))) instanceof RangeError, '101 iids');
    assert.equal(fake.requests.length, 0);
    fake.route('GET', /\/merge_requests$/, { json: [] });
    await client.listMergeRequestsByIid(42, many.slice(0, 100));
    assert.equal(wireQuery(fake).find(([k]) => k === 'per_page')?.[1], '100', '100 iids is one page');
  });
});

test('listMergeRequestsByIid passes on a GitLab error, such as 403 when the merge requests are hidden from the user', async () => {
  await withFake(async (fake) => {
    fake.route('GET', /\/merge_requests$/, { status: 403, json: { message: '403 Forbidden' } });
    const e = await rejection(clientFor(fake).listMergeRequestsByIid(42, [7]));
    assert.ok(e instanceof GitLabError);
    assert.equal(e.status, 403);
  });
});
