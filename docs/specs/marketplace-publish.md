# Spec: Marketplace publishing readiness (0.2.0)

> **Status, 2026-12-03: publishing is back, done differently.** [ADR 0013](../adr/0013-marketplace-with-trusted-publishing.md) publishes every release to the Marketplace from the CI `publish` job, with Trusted Publishing and under the MIT licence. Publisher `danglebz` (ADR 0007), with no `VSCE_PAT`, no `marketplace:publish` script and no `preview` flag. The acceptance criteria below are history. The tests in `test/package.acceptance.test.ts` and `test/release.acceptance.test.ts` hold the current rules.

> **Status, 2026-11-23: Marketplace publishing dropped.** The user decided not to publish. The extension ships as a private `.vsix` from `pnpm package`.
> - **Still in force:** AC-1 (now six files, no `LICENSE`), AC-4, AC-6, AC-8, AC-9, RF-1, RF-4, RF-5; AC-2 only for `icon`, `private`, `publisher` and no `repository`/`bugs`/`homepage`; AC-7 only for the affiliation notice and no relative links.
> - **Dropped:** AC-3 (license back to `UNLICENSED`, `LICENSE` removed), AC-5 and the `marketplace:publish` script, the Marketplace parts of AC-2 (`preview`, `galleryBanner`) and AC-7 (Marketplace install, Q & A line, Publishing section), RF-2 and RF-3 as publish checks, threats T1 and T4.
> - Acceptance tests now live in `test/package.acceptance.test.ts`.

Make the GitLab Pipelines (Multi-Instance) extension ready to publish to the VS Code Marketplace under the publisher `dabz`. After this branch, a maintainer who owns the publisher and a PAT can publish with one command. Nothing private ships in the `.vsix`, and the public listing has a license, an icon, a changelog and an affiliation notice.

## Acceptance criteria

- **AC-1 Package contents.** `vsce ls --no-dependencies` lists exactly these files, no more and no fewer: `package.json`, `README.md`, `CHANGELOG.md`, `LICENSE`, `dist/extension.js`, `media/pipeline.svg`, `media/icon.png`.
- **AC-2 Manifest.** `package.json` has:
  - `version` `0.2.0`, `license` `MIT`, `icon` `media/icon.png`, `preview` `true`
  - `galleryBanner` `{ "color": "#24292f", "theme": "dark" }`
  - `publisher` `dabz`, `private` `true`
  - no `repository`, `bugs` or `homepage` field
- **AC-3 License.** `LICENSE` holds the standard MIT text. Its first line is `MIT License` and it contains `Copyright (c) 2026 DABz`.
- **AC-4 Icon.** `media/icon.png` is a 256×256 PNG drawn as the `DESIGN.md` "Extension icon" row says.
- **AC-5 Publish script.** `pnpm run marketplace:publish` does three things in order:
  1. runs `pnpm run package`, which makes a production build and writes `gitlab-pipelines-multi-<version>.vsix`
  2. runs `vsce publish --packagePath` on exactly that file
  3. takes the token only from `VSCE_PAT` (or vsce's own `vsce login` store)

  The script text contains no token and no `--pat`/`-p` flag.
- **AC-6 No internal names.** No packaged file contains `example-corp` (any case), a local home path (`/Users/`), or the host of the `origin` git remote (checked when a remote exists; serves T3). The `gitlabPipelines.excludeProjects` description reads `` e.g. `acme/sandbox` (hides the whole namespace too) or `product/*-legacy` (`*` wildcard). ``. The `isExcluded` test data in `test/logFormat.test.ts` uses `acme/...`.
- **AC-7 README.**
  - The affiliation notice from `DESIGN.md` appears before the first `## ` heading.
  - The Install section first gives the Marketplace install under `### From the Marketplace` (`code --install-extension dabz.gitlab-pipelines-multi`), then the `.vsix` route under `### From a local build (.vsix)`.
  - The maintainer section is headed `## Development (maintainers)` and has a `### Publishing` subsection:
    - one-time: create publisher `dabz`, and an Azure DevOps PAT with the Marketplace › Manage scope and the shortest expiry
    - each release: version bump, CHANGELOG entry, then `(read -rs VSCE_PAT && [ -n "$VSCE_PAT" ] && export VSCE_PAT && pnpm run marketplace:publish)`. The token never lands in shell history, the subshell drops it however the command ends (Ctrl-C included), and an empty input stops before vsce can prompt for and store a PAT. Revoke the PAT after publishing
    - under "If the PAT route has stopped working:" a dated note on the global-PAT retirement, plus the Entra ID command `pnpm run package && env -u VSCE_PAT pnpm exec vsce publish --azure-credential --packagePath "gitlab-pipelines-multi-$(node -p 'require("./package.json").version').vsix"` and a reminder to unset `AZURE_*` variables
  - A line near the top: "Questions and feedback: use the Q & A tab on this Marketplace page."
  - The README has no relative markdown links or images. `vsce package` rejects them when there is no `repository` field.
- **AC-8 Changelog.** `CHANGELOG.md` starts with `# Changelog`. It has the entries `## 0.2.0 - 2026-11-23` (first release on the VS Code Marketplace), `## 0.1.2 - 2026-11-23` (maintenance, no change to the extension) and `## 0.1.1 - 2026-11-23` (initial release: a short summary of the README features). The first `## ` entry's version equals `package.json` `version`.
- **AC-9 Packaging path.** `pnpm package` exits 0 with no warnings and no prompts, and writes `gitlab-pipelines-multi-0.2.0.vsix`. Its `dist/extension.js` is the minified production build, with no `sourceMappingURL`. qa checks this by hand; it is not part of `pnpm test`.

## Out of scope

- Creating publisher `dabz`, creating the PAT, running the publish itself
- Open VSX, a CI publish job, a public mirror repo, renaming the extension
- Any change to extension behaviour in `src/`

## Decisions

- MIT license. The user confirms they may publish publicly.
- No `repository` field: the public listing never shows the internal GitLab hostname. `--allow-missing-repository` stays.
- `.vscodeignore` is an allowlist (`**`, then `!` entries for exactly the AC-1 files). A test guards it.
- Icon and banner as `DESIGN.md` says. No GitLab orange and no tanuki.
- Affiliation notice in README; the extension name stays.
- Publishing is a manual package.json script. No CI job.
- One version per feature branch. The branch's first commit bumps it, every commit on the branch carries it, and subjects read `vX.Y.Z: <type>[(<scope>)]: <summary>` (scope optional, as in Conventional Commits). The version and its CHANGELOG entry must agree by the end of the branch. This branch is `0.2.0`.
- Extras that ship with this branch but not in the package: ADRs in `docs/adr/`, the icon source `media/icon.svg`, and `.team/` in `.gitignore`.
- Every version bump adds a CHANGELOG entry.
- `"preview": true` while the version is 0.x.

## Global constraints

- No role runs `pnpm run marketplace:publish`, `vsce publish` or `vsce login`. Publishing is a human action.
- No token, PAT or credential in any file. Docs never put a token on a command line: the README reads it with `read -rs VSCE_PAT`.
- No `repository`, `bugs` or `homepage` field in `package.json`.
- No string `example-corp` (any case) in any packaged file.
- The version is `0.2.0`.
- Affiliation notice, exact text: "Not affiliated with or endorsed by GitLab Inc."
- Icon: white strokes on a `#24292f` rounded square, 256×256 PNG.
- Shipped text is in English.
- Roles don't commit. The lead commits.

## Contract

`package.json` (only these keys change; every other key stays as it is):

```json
"version": "0.2.0",
"license": "MIT",
"icon": "media/icon.png",
"preview": true,
"galleryBanner": { "color": "#24292f", "theme": "dark" },
"scripts": {
  "package": "node esbuild.mjs --production && vsce package --no-dependencies --allow-missing-repository",
  "marketplace:publish": "pnpm run package && vsce publish --no-dependencies --packagePath gitlab-pipelines-multi-<version>.vsix"
}
```

`<version>` comes from `package.json` at run time, for example through `$npm_package_version`. sre confirms that it expands under pnpm 10 without running the publish.

`.vscodeignore`:

```
**
!package.json
!README.md
!CHANGELOG.md
!LICENSE
!dist/extension.js
!media/pipeline.svg
!media/icon.png
```

`CHANGELOG.md` entry heading format: `## <semver> - <YYYY-MM-DD>`, newest first.

## Seams

- **S1 Manifest**: `package.json`, read with `JSON.parse`. Catches wrong or missing fields and script text. Misses validation done by the Marketplace server.
- **S2 Package list**: `node_modules/.bin/vsce ls --no-dependencies`, spawned from the test. If `dist/extension.js` is missing, the test first builds it with `node esbuild.mjs`. Catches leaked or missing files. Misses the files vsce generates itself and how the Marketplace renders them.
- **S3 Shipped files**: the S2 files read from disk (LICENSE, CHANGELOG, README text, the icon's PNG header, a search for internal names). Catches wrong content and size. Misses visual quality (ux review) and Marketplace rendering.
- **S4 Packaging run**: `pnpm package`, run by qa by hand. Catches vsce warnings, prompts and errors on the real path. Misses the upload.

Acceptance tests live in `test/marketplace.acceptance.test.ts`, which `pnpm test` picks up.

## Review focus

1. **Leaks into the public `.vsix`** (CLAUDE.md, DESIGN.md, `.team/`, `docs/`, `src/`, tests, the source map, `.env`). Expected: only the AC-1 files ship. Test: AC-1.
2. **Publishing a dev bundle left by `pnpm watch`** (unminified, with a sourcemap comment). Expected: publish always rebuilds production first. Test: the script runs `pnpm run package` before `vsce publish`; AC-9 checks for no `sourceMappingURL`.
3. **Publishing the wrong `.vsix`** (`gitlab-pipelines-multi-0.1.1.vsix` is still in the repo root). Expected: `--packagePath` names the file for the current version. Test: the script references the versioned file name, not a glob.
4. **CHANGELOG forgotten on a bump.** Expected: the first entry matches `package.json` `version`. Test: AC-8.
5. **Relative README links or images**, which break `vsce package` when there is no repository. Expected: none. Test: AC-7 checks the README for links whose target isn't `http(s)://` or `#`.

## Threat model

- **T1 PAT leak.** The PAT lives only in `VSCE_PAT` or vsce's keychain login. Never in package.json, `.env`, docs or examples. gitleaks runs in DoD.
- **T2 Private files in the public package.** The allowlist (`.vscodeignore`) plus the AC-1 test.
- **T3 Internal hostnames or names in the listing.** No `repository` field, plus the AC-6 search over every packaged file, including `dist/extension.js`.
- **T4 An agent publishes by accident.** The global constraint forbids running publish or login. No test calls it.
- **T5 A source map exposes source paths.** It is excluded by the allowlist, and the production build has no source map.
