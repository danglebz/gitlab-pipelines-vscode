# 0014. The extension name is `gitlab-pipelines-multi-instance`, shown as "GitLab Pipelines for Multiple Instances"

## Status

Accepted, 2026-12-07. The display name was added the same day, after the 2.0.0 publish failed.

- Supersedes the `name` clause of [0007](0007-publisher-danglebz.md), which kept `name` at `gitlab-pipelines-multi` and said the ID must not change again. The publisher `danglebz` stands.
- Changes the listing ID in [0013](0013-marketplace-with-trusted-publishing.md). The rest of 0013 stands.

## Context

[0013](0013-marketplace-with-trusted-publishing.md) publishes every release to the VS Code Marketplace. The first try, for 1.1.0, got through Trusted Publishing and then failed:

> The extension 'gitlab-pipelines-multi' already exists in the Marketplace. Please use a different 'name' in the package.json file

The Marketplace needs the `name` in `package.json` to be unique across every publisher, not only within one. A name stays taken even after its extension is deleted. No public extension uses `gitlab-pipelines-multi`, so a private or deleted one holds it, and nobody here can release it.

Once that was fixed, the 2.0.0 publish failed on the display name:

> This extension display name is taken. Please try a different one.

Display names are unique on the Marketplace too, and no public extension shows "GitLab Pipelines (Multi-Instance)". The same hidden extension most likely holds both, perhaps an earlier upload of this one.

The extension ID is `<publisher>.<name>`. As [0007](0007-publisher-danglebz.md) explains, VS Code keeps the accounts (`globalState`) and the tokens (SecretStorage) per extension ID, so a new ID starts with none. The extension had been public for four days, on GitHub Releases only.

## Decision

`name` is `gitlab-pipelines-multi-instance`, and the extension ID is `danglebz.gitlab-pipelines-multi-instance`.

- `publisher` stays `danglebz`.
- `displayName` is "GitLab Pipelines for Multiple Instances", released as 2.0.1, and the headings of both READMEs follow it. The display name is not part of the ID, so this change costs users nothing.
- The `.vsix` is `gitlab-pipelines-multi-instance-<version>.vsix`, and the CI artifact and the Release Please package take the same name.
- The link format is `vscode://danglebz.gitlab-pipelines-multi-instance/mr?url=<encoded merge request URL>`.
- The change is released as 2.0.0, a breaking change, because every user of an earlier version has to add their accounts again.
- The README's migration note covers both old IDs, `danglebz.gitlab-pipelines-multi` and `dabz.gitlab-pipelines-multi`.
- The ID must not change again. Anyone who wants to change `name` or `publisher` has to replace this ADR first.

### Alternatives considered

- **Ask Microsoft to release the name.** There is no promised process or timeline, and the owner may not agree. Meanwhile the extension would stay off the Marketplace.
- **Publish only on GitHub Releases.** No rename, but users would have to update by hand again, the problem 0013 set out to fix.
- **`multi-gitlab-pipelines`, or other names.** They work as well, but `gitlab-pipelines-multi-instance` keeps the old name as its prefix.
- **"Multi-GitLab Pipelines" as the display name.** Shorter, but further from the name users already know.

## Consequences

- Every user of 1.1.0 or earlier has to uninstall the old extension (`code --uninstall-extension danglebz.gitlab-pipelines-multi`), reload VS Code and add their accounts again, once. Both register the same command and view IDs, so with both installed one of them breaks.
- `vscode://danglebz.gitlab-pipelines-multi/mr?…` links go to the old extension, or to nothing once it is uninstalled.
- 1.1.0 and 2.0.0 never reach the Marketplace. The first version there is 2.0.1.
- If the Marketplace refuses the new display name as well, the `publish` job fails again. Changing `displayName` again is safe, because it is not part of the ID.
