// Commit messages follow Conventional Commits: `<type>[(<scope>)][!]: <summary>`.
// The `commitlint` job (.github/workflows/ci.yml) checks every commit of a pull request.
// Release Please reads the same format to pick the next version (release-please-config.json).
export default {
  extends: ['@commitlint/config-conventional'],
  // Dependabot's headers follow the format (commit-message in .github/dependabot.yml), but it writes its own
  // bodies (release notes, a list of the updated dependencies), which these rules don't fit and nobody can
  // edit. Its commits end with this sign-off.
  ignores: [(message) => message.includes('Signed-off-by: dependabot[bot] <support@github.com>')],
  rules: {
    // A summary may start with a proper noun or a version, e.g. "Node 24 is required".
    'subject-case': [0],
  },
};
