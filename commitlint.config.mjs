// Commit messages follow Conventional Commits: `<type>[(<scope>)][!]: <summary>`.
// The `commitlint` job (.github/workflows/ci.yml) checks every commit of a pull request.
// Release Please reads the same format to pick the next version (release-please-config.json).
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    // A summary may start with a proper noun or a version, e.g. "Node 24 is required".
    'subject-case': [0],
  },
};
