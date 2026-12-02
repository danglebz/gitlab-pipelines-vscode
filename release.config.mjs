// semantic-release: the `release` job of .github/workflows/ci.yml runs this on every push to main.
// From the Conventional Commits since the last vX.Y.Z tag it picks the next version
// (fix → patch, feat → minor, ! or BREAKING CHANGE → major; other types release nothing), then:
//   1. adds the entry to CHANGELOG.md
//   2. sets `version` in package.json and builds the .vsix
//   3. commits both to main as "chore(release): X.Y.Z [skip ci]" and tags vX.Y.Z
//   4. creates the GitHub Release, with the .vsix attached
import { readFileSync } from 'node:fs';

// The changelog plugin writes new entries below this title. It is everything above the first
// "## " entry, so the intro paragraph stays at the top of the file.
const changelog = readFileSync(new URL('./CHANGELOG.md', import.meta.url), 'utf8');
const firstEntry = changelog.indexOf('\n## ');
const changelogTitle = (firstEntry === -1 ? changelog : changelog.slice(0, firstEntry)).trim();

// Dates in the local time zone (the release job sets TZ), as YYYY-MM-DD.
const localDate = (date) =>
  new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(date));

const preset = 'conventionalcommits';
const presetConfig = {
  // Section names follow Keep a Changelog. Types not listed here release nothing and stay out of the notes.
  types: [
    { type: 'feat', section: 'Added' },
    { type: 'fix', section: 'Fixed' },
    { type: 'perf', section: 'Changed' },
    { type: 'revert', section: 'Changed' },
  ],
};

export default {
  // Explicit, so the release never depends on `repository` in package.json (ADR 0009).
  repositoryUrl: 'https://github.com/danglebz/gitlab-pipelines-vscode.git',
  branches: ['main'],
  tagFormat: 'v${version}',
  plugins: [
    ['@semantic-release/commit-analyzer', { preset, presetConfig }],
    [
      '@semantic-release/release-notes-generator',
      {
        preset,
        presetConfig,
        // The CHANGELOG ships in the .vsix: keep it link-free, so it names no host.
        linkCompare: false,
        linkReferences: false,
        writerOpts: {
          formatDate: localDate,
          // "## <semver> - <YYYY-MM-DD>", the heading test/package.acceptance.test.ts checks (AC-8).
          headerPartial: '## {{version}} - {{date}}\n',
          commitPartial: '- {{#if scope}}**{{scope}}:** {{/if}}{{#if subject}}{{subject}}{{else}}{{header}}{{/if}}\n',
        },
      },
    ],
    ['@semantic-release/changelog', { changelogFile: 'CHANGELOG.md', changelogTitle }],
    [
      '@semantic-release/exec',
      // npm pkg set keeps the file's formatting. `pnpm package` always builds for production first.
      { prepareCmd: 'npm pkg set version=${nextRelease.version} && pnpm package < /dev/null' },
    ],
    [
      '@semantic-release/git',
      { assets: ['package.json', 'CHANGELOG.md'], message: 'chore(release): ${nextRelease.version} [skip ci]' },
    ],
    [
      '@semantic-release/github',
      {
        assets: [{ path: 'gitlab-pipelines-multi-*.vsix', label: 'VS Code extension (.vsix)' }],
        // No comments on issues and pull requests, no labels, and no "release is failing" issue: the workflow log
        // says what failed. A condition of `false` is the current way to turn them off (`successComment: false`
        // and `failComment: false` still work, but the plugin logs a deprecation warning for them).
        successCommentCondition: false,
        failCommentCondition: false,
        releasedLabels: false,
      },
    ],
  ],
};
