# 0005. Merge requests live inside this extension

## Status

Accepted, 2026-12-02. The publisher clause (`publisher` stays `dabz`) is superseded by [0007](0007-publisher-danglebz.md) on 2026-12-02: the publisher is now `danglebz`, so the extension ID is `danglebz.gitlab-pipelines-multi`. The rest stands.

## Context

The extension shows pipelines and jobs. Users also want to see the merge requests waiting for them, and to open one from a pipeline, a pasted URL or a link. The first phase is view only (a Merge Requests view and a merge request overview tab). Later phases may add comments, merging and diff review.

There are two places to build this: in this extension, or in a second extension that sits next to it.

The extension's ID is `<publisher>.<name>`, which is `dabz.gitlab-pipelines-multi`. VS Code scopes extension storage by that ID:

- the accounts (instance URL, display name, username, token scopes) are in `globalState`, under the key `gitlabPipelines.accounts`
- every token is in SecretStorage, one entry per account

A different extension ID can read neither. A second extension would start with no accounts and no tokens.

## Decision

Build merge requests inside this extension.

- `name` (`gitlab-pipelines-multi`) and `publisher` (`dabz`) stay as they are, so the extension ID and the stored accounts and tokens survive. `displayName` and the view container title stay too. The package `description` gains "merge request overviews".
- The merge request code lives in its own modules, so it can be split out later:
  - `src/mergeRequest.ts`: URL matching, the `vscode://` link parser, the loader for one merge request
  - `src/pipelineStatus.ts`: the status helpers that the merge request page shares with the pipeline tree
  - `src/mrPage.ts`: the overview page, built as HTML strings
  - `src/mrTree.ts`: the Merge Requests view
  - `src/mrOverview.ts`: the overview tabs
- The first three are plain Node and must not import `vscode`, directly or through another `src` module. `.oxlintrc.json` enforces it. They import only other plain-Node modules (`src/gitlab.ts`, `src/util.ts` and each other), never `accounts.ts` or the trees. The wiring (`mrTree.ts`, `mrOverview.ts`, `commands.ts`) is what ties them to the account store.

Alternatives considered:

- A separate extension for merge requests: a clean boundary and its own release, but it cannot see the accounts or tokens of this one. Every user would add every account and paste every token again, and the two extensions would then hold the same tokens twice.
- A separate extension that gets the token from this one through an exported API: no second token prompt, but any extension in the same extension host can read the exports of another, so any installed extension could then ask for every token. That removes the isolation SecretStorage gives.
- Renaming this extension to a broader name and migrating the accounts: the new ID starts with empty storage, and VS Code treats it as a new extension. The old one stays installed beside it until each user removes it.

## Consequences

- Existing users keep their accounts and tokens, with nothing to migrate.
- One package, one `.vsix`, one version (ADR 0004). A merge request change releases the whole extension.
- `name` and `publisher` can't change without every user losing their accounts and tokens. Whoever wants to rename the extension has to replace this ADR first.
- Splitting merge requests out later is cheap for the code, because the modules are separate and the plain-Node ones have no `vscode` dependency. It does not fix the storage problem above, so a split still needs a way to share accounts (and tokens) that doesn't hand them to any extension.
- The bundle grows by the description sanitizer (`sanitize-html`, bundled by esbuild into `dist/extension.js`). Nothing else ships, and `.vscodeignore` is unchanged (ADR 0002).
- The extension and its view container are still named "GitLab Pipelines", though it now shows merge requests too. Renaming would break the first point above, so the name stays.
