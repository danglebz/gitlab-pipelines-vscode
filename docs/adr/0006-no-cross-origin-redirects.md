# 0006. The client doesn't follow redirects to another origin

## Status

Accepted, 2026-12-02. Changes how every existing request behaves, not only the merge request ones.

## Context

The client authenticates with a Personal Access Token in a custom header, `PRIVATE-TOKEN`. Until now `GitLabClient` called `fetch` with its default `redirect: 'follow'`. Node 24's `fetch` follows a redirect to another origin and forwards that header. The security review of the merge request spec found this, and backend reproduced it on Node 24: a second server on another port received `PRIVATE-TOKEN` from a followed 302.

The case that matters is a login gateway in front of an instance. SSO and Cloudflare Access answer an API request that has no session with a redirect to their login host. The README already lists these setups as supported when `/api/v4` is reachable with a token alone, so users do point the extension at them. With `follow`, the gateway's login host would receive the token on every poll, which is every 30 seconds by default. A misconfigured proxy that redirects to another host does the same.

This hole is older than the merge request feature, and the pipeline requests have it too. The merge request feature adds more requests and more ways in (a pasted URL, a link), so the fix covers all of them.

## Decision

`GitLabClient` sends every request with `redirect: 'manual'` and decides itself whether to follow a 3xx. The rule is in `#send` and `isAllowedRedirect` in `src/gitlab.ts`:

- It resolves `Location` against the URL that answered, so a relative `Location` works.
- The origin check comes first, for every method. It follows the redirect only when the target has the same origin as the account's base URL, or has the same host and port on `https:` while the base URL is `http:` (an upgrade). It never follows a redirect from `https` to `http`, or to another host or port.
- Any other redirect fails with a `GitLabError` of kind `redirect`: `Redirected to <host> — the token is not sent there; SSO or Cloudflare Access may be in the way`. A `Location` that doesn't parse fails the same way, without echoing it.
- After the origin check, the status decides. A GET follows 301, 302, 303, 307 and 308. A POST (retry, cancel, play) follows only 307 and 308, which keep the method. A same-origin 301, 302 or 303 answer to a POST fails with a `GitLabError` of kind `redirect`: `GitLab answered with a redirect — the action was not sent again`. The client never turns that POST into another request, so an action never runs twice.
- It follows at most 3 redirects, with the same headers. A fourth fails with `Too many redirects`.
- A 3xx without a `Location` stays an ordinary HTTP error.
- The 20 second timeout covers the whole chain, not each hop.

The rule applies to every request: the existing pipeline, job, log and action requests as well as the merge request ones. There is no setting to allow another host.

Alternatives considered:

- Keep `follow` and strip the header on a cross-origin hop: `fetch` has no hook for that, so it would need the same manual handling.
- `redirect: 'error'`: simple, but it also breaks harmless redirects inside the instance (an `http` to `https` upgrade, a trailing-slash redirect), and the failure is a generic network error that doesn't say where the redirect pointed.
- A setting that lists hosts the token may be sent to: more to configure and explain, and a wrong entry sends the token to a host the user didn't mean. Re-adding the account with the final URL is a smaller step.
- Follow the redirect without the token: the gateway's login page then comes back as HTML and the user sees "Expected JSON but got text/html …", which doesn't say that a redirect was the cause.

## Consequences

- An instance that redirects its API to another host stops working until its account uses the final host. The tree and the overview show `Redirected to <host> — …`. There is no command to edit an account's URL, so the user removes the account and adds it again with the new URL.
- Instances behind SSO or Cloudflare Access that redirect API calls to a login host now say so, instead of failing with "Expected JSON but got …". They still need `/api/v4` reachable with a token alone, as the README says.
- A redirect inside the account's own origin still carries the token. That's the account's own instance, so it's not a leak.
- A write request (retry, cancel, play) follows a same-origin redirect only when it is a 307 or 308. A 301, 302 or 303 answer fails with `GitLab answered with a redirect — the action was not sent again`, so an action never runs twice. Before this change `fetch` turned such a POST into a GET, which then failed, so write actions behind a 301 or 302 now get a clear error instead.
- Every GitLab request must go through `GitLabClient`. A new `fetch` call elsewhere in `src` would skip this rule. `src/gitlab.ts` has the only `fetch` call today.
- The tests guard the rule: the "Redirect policy R12" group and the F15 tests that follow it in `test/mergeRequest.test.ts`, and the AC-12 tests in `test/mergeRequest.acceptance.test.ts`. They run two fake servers on different ports and check that the second one never receives `PRIVATE-TOKEN`, and that a POST answered with a 301, 302 or 303 is sent once.
- The http to https upgrade is covered by `isAllowedRedirect` tests, not end to end, because the fake server has no TLS.
- The leak was verified on Node 24, the version the tests run on. The Node version inside VS Code's extension host was not checked. The fix doesn't depend on it, because `redirect: 'manual'` hands every 3xx back to the client.
