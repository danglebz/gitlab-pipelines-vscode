// A fake GitLab for tests: a real `node:http` server on 127.0.0.1, so `GitLabClient` and its global `fetch`
// run unmodified (nothing is mocked). It records every request and answers from routes the test registers.
//
//   const fake = await startFakeGitLab();                       // http://127.0.0.1:<port>
//   const sub = await startFakeGitLab({ basePath: '/gitlab' }); // http://127.0.0.1:<port>/gitlab  (sub-path install)
//   fake.route('GET', `${fake.apiPath}/user`, { json: { id: 1, username: 'jane' } });
//   fake.route('GET', /\/merge_requests$/, (req) => ({ json: [], headers: { 'x-next-page': req.query.get('page') ?? '' } }));
//   ... run the client against fake.baseUrl ...
//   assert.deepEqual(fake.requests.map((r) => `${r.method} ${r.path}`), ['GET /api/v4/user']);
//   await fake.close();
//
// Rules a test can rely on:
// - Paths are what the client sent on the wire: the base path is included and percent-encoding is kept
//   (`/api/v4/projects/acme%2Fsub%2Fapi/merge_requests/510`). The query is parsed into `query` and is not part of `path`.
// - A route string matches the whole path exactly; a RegExp is tested against the path. When several routes
//   match, the one registered last wins, so a test can register defaults first and override one.
// - Only GET routes exist. A request with another method is recorded and answered like any unmatched request:
//   404 with the JSON body {"message":"404 Not found"}.
// - `json` is serialised and sent as application/json; `body` is sent as text/plain. `json` wins when both are set.
//   `headers` are applied last, so they can override the content type (for example to send text/html, or a broken
//   JSON body with an application/json header). With neither `json` nor `body` the response body is empty
//   (use that for a 302 with a `location` header).
// - A reply function that throws makes the fake answer 500 {"message":"fake handler threw: <message>"}.
// - Header names in `RecordedRequest.headers` are lower-case, as Node delivers them (`private-token`, `host`).
//
// Every instance listens on port 0, so two instances are two origins (the redirect tests use that).
// This file is not a test file (it does not end in `.test.ts`), so `pnpm test` does not run it.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RecordedRequest {
  method: string;
  /** Pathname as sent on the wire: base path included, percent-encoding kept, no query. */
  path: string;
  query: URLSearchParams;
  headers: Record<string, string | string[] | undefined>;
}

export interface FakeReply {
  status?: number;
  json?: unknown;
  body?: string;
  headers?: Record<string, string>;
}

export type FakeHandler = FakeReply | ((req: RecordedRequest) => FakeReply);

export interface FakeGitLab {
  /** `http://127.0.0.1:<port>` plus the base path, the value to give `GitLabClient` as the base URL. */
  baseUrl: string;
  /** `<basePath>/api/v4`, to build route paths that work for both a root and a sub-path install. */
  apiPath: string;
  /** Every request received, in arrival order, whether or not a route matched. */
  requests: RecordedRequest[];
  route(method: 'GET', path: string | RegExp, reply: FakeHandler): void;
  close(): Promise<void>;
}

interface Route {
  method: 'GET';
  path: string | RegExp;
  reply: FakeHandler;
}

function normalizeBasePath(input: string | undefined): string {
  const trimmed = (input ?? '').trim().replace(/^\/+|\/+$/g, '');
  return trimmed ? `/${trimmed}` : '';
}

function matches(route: Route, method: string, path: string): boolean {
  if (route.method !== method) return false;
  if (typeof route.path === 'string') return route.path === path;
  route.path.lastIndex = 0; // a /g or /y RegExp keeps state between calls
  return route.path.test(path);
}

function send(res: ServerResponse, reply: FakeReply): void {
  const hasJson = reply.json !== undefined;
  res.statusCode = reply.status ?? 200;
  if (hasJson) res.setHeader('content-type', 'application/json; charset=utf-8');
  else if (reply.body !== undefined) res.setHeader('content-type', 'text/plain; charset=utf-8');
  for (const [name, value] of Object.entries(reply.headers ?? {})) res.setHeader(name, value);
  res.end(hasJson ? JSON.stringify(reply.json) : (reply.body ?? ''));
}

export async function startFakeGitLab(opts: { basePath?: string } = {}): Promise<FakeGitLab> {
  const basePath = normalizeBasePath(opts.basePath);
  const requests: RecordedRequest[] = [];
  const routes: Route[] = [];

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    const target = req.url ?? '/';
    const cut = target.indexOf('?');
    const recorded: RecordedRequest = {
      method: req.method ?? 'GET',
      path: cut === -1 ? target : target.slice(0, cut),
      query: new URLSearchParams(cut === -1 ? '' : target.slice(cut + 1)),
      headers: { ...req.headers },
    };
    requests.push(recorded);

    const route = [...routes].reverse().find((r) => matches(r, recorded.method, recorded.path));
    if (!route) {
      send(res, { status: 404, json: { message: '404 Not found' } });
      return;
    }
    try {
      send(res, typeof route.reply === 'function' ? route.reply(recorded) : route.reply);
    } catch (e) {
      send(res, { status: 500, json: { message: `fake handler threw: ${e instanceof Error ? e.message : String(e)}` } });
    }
  };

  const server = createServer(handle);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${port}${basePath}`,
    apiPath: `${basePath}/api/v4`,
    requests,
    route(method, path, reply) {
      routes.push({ method, path, reply });
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections(); // fetch keeps connections alive, which would hold close() open
      });
    },
  };
}
