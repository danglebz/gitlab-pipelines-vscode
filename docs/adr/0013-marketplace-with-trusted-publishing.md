# 0013. Publish to the VS Code Marketplace with Trusted Publishing, under the MIT licence

## Status

Accepted, 2026-12-03.

- Reverses the decision of 2026-11-23 not to publish, recorded in [`docs/specs/marketplace-publish.md`](../specs/marketplace-publish.md).
- Changes the licence terms that [0008](0008-public-home-on-github.md) kept, proprietary and all rights reserved, to MIT.
- Extends [0010](0010-releases-with-release-please.md): a release also goes to the Marketplace.
- The listing ID is changed by [0014](0014-name-gitlab-pipelines-multi-instance.md): the name `gitlab-pipelines-multi` was taken on the Marketplace, so the extension is published as `danglebz.gitlab-pipelines-multi-instance`, and the `.vsix` is `gitlab-pipelines-multi-instance-<version>.vsix`.

## Context

Since [0009](0009-move-to-github.md) the source has been public on GitHub, and every release has been a GitHub Release with the `.vsix` attached. To install it, a user downloaded the `.vsix` and ran a command. VS Code never updated it, so every user had to notice each new version and install it by hand, security fixes included.

The VS Code Marketplace is where VS Code users look for extensions, and VS Code updates an extension installed from it by itself.

A public listing also needs terms that let people use the extension. "Proprietary, all rights reserved" gave them none.

Publishing needs a credential. The usual one is an Azure DevOps personal access token kept as a `VSCE_PAT` secret. It expires and has to be renewed, anyone who gets it can publish under the publisher, and Microsoft is retiring the global personal access tokens that `vsce` has used.

The Marketplace also offers Trusted Publishing. A policy on the publisher names a GitHub repository, a workflow file and, optionally, a GitHub environment. A job that matches the policy runs `vsce publish --oidc`, which swaps the job's GitHub OIDC token for a Marketplace credential that expires after 15 minutes. Each OIDC token can be swapped only once.

## Decision

**Licence.** MIT, in `LICENSE.md` and in the `license` field of `package.json`, copyright DABz.

**Listing.** The extension is published as `danglebz.gitlab-pipelines-multi`, under the publisher from [0007](0007-publisher-danglebz.md). `package.json` gets these listing fields:

| Field | Value |
|---|---|
| `galleryBanner` | `{ "color": "#24292f", "theme": "dark" }` |
| `pricing` | `Free` |
| `qna` | the GitHub issues |

- No `preview` flag: the extension is past 1.0.
- No `badges` or `sponsor`.
- `private: true` stays. It only stops `npm publish`, and vsce ignores it.

**Every release is published, automatically.** A new `publish` job in `.github/workflows/ci.yml`:

- runs after `release`, and only when Release Please has just created a release (its `release_created` output)
- runs in the GitHub environment `marketplace`, which accepts deployments from `main` only
- has `contents: read` and `id-token: write`, and is the only job in `ci.yml` with `id-token`
- downloads the `.vsix` that the `package` job built from the release commit, the same file that is on the GitHub Release
- runs `vsce publish --oidc --skip-duplicate --packagePath gitlab-pipelines-multi-<version>.vsix`

**The Trusted Publishing policy** on the `danglebz` publisher:

| Field | Value |
|---|---|
| Repository owner | `danglebz` |
| Repository | `gitlab-pipelines-vscode` |
| Workflow | `ci.yml` |
| Environment | `marketplace` |

**Nobody publishes by hand.** There is no `vsce login`, no `vsce publish` outside that job, no `VSCE_PAT` and no publish script in `package.json`. `test/package.acceptance.test.ts` and `test/release.acceptance.test.ts` check this.

**Install.** The README's install steps lead with the Marketplace. The `.vsix` from GitHub Releases, and building from source, stay as other ways to install.

### Alternatives considered

- **A personal access token in a `VSCE_PAT` secret.** It works, but it is a long-lived secret to renew, global tokens are being retired, and a leaked token publishes anything.
- **Microsoft Entra ID (`--azure-credential`) with a managed identity.** It needs no token either, but it needs an Azure subscription, a managed identity and a federated credential, for a project with one maintainer.
- **Publishing by hand when releasing.** It adds a step to forget, and puts a credential on a laptop.
- **Publishing from the `release` job.** That job can write to the repository. A separate job keeps `id-token` away from `contents: write`, and lets the environment limit it to `main`.
- **Publishing to Open VSX as well**, for VSCodium and other editors built on VS Code. Left for later: it needs its own namespace and token.

## Consequences

- An extension installed from the Marketplace updates itself, security fixes included. `SECURITY.md` says so.
- The first version on the Marketplace is the first release after this change.
- **One-time setup by the maintainer.** Before that release, the maintainer signs in to the Marketplace's publisher management page, creates the `danglebz` publisher (or confirms it exists) and adds the Trusted Publishing policy above. Without the policy, the `publish` job fails. The GitHub Release still stands.
- **When the `publish` job fails,** the tag and the GitHub Release already exist. Fix the cause, then use **Re-run failed jobs** on the run. `--skip-duplicate` makes a re-run harmless once the version is up. The `.vsix` is a workflow artifact for 30 days. After that, the job can't be re-run, and the next release carries the change.
- **Renames break the policy.** If the repository, `ci.yml` or the `marketplace` environment is renamed, update the policy on the Marketplace at the same time.
- **The listing is built from the `.vsix`:** `README.md`, `CHANGELOG.md` and `package.json`. The README must keep passing vsce's checks: no relative links and no SVG images from untrusted hosts. The acceptance tests already check this.
- **Bad versions can't be replaced.** The Marketplace never takes the same version twice, so a bad version is fixed by the next release. Never run `vsce unpublish`: it removes the extension, with its installs and ratings.
