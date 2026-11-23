# 0001. No `repository` field in package.json

## Status

Superseded, 2026-11-23. The extension is no longer published to the VS Code Marketplace, so there is no public listing to protect. The practical parts stay: `--allow-missing-repository` keeps `vsce package` from prompting, and the README keeps only absolute links because a relative one still makes `vsce package` fail without a repository.

## Context

The source of this extension lives on a self-hosted GitLab instance. The extension's public listing on the VS Code Marketplace is built from `package.json`. The listing's Resources links (Repository, Issues, Homepage) come from the `repository`, `bugs` and `homepage` fields. A `repository` URL would put the internal GitLab hostname on a public page.

`vsce` 4.1.1 also uses `repository` for two other things:

- Without it, `vsce package` warns that the field is missing and asks "Do you want to continue? [y/N]", unless `--allow-missing-repository` is passed. A prompt breaks a scripted package or publish run.
- It rewrites relative links and images in `README.md` against the repository URL. Without a repository (and without `--baseContentUrl` / `--baseImagesUrl`), a relative link or image makes `vsce package` fail.

## Decision

- `package.json` has no `repository`, `bugs` or `homepage` field.
- The `package` script keeps `--allow-missing-repository`, so packaging never prompts.
- `README.md` uses only absolute `https://` links and `#` anchors, and no images. `test/package.acceptance.test.ts` checks this (AC-7, RF-5).

## Consequences

- The public listing never shows the internal GitLab hostname.
- The listing has no Repository or Issues link, so users have no way to report a bug from the Marketplace page.
- The README cannot ship screenshots from the repository. An image would need an absolute URL on a public host, which this decision does not provide.
- If the project later gets a public home, reverse this: add `repository` (and `bugs`), drop `--allow-missing-repository`, and update the README and the acceptance test.
