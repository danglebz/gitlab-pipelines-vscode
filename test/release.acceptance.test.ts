// Acceptance tests for the release setup (ADR 0010): Release Please reads release-please-config.json and
// .release-please-manifest.json, and the `release` job of .github/workflows/ci.yml runs it on pushes to main.
// The expected values come from ADR 0010 and the commit rules in CONTRIBUTING.md, never from the files under test.
// Nothing here calls GitHub: what Release Please does with these files is checked on the first real release.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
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

function releaseJob(): string {
  const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  const start = ci.indexOf('\n  release:');
  assert.notEqual(start, -1, 'ci.yml has no release job');
  const next = ci.slice(start + 1).search(/\n {2}[a-z][\w-]*:\n/);
  return next === -1 ? ci.slice(start) : ci.slice(start, start + 1 + next);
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
  const job = releaseJob();
  assert.match(job, /if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
  assert.match(job, /needs: \[typecheck, lint, test, package\]/, 'a release only after the checks and the package pass');
  assert.match(job, /uses: googleapis\/release-please-action@[0-9a-f]{40} # v\d+\.\d+\.\d+/);
  assert.match(job, /config-file: release-please-config\.json/);
  assert.match(job, /manifest-file: \.release-please-manifest\.json/);
  assert.match(job, /gh release upload "\$TAG" "\$vsix/, 'the .vsix goes onto the GitHub Release');
});
