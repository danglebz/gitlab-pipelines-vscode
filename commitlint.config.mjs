// Commit messages follow Conventional Commits: `<type>[(<scope>)][!]: <summary>`.
// The `commitlint` CI job checks every commit on a branch that isn't on main yet.
// semantic-release reads the same format to pick the next version (release.config.mjs).
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    // A summary may start with a proper noun or a version, e.g. "Node 24 is required".
    'subject-case': [0],
  },
};
