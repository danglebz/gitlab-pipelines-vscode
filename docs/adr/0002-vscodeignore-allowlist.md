# 0002. `.vscodeignore` is an allowlist

## Status

Accepted, 2026-11-23. Updated the same day: the Marketplace listing was dropped and `LICENSE` no longer ships. The allowlist stays, so a private `.vsix` passed around by hand carries no private files either.

Updated 2026-12-02: `LICENSE.md` ships again, so the licence text travels with the `.vsix` ([0008](0008-public-home-on-github.md)). The list below is the original six files plus that one.

## Context

Until 0.1.1, `.vscodeignore` was a denylist: it named `.vscode/**`, `src/**`, `test/**`, `scripts/**`, `node_modules/**`, source maps, `*.ts`, build and config files, and `*.vsix`. Anything not named shipped. Several files now in the repository root are not named, for example `CLAUDE.md`, `DESIGN.md`, `docs/` and `.team/`. A local `.env` would ship too.

The `.vsix` is handed to other people, so an unnamed file leaking into it is a disclosure, not just wasted bytes. A denylist only protects against files someone remembered to name.

## Decision

`.vscodeignore` starts with `**` (ignore everything), then re-includes exactly the files that ship, one `!` line each:

- `package.json`, `README.md`, `CHANGELOG.md` (and `LICENSE.md`, added by 0008)
- `dist/extension.js`
- `media/pipeline.svg`, `media/icon.png`

The media files are named one by one instead of `!media/**`, so the icon source `media/icon.svg` and any future media file do not ship by default.

A test guards the list. `test/package.acceptance.test.ts` runs `vsce ls --no-dependencies` and requires the output to equal the files in this list exactly (AC-1). It also checks that nothing under `src/`, `test/`, `docs/` or `.team/`, no `CLAUDE.md`, `DESIGN.md`, source map or `.env*` file is listed (RF-1).

## Consequences

- A new file stays out of the package until someone adds a `!` line for it. This is the safe default for a package that leaves the machine.
- Adding a runtime file, such as a new image, means editing `.vscodeignore` and the expected list in the test together. Forgetting the `.vscodeignore` line makes the extension ship without the file, so check the extension in the Extension Development Host or from a built `.vsix` after adding assets.
- Nothing from `node_modules/` ships. This works because esbuild bundles all dependencies into `dist/extension.js` (only `vscode` is external). If a dependency ever has to ship unbundled, this decision needs another look.
- The test needs `dist/extension.js`. It builds the file first when it is missing, so a first `pnpm test` is slower.
- `vsce` adds its own files to the `.vsix` (`extension.vsixmanifest` and `[Content_Types].xml`). `vsce ls` does not list them, and the test does not cover them.
