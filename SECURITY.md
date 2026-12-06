# Security

## Supported versions

Only the latest version gets security fixes. Installed from the VS Code Marketplace, the extension updates itself like your other extensions, unless you have turned off `extensions.autoUpdate`. If you installed a `.vsix` by hand, install the new one from the [Releases page](https://github.com/danglebz/gitlab-pipelines-vscode/releases) when a fix is released, or run `make update` if you built it from source. The Extensions view shows which version you have.

## Reporting a vulnerability

Report it privately. Never in a public issue, and don't post the details in a shared chat channel.

Use the **Report a vulnerability** button on the [Security page of the repository](https://github.com/danglebz/gitlab-pipelines-vscode/security) (GitHub private vulnerability reporting). The report is visible only to the repository's maintainers.

Include:

- the extension version and the VS Code version;
- what an attacker could do, and what they would need first (for example a malicious GitLab instance, a crafted job log, or access to your machine);
- steps to reproduce.

Never put a real token, a job log that contains secrets, or an internal URL in the report. If a token was exposed, revoke it in GitLab first (User Settings → Access Tokens), then report.

### In scope

- A token leaving SecretStorage: written to disk, a log, settings or an error message, or sent to a host other than the account's own instance.
- Retry, cancel or run-manual-job running on a read-only account, or without the confirmation step while `gitlabPipelines.confirmActions` is on.
- A crafted API response or job log that runs code, changes files, or opens a URL you didn't choose.
- A crafted merge request (title, description, labels, branch names, user names) or `vscode://` link that runs script in the overview, loads anything from outside it, or makes the extension open a URL or command you didn't choose.
- A redirect that makes the extension send the token to a host other than the account's own instance.

### Out of scope

- Vulnerabilities in GitLab or VS Code themselves. Report those to GitLab, your instance's administrators, or Microsoft.
- Attacks that need control of your machine or your VS Code profile already.

## How the extension handles your data

- **Tokens.** The extension uses Personal Access Tokens. Each one is kept only in VS Code's SecretStorage, which is the OS credential store (the Keychain on macOS). Tokens never go into `settings.json`, globalState, logs or test fixtures. globalState holds the account metadata: instance URL, display name, username, user ID, and the token's name, scopes and expiry date.
- **Network.** The extension talks only to the GitLab instances you add, through their `/api/v4` REST API, with the token in the `PRIVATE-TOKEN` header. Requests time out after 20 seconds. There is no telemetry, and no other host is contacted. Links you open (a job, a pipeline, a merge request, the token creation page) open in your browser.
  - Merge requests add only GET requests: the three lists in the Merge Requests view, and for each open overview the merge request, its commits, its approvals and the jobs of its head pipeline. A merge request is requested only from the instance of the account it was matched to, by comparing the instance URL, and the token is sent only there.
  - **Redirects.** The extension never follows a redirect to another host, another port or from `https` to `http`, and never sends the token to one. This applies to every request. It follows at most 3 redirects, and only within the account's own origin or from `http` to `https` on the same host. Anything else fails with `Redirected to <host> — the token is not sent there`, for example when a login gateway in front of an instance redirects API calls. A write action (retry, cancel, run-manual-job) follows only a 307 or 308 redirect. After a 301, 302 or 303 it fails with `GitLab answered with a redirect — the action was not sent again`, so an action never runs twice. See ADR 0006 in `docs/adr/` in the source repository.
- **TLS.** A URL typed without a scheme gets `https://`. TLS certificates are checked against the system certificates, and there is no setting to skip that check. If you enter an `http://` URL, the token travels unencrypted, so use HTTPS.
- **Write actions.** Retry, cancel and run-manual-job need a token with the `api` scope. Accounts with a `read_api` token, or locked with "Toggle Read-only Mode", show no action buttons. With `gitlabPipelines.confirmActions` on (the default), every action asks for confirmation first.
- **Job logs.** Logs open as read-only plain-text documents (`gitlab-job://`), not in a webview, so HTML or script in a log is never rendered or run.
- **Merge request overview.** The overview is a webview, and everything GitLab sends (titles, labels, branch names, user names, error messages) is escaped before it reaches the page. The description is GitLab's rendered HTML, run through an allowlist sanitizer: no scripts, forms, styles or images. Images become links, and only `http`, `https`, `mailto` and `#` links are kept. The page's content security policy allows nothing to load from outside it, the page gets no token and no URL to hand back, and the extension opens nothing the page names. Beyond saying it has loaded, a page can only ask to refresh, to open a job log that is in the data already loaded, or (after a 401) to run Update Token. It is view only: no merge, comment or approve.
- **`vscode://` links.** The extension handles `vscode://danglebz.gitlab-pipelines-multi-instance/mr?url=<encoded merge request URL>`. A link only opens a view-only overview of a merge request on an instance you added. For a host with no account it shows `No GitLab account for <host>`, with no button, and a link can never start Add Account or take a host or URL for it, so a link can't lead you to a token prompt for a host it chose. Anyone who has an account on an instance you added can still make a link that opens their own merge request in your VS Code. The sanitizer and the content security policy are what contain that, so treat a link as you would any other link.
- **Local files.** The extension writes one file, `poll-leader.json`, in its global storage folder. It holds a process ID and a timestamp, so that only one VS Code window polls GitLab.

## Using tokens safely

- Use `read_api` for accounts you only watch. Use `api` only where you need retry, cancel or run-manual-job.
- Give every token an expiry date.
- "Remove Account" deletes the token from SecretStorage but doesn't revoke it in GitLab. Revoke it there too.

## Rules for contributors

- Tokens live only in SecretStorage (`src/accounts.ts`). Never log a token or put one in settings, globalState or test fixtures.
- `pnpm smoke` makes GET requests only. Never add retry, cancel or play calls to it.
- Every GitLab request goes through `GitLabClient` in `src/gitlab.ts`, which owns the redirect rule. Don't call `fetch` anywhere else.
- Text from GitLab reaches the overview page only through `escapeHtml` (the description through `sanitizeDescription`), and every `href` on it comes from `safeHref`.
- Add Account never takes a host or URL from a `vscode://` link or a pasted merge request URL.
- Write actions stay gated on `;rw;` in the tree item's `contextValue` and on `gitlabPipelines.confirmActions`.
- GitHub secret scanning and push protection are on for the repository. Don't push past a push protection warning, and don't dismiss a secret scanning alert you haven't looked at.
