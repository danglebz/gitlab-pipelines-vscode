// Acceptance tests for the release setup (ADR 0010): Release Please reads release-please-config.json and
// .release-please-manifest.json, and the `release` job of .github/workflows/ci.yml runs it on pushes to main.
// Since ADR 0013 the `publish` job then sends the released .vsix to the VS Code Marketplace through Trusted Publishing.
// The expected values come from ADR 0010, ADR 0013 and the commit rules in CONTRIBUTING.md, never from the files under test.
// Nothing here calls GitHub or the Marketplace: what they do with these files is checked on the first real release.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');

interface ChangelogSection {
  type: string;
  section: string;
  hidden?: boolean;
}

interface ReleasePleaseConfig {
  'release-type'?: unknown;
  'include-component-in-tag'?: unknown;
  'include-v-in-tag'?: unknown;
  'changelog-sections'?: ChangelogSection[];
  packages?: Record<string, { 'changelog-path'?: unknown }>;
}

interface Manifest {
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
}

function readCi(): string {
  return readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
}

/** The text of one job of ci.yml, from its `  <name>:` line to the next job's (comments above the next job included). */
function ciJob(name: string): string {
  const ci = readCi();
  const start = ci.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, `ci.yml has no ${name} job`);
  const next = ci.slice(start + 1).search(/\n {2}[a-z][\w-]*:\n/);
  return next === -1 ? ci.slice(start) : ci.slice(start, start + 1 + next);
}

/** The lines of a job that are not comments, so that a comment can't satisfy or break an assertion. */
function withoutComments(text: string): string {
  return text.split('\n').filter((line) => !/^\s*#/.test(line)).map((line) => line.replace(/\s+#.*$/, '')).join('\n');
}

test('ADR 0010: the Release Please manifest holds the version in package.json', () => {
  const manifest = readJson('.release-please-manifest.json');
  const { version } = readJson('package.json') as Manifest;
  assert.deepEqual(manifest, { '.': version }, 'the release pull request sets both; out of step, the next version is computed from the wrong one');
});

test('ADR 0010: one node package at the root, tagged vX.Y.Z as before, with its entries in CHANGELOG.md', () => {
  const config = readJson('release-please-config.json') as ReleasePleaseConfig;
  assert.equal(config['release-type'], 'node');
  assert.deepEqual(Object.keys(config.packages ?? {}), ['.']);
  assert.equal(config.packages?.['.']?.['changelog-path'], 'CHANGELOG.md');
  assert.equal(config['include-component-in-tag'], false, 'the tag must stay vX.Y.Z, without the package name');
  assert.notEqual(config['include-v-in-tag'], false, 'the tag must keep its v');
});

test('ADR 0010: feat, fix, perf and revert release, under Keep a Changelog section names; docs, build, ci, chore, refactor, test and style release nothing', () => {
  const sections = (readJson('release-please-config.json') as ReleasePleaseConfig)['changelog-sections'] ?? [];
  const visible = Object.fromEntries(sections.filter((s) => s.hidden !== true).map((s) => [s.type, s.section]));
  assert.deepEqual(visible, { feat: 'Added', fix: 'Fixed', perf: 'Changed', revert: 'Changed' });
  const hidden = sections.filter((s) => s.hidden === true).map((s) => s.type).sort();
  assert.deepEqual(hidden, ['build', 'chore', 'ci', 'docs', 'refactor', 'style', 'test']);
});

test('ADR 0010: semantic-release is gone: no release.config.mjs and no semantic-release package', () => {
  assert.equal(existsSync(join(ROOT, 'release.config.mjs')), false);
  const { dependencies = {}, devDependencies = {} } = readJson('package.json') as Manifest;
  const names = [...Object.keys(dependencies), ...Object.keys(devDependencies)];
  assert.deepEqual(names.filter((name) => name.includes('semantic-release')), []);
});

test('ADR 0010: the release job runs Release Please, pinned to a commit SHA, on pushes to main, and attaches the .vsix', () => {
  const job = ciJob('release');
  assert.match(job, /if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
  assert.match(job, /needs: \[typecheck, lint, test, package\]/, 'a release only after the checks and the package pass');
  assert.match(job, /uses: googleapis\/release-please-action@[0-9a-f]{40} # v\d+\.\d+\.\d+/);
  assert.match(job, /config-file: release-please-config\.json/);
  assert.match(job, /manifest-file: \.release-please-manifest\.json/);
  assert.match(job, /gh release upload "\$TAG" "\$vsix/, 'the .vsix goes onto the GitHub Release');
});

test('ADR 0013: the release job hands release_created and the version to the publish job', () => {
  const job = withoutComments(ciJob('release'));
  assert.match(job, /\n {4}outputs:\n {6}release_created: \$\{\{ steps\.release\.outputs\.release_created \}\}\n {6}version: \$\{\{ steps\.release\.outputs\.version \}\}\n/);
});

test('ADR 0013: the publish job runs only right after a release, in the marketplace environment, and publishes that version\'s .vsix with --oidc', () => {
  const job = withoutComments(ciJob('publish'));
  assert.match(job, /\n {4}needs: release\n/);
  assert.match(job, /\n {4}if: needs\.release\.outputs\.release_created == 'true'\n/, 'publish only when Release Please has just created a release');
  assert.match(job, /\n {4}environment: marketplace\n/, 'the Trusted Publishing policy names this environment');
  assert.match(job, /\n {4}permissions:\n {6}contents: read\n {6}id-token: write\n(?! {6})/, 'read the repository and request an OIDC token, nothing more');
  assert.match(ciJob('publish'), /uses: actions\/download-artifact@[0-9a-f]{40} # v\d+\.\d+\.\d+\n\s+with:\n\s+name: gitlab-pipelines-multi-instance-\$\{\{ github\.sha \}\}\n/, 'the .vsix the package job built, the one on the GitHub Release');
  assert.match(job, /run: pnpm exec vsce publish --oidc --skip-duplicate --packagePath "gitlab-pipelines-multi-instance-\$\{VERSION\}\.vsix" < \/dev\/null\n/);
  assert.match(job, /VERSION: \$\{\{ needs\.release\.outputs\.version \}\}/);
});

test('ADR 0013: in ci.yml only the publish job may request an OIDC token, and the workflow itself only reads', () => {
  const ci = withoutComments(readCi());
  const jobs = ci.slice(ci.indexOf('\njobs:\n'));
  const grants = jobs.split('\n').filter((line) => /\bid-token:/.test(line));
  assert.deepEqual(grants, ['      id-token: write'], 'exactly one id-token grant');
  assert.ok(withoutComments(ciJob('publish')).includes('      id-token: write'), 'and it is in the publish job');
  assert.match(ci, /\npermissions:\n {2}contents: read\n(?! )/, 'the workflow-wide default stays read-only');
});

test('ADR 0013: no workflow uses a Marketplace personal access token', () => {
  const dir = join(ROOT, '.github/workflows');
  for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
    const text = withoutComments(readFileSync(join(dir, file), 'utf8'));
    assert.doesNotMatch(text, /VSCE_PAT/, `${file} mentions VSCE_PAT`);
    assert.doesNotMatch(text, /vsce\s+(?:login|publish\b[^\n]*\s(?:--pat|-p)\b)/, `${file} logs in or publishes with a token`);
  }
});
