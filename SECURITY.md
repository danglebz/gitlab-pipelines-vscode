# Security

## Supported versions

Only the latest version gets security fixes. The extension ships as a `.vsix` file and doesn't update itself, so when a fix is released, run `make update` or install the new `.vsix`. The Extensions view shows which version you have.

## Reporting a vulnerability

Report it privately. Don't open a public issue, and don't post the details in a shared chat channel.

- Open a **confidential** issue in the project's GitLab repository, or
- message the maintainer directly (the person who gave you the `.vsix`).

Include:

- the extension version and the VS Code version;
- what an attacker could do, and what they would need first (for example a malicious GitLab instance, a crafted job log, or access to your machine);
- steps to reproduce.

Never put a real token, a job log that contains secrets, or an internal URL in the report. If a token was exposed, revoke it in GitLab first (User Settings → Access Tokens), then report.

### In scope

- A token leaving SecretStorage: written to disk, a log, settings or an error message, or sent to a host other than the account's own instance.
- Retry, cancel or run-manual-job running on a read-only account, or without the confirmation step while `gitlabPipelines.confirmActions` is on.
- A crafted API response or job log that runs code, changes files, or opens a URL you didn't choose.

### Out of scope

- Vulnerabilities in GitLab or VS Code themselves. Report those to GitLab, your instance's administrators, or Microsoft.
- Attacks that need control of your machine or your VS Code profile already.

## How the extension handles your data

- **Tokens.** The extension uses Personal Access Tokens. Each one is kept only in VS Code's SecretStorage, which is the OS credential store (the Keychain on macOS). Tokens never go into `settings.json`, globalState, logs or test fixtures. globalState holds the account metadata: instance URL, display name, username, user ID, and the token's name, scopes and expiry date.
- **Network.** The extension talks only to the GitLab instances you add, through their `/api/v4` REST API, with the token in the `PRIVATE-TOKEN` header. Requests time out after 20 seconds. There is no telemetry, and no other host is contacted. Links you open (a job, a pipeline, the token creation page) open in your browser.
- **TLS.** A URL typed without a scheme gets `https://`. TLS certificates are checked against the system certificates, and there is no setting to skip that check. If you enter an `http://` URL, the token travels unencrypted, so use HTTPS.
- **Write actions.** Retry, cancel and run-manual-job need a token with the `api` scope. Accounts with a `read_api` token, or locked with "Toggle Read-only Mode", show no action buttons. With `gitlabPipelines.confirmActions` on (the default), every action asks for confirmation first.
- **Job logs.** Logs open as read-only plain-text documents (`gitlab-job://`), not in a webview, so HTML or script in a log is never rendered or run.
- **Local files.** The extension writes one file, `poll-leader.json`, in its global storage folder. It holds a process ID and a timestamp, so that only one VS Code window polls GitLab.

## Using tokens safely

- Use `read_api` for accounts you only watch. Use `api` only where you need retry, cancel or run-manual-job.
- Give every token an expiry date.
- "Remove Account" deletes the token from SecretStorage but doesn't revoke it in GitLab. Revoke it there too.

## Rules for contributors

- Tokens live only in SecretStorage (`src/accounts.ts`). Never log a token or put one in settings, globalState or test fixtures.
- `pnpm smoke` makes GET requests only. Never add retry, cancel or play calls to it.
- Write actions stay gated on `;rw;` in the tree item's `contextValue` and on `gitlabPipelines.confirmActions`.
- CI runs SAST and secret detection on every pipeline. Don't merge with findings you haven't looked at.
