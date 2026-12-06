# 0007. The publisher is `danglebz`

## Status

Accepted, 2026-12-02. Supersedes the publisher clause of [0005](0005-merge-requests-inside-this-extension.md), which froze `publisher` at `dabz`. The rest of 0005 stands.

The `name` clause is superseded by [0014](0014-name-gitlab-pipelines-multi-instance.md), 2026-12-07: the Marketplace already had `gitlab-pipelines-multi`, so the ID is now `danglebz.gitlab-pipelines-multi-instance`. The publisher `danglebz` stands.

## Context

ADR 0005 kept `name` and `publisher` as they were, because the extension ID (`<publisher>.<name>`) scopes the stored accounts and tokens, and a different ID can read neither. The ID was `dabz.gitlab-pipelines-multi`.

Two things changed after that:

- A public copy of the repository lives under the GitHub account `danglebz`. The publisher `dabz` doesn't match that account.
- The merge request overview adds a link format that other people will paste into chats, tickets and pages: `vscode://<extension ID>/mr?url=<encoded merge request URL>`. The ID is part of every such link. Renaming after the links exist would break each one that was shared.

No release has had the merge request feature or a `vscode://` link yet (the last tag is `v0.2.5`), and the extension is not published to the VS Code Marketplace. Renaming now, before the first link is shared, costs the least.

## Decision

The publisher is `danglebz`, in lowercase, and the extension ID is `danglebz.gitlab-pipelines-multi`.

- `package.json` `publisher` is `danglebz`. VS Code shows the publisher verbatim on the extension card in a `.vsix` install, so the lowercase spelling is what users see.
- `name` stays `gitlab-pipelines-multi`, and `displayName` and the view container title stay too, so only the first half of the ID changes.
- The link format is `vscode://danglebz.gitlab-pipelines-multi/mr?url=<encoded merge request URL>`.
- The ID must not change again. Whoever wants to change `name` or `publisher` has to replace this ADR first, for the reasons in 0005 and in the consequences below.

Alternatives considered:

- Keep `dabz`: nothing to migrate, and every account and token survives. It leaves the publisher out of step with the GitHub account, and the one-time cost of changing it only grows once links are shared.
- `Danglebz`, with a capital D: it would read better on the extension card, because the card shows the publisher verbatim. The ID in links, the README and the settings filter is lowercase, so the card would spell it differently from every place a user types it.
- Migrate the accounts and tokens to the new ID in code: not possible. VS Code scopes `globalState` and SecretStorage to the extension ID, and an extension can't read another one's storage (0005). A shared token API between the two IDs was rejected there for exposing tokens to any extension.

## Consequences

- Every existing user has to add their accounts again, once. The accounts (`globalState`, key `gitlabPipelines.accounts`) and the tokens (SecretStorage) stay under `dabz.gitlab-pipelines-multi`, and the new extension starts with none. The README says so under Install.
- The old extension must be uninstalled first (`code --uninstall-extension dabz.gitlab-pipelines-multi`). Installing the new `.vsix` doesn't replace it, because it is a different extension. Both register the same command IDs (`gitlabPipelines.*`) and view IDs, and VS Code rejects a second registration of a command ID, so with both installed one of them breaks.
- Anything that holds the old ID changes: links of the form `vscode://dabz.gitlab-pipelines-multi/mr?…`, the `@ext:dabz.gitlab-pipelines-multi` filter that Open Settings uses, and any `code --install-extension` or `--uninstall-extension` line a user wrote down. A link in the old format goes to the old extension, or to nothing once that is uninstalled. No released README or release note contained such a link.
- The git author name `DABz`, the licence holder and the historical `docs/specs/marketplace-publish.md` are not part of the rename. They keep their text.
- After this, the ID is permanent. Another change would repeat the whole cost above, for every user and every shared link.
