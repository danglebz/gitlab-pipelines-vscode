// Commit messages follow Conventional Commits: `<type>[(<scope>)][!]: <summary>`.
// The `commitlint` job (.github/workflows/ci.yml) checks every commit of a pull request.
// semantic-release reads the same format to pick the next version (release.config.mjs).
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    // A summary may start with a proper noun or a version, e.g. "Node 24 is required".
    'subject-case': [0],
  },
};
