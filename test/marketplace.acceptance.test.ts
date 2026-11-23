// Acceptance tests for docs/specs/marketplace-publish.md (AC-1..AC-8, review focus RF-1..RF-5).
// AC-9 (`pnpm package` run) is checked by hand and is not part of `pnpm test`.
//
// Seams (from the spec):
//   S1 manifest      package.json, read with JSON.parse
//   S2 package list  `vsce ls --no-dependencies`, spawned from the test
//   S3 shipped files the listed files, read from disk
//
// Every expected value below comes from the spec (or from the standard MIT text / PNG format),
// never from the code under test. Nothing is mocked: the real vsce and the real files are used.
// All I/O is lazy, so skipped tests touch nothing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';

const ROOT = resolve(import.meta.dirname, '..');

// ---------------------------------------------------------------------------------------------
// Spec literals
// ---------------------------------------------------------------------------------------------

/** AC-1: the exact set of files that ship. */
const PACKAGED_FILES = [
  'package.json',
  'README.md',
  'CHANGELOG.md',
  'LICENSE',
  'dist/extension.js',
  'media/pipeline.svg',
  'media/icon.png',
];

/** Global constraint: the affiliation notice, exact text. */
const AFFILIATION_NOTICE = 'Not affiliated with or endorsed by GitLab Inc.';

/** AC-6: the `gitlabPipelines.excludeProjects` markdownDescription after the rename (plan sre-4 pins the full string). */
const EXCLUDE_PROJECTS_DESCRIPTION =
  'Project or namespace paths to hide, e.g. `acme/sandbox` (hides the whole namespace too) or `product/*-legacy` (`*` wildcard).';

const PUBLISH_SCRIPT = 'marketplace:publish';

// ---------------------------------------------------------------------------------------------
// S1: manifest
// ---------------------------------------------------------------------------------------------

interface Manifest {
  version?: unknown;
  license?: unknown;
  icon?: unknown;
  preview?: unknown;
  galleryBanner?: unknown;
  publisher?: unknown;
  private?: unknown;
  scripts?: Record<string, string>;
  contributes?: {
    configuration?: { properties?: Record<string, { markdownDescription?: string }> };
  };
}

function readManifest(): Manifest {
  return JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as Manifest;
}

function script(name: string): string {
  const value = readManifest().scripts?.[name];
  assert.equal(typeof value, 'string', `package.json scripts["${name}"] is missing`);
  return value as string;
}

/**
 * Resolve `$npm_package_version` / `${npm_package_version}` to the current version, the way
 * `pnpm run` does, and return the file name given to `--packagePath` (quotes stripped).
 */
function publishPackagePath(): string {
  const { version } = readManifest();
  assert.equal(typeof version, 'string', 'package.json version is missing');
  const resolved = script(PUBLISH_SCRIPT).replaceAll('${npm_package_version}', version as string).replaceAll('$npm_package_version', version as string);
  const match = /--packagePath(?:\s+|=)(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(resolved);
  assert.ok(match, `scripts["${PUBLISH_SCRIPT}"] has no --packagePath: ${resolved}`);
  return (match[1] ?? match[2] ?? match[3]) as string;
}

// ---------------------------------------------------------------------------------------------
// S2: package list
// ---------------------------------------------------------------------------------------------

let packagedFilesCache: string[] | undefined;

/** Files that `vsce ls --no-dependencies` would put in the .vsix. Builds dist/ first when it is missing. */
function packagedFiles(): string[] {
  if (packagedFilesCache) return packagedFilesCache;
  if (!existsSync(join(ROOT, 'dist/extension.js'))) {
    const build = spawnSync(process.execPath, ['esbuild.mjs'], { cwd: ROOT, encoding: 'utf8', timeout: 120_000 });
    assert.equal(build.status, 0, `node esbuild.mjs failed (status ${build.status}): ${build.stdout}${build.stderr}${build.error ?? ''}`);
  }
  const ls = spawnSync(join(ROOT, 'node_modules/.bin/vsce'), ['ls', '--no-dependencies'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'], // no stdin: a prompt would fail instead of hanging the run
    timeout: 60_000,
  });
  assert.equal(ls.status, 0, `vsce ls failed (status ${ls.status}): ${ls.stdout}${ls.stderr}${ls.error ?? ''}`);
  packagedFilesCache = ls.stdout
    .split('\n')
    .map((line) => line.trim().replaceAll('\\', '/'))
    .filter((line) => line.length > 0);
  return packagedFilesCache;
}

// ---------------------------------------------------------------------------------------------
// S3: shipped files
// ---------------------------------------------------------------------------------------------

function readShipped(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), 'utf8');
}

/** The text of a Markdown section: from its heading line up to the next heading of the same or a higher level. */
function markdownSection(markdown: string, headingPattern: RegExp, level: number): string {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => new RegExp(`^#{${level}}\\s+`).test(line) && headingPattern.test(line));
  assert.notEqual(start, -1, `no level-${level} heading matching ${headingPattern}`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const hashes = /^(#{1,6})\s/.exec(lines[i])?.[1];
    if (hashes && hashes.length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

/** Drop fenced and inline code, which markdown renderers (and vsce) do not treat as links. */
function stripCode(markdown: string): string {
  return markdown.replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[^\n]*$/gm, '').replace(/`[^`\n]*`/g, '');
}

/** Every link or image target in a Markdown file: inline `](target)`, reference definitions, and HTML src/href. */
function linkTargets(markdown: string): string[] {
  const text = stripCode(markdown);
  const targets: string[] = [];
  for (const m of text.matchAll(/\]\(\s*<?([^)\s>]*)/g)) targets.push(m[1]);
  for (const m of text.matchAll(/^ {0,3}\[[^\]\n]+\]:\s*<?([^\s>]+)/gm)) targets.push(m[1]);
  for (const m of text.matchAll(/<(?:img|a|source|video|audio)\b[^>]*?\b(?:src|href)\s*=\s*["']([^"']*)["']/gi)) targets.push(m[1]);
  return targets;
}

function relativeTargets(markdown: string): string[] {
  return linkTargets(markdown).filter((target) => !/^https?:\/\//i.test(target) && !target.startsWith('#'));
}

interface ChangelogEntry {
  heading: string;
  version: string;
  date: string;
  body: string;
}

const CHANGELOG_HEADING = /^## (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?) - (\d{4}-\d{2}-\d{2})$/;

function changelogHeadings(changelog: string): string[] {
  return stripCode(changelog)
    .split(/\r?\n/)
    .filter((line) => line.startsWith('## '));
}

function changelogEntries(changelog: string): ChangelogEntry[] {
  const lines = changelog.split(/\r?\n/);
  const entries: ChangelogEntry[] = [];
  lines.forEach((line, i) => {
    const m = CHANGELOG_HEADING.exec(line);
    if (!m) return;
    const next = lines.findIndex((l, j) => j > i && l.startsWith('## '));
    entries.push({ heading: line, version: m[1], date: m[2], body: lines.slice(i + 1, next === -1 ? lines.length : next).join('\n').trim() });
  });
  return entries;
}

function compareSemver(a: string, b: string): number {
  const [pa, pb] = [a, b].map((v) => v.split('-')[0].split('.').map(Number));
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/** Pixels of an 8-bit, non-interlaced PNG as RGBA. Throws on formats the icon is not expected to use. */
function decodePng(file: Buffer): { width: number; height: number; rgba: Uint8Array } {
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let interlace = -1;
  let palette: Uint8Array = new Uint8Array(0);
  let transparency: Uint8Array = new Uint8Array(0);
  const compressed: Buffer[] = [];
  for (let offset = 8; offset + 8 <= file.length; ) {
    const length = file.readUInt32BE(offset);
    const type = file.toString('ascii', offset + 4, offset + 8);
    const data = file.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') transparency = data;
    else if (type === 'IDAT') compressed.push(data);
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  const channels = ({ 2: 3, 3: 1, 6: 4 } as Record<number, number>)[colorType];
  assert.ok(bitDepth === 8 && interlace === 0 && channels, `icon.png: unsupported PNG (bit depth ${bitDepth}, color type ${colorType}, interlace ${interlace}); use 8-bit RGB, RGBA or palette, not interlaced`);

  const raw = inflateSync(Buffer.concat(compressed));
  const stride = width * channels;
  const scan = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const byte = raw[y * (stride + 1) + 1 + x];
      const left = x >= channels ? scan[y * stride + x - channels] : 0;
      const up = y > 0 ? scan[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? scan[(y - 1) * stride + x - channels] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const [pl, pu, pul] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - upLeft)];
        predictor = pl <= pu && pl <= pul ? left : pu <= pul ? up : upLeft;
      } else assert.ok(filter === 0, `icon.png: bad PNG filter type ${filter}`);
      scan[y * stride + x] = (byte + predictor) & 0xff;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    if (colorType === 6) rgba.set(scan.subarray(i * 4, i * 4 + 4), i * 4);
    else if (colorType === 2) rgba.set([scan[i * 3], scan[i * 3 + 1], scan[i * 3 + 2], 255], i * 4);
    else rgba.set([palette[scan[i] * 3], palette[scan[i] * 3 + 1], palette[scan[i] * 3 + 2], transparency[scan[i]] ?? 255], i * 4);
  }
  return { width, height, rgba };
}

// ---------------------------------------------------------------------------------------------
// Acceptance criteria
// ---------------------------------------------------------------------------------------------

test('AC-1: the package contains exactly the seven runtime files, no more and no fewer', { skip: true }, () => {
  const listed = packagedFiles();
  const missing = PACKAGED_FILES.filter((file) => !listed.includes(file));
  const unexpected = listed.filter((file) => !PACKAGED_FILES.includes(file));
  assert.deepEqual({ missing, unexpected }, { missing: [], unexpected: [] });
  assert.equal(listed.length, PACKAGED_FILES.length, `a file is listed twice: ${listed.join(', ')}`);
});

test('AC-2: the manifest has the Marketplace metadata and no repository, bugs or homepage', { skip: true }, () => {
  const manifest = readManifest();
  assert.equal(manifest.version, '0.2.0');
  assert.equal(manifest.license, 'MIT');
  assert.equal(manifest.icon, 'media/icon.png');
  assert.equal(manifest.preview, true);
  assert.deepEqual(manifest.galleryBanner, { color: '#24292f', theme: 'dark' });
  assert.equal(manifest.publisher, 'dabz');
  assert.equal(manifest.private, true);
  for (const key of ['repository', 'bugs', 'homepage']) {
    assert.equal(Object.hasOwn(manifest, key), false, `package.json must not have a "${key}" field`);
  }
});

test('AC-3: LICENSE is the standard MIT text with the copyright line for DABz', { skip: true }, () => {
  const license = readShipped('LICENSE');
  assert.equal(license.split(/\r?\n/)[0], 'MIT License');
  assert.ok(license.includes('Copyright (c) 2026 DABz'), 'missing "Copyright (c) 2026 DABz"');
  // Two sentences that are in the standard MIT text and nowhere else.
  assert.ok(license.includes('Permission is hereby granted, free of charge, to any person obtaining a copy'));
  assert.ok(license.includes('THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND'));
});

test('AC-4: media/icon.png is a 256x256 PNG', { skip: true }, () => {
  const png = readFileSync(join(ROOT, 'media/icon.png'));
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'not a PNG (bad signature)');
  assert.equal(png.toString('ascii', 12, 16), 'IHDR', 'first PNG chunk is not IHDR');
  assert.equal(png.readUInt32BE(16), 256, 'icon width');
  assert.equal(png.readUInt32BE(20), 256, 'icon height');
});

test('AC-4: the icon is white strokes on a #24292f rounded square, with no other hue', { skip: true }, () => {
  const { width, height, rgba } = decodePng(readFileSync(join(ROOT, 'media/icon.png')));
  const at = (x: number, y: number) => rgba.subarray((y * width + x) * 4, (y * width + x) * 4 + 4);

  const colorCounts = new Map<number, number>();
  let whitePixels = 0;
  let widestSpread = 0;
  for (let i = 0; i < width * height; i++) {
    const [r, g, b, a] = rgba.subarray(i * 4, i * 4 + 4);
    if (a !== 255) continue;
    const key = (r << 16) | (g << 8) | b;
    colorCounts.set(key, (colorCounts.get(key) ?? 0) + 1);
    if (r >= 0xf0 && g >= 0xf0 && b >= 0xf0) whitePixels++;
    widestSpread = Math.max(widestSpread, Math.max(r, g, b) - Math.min(r, g, b));
  }
  const [dominant] = [...colorCounts.entries()].sort((a, b) => b[1] - a[1])[0];
  assert.equal(dominant.toString(16).padStart(6, '0'), '24292f', 'the most common opaque colour must be the #24292f background');
  assert.ok(whitePixels >= 200, `expected white strokes, found only ${whitePixels} white pixels`);
  // #24292f has a channel spread of 11 and white has 0, and so does every blend of the two.
  // An orange (GitLab) or any other hue pushes the spread well past 16.
  assert.ok(widestSpread <= 16, `found a coloured pixel (channel spread ${widestSpread}); only white and #24292f are allowed`);
  // "Rounded square": the four corner pixels are cut away.
  for (const [x, y] of [[0, 0], [width - 1, 0], [0, height - 1], [width - 1, height - 1]]) {
    assert.ok(at(x, y)[3] < 255, `corner pixel (${x}, ${y}) is opaque, so the square is not rounded`);
  }
});

test('AC-5: marketplace:publish runs pnpm run package, then vsce publish on the current version\'s .vsix', { skip: true }, () => {
  const publish = script(PUBLISH_SCRIPT);
  assert.match(publish, /pnpm run package\s*&&\s*vsce publish\b/, 'the build must run first, and a failed build must stop the publish');
  const { version } = readManifest();
  assert.equal(publishPackagePath(), `gitlab-pipelines-multi-${version}.vsix`);
});

test('AC-5: the publish script carries no token and no --pat or -p flag', { skip: true }, () => {
  const publish = script(PUBLISH_SCRIPT);
  assert.doesNotMatch(publish, /--pat\b/, 'a token must come from VSCE_PAT, never from --pat');
  assert.doesNotMatch(publish, /(^|\s)-p(\s|=|$)/, 'a token must come from VSCE_PAT, never from -p');
  assert.doesNotMatch(publish, /VSCE_PAT\s*=/, 'no inline VSCE_PAT assignment');
  assert.doesNotMatch(publish, /glpat-|\b[a-z2-7]{52}\b/i, 'the script text looks like it holds a token');
});

test('AC-5: the package script builds for production and no longer skips the license check', { skip: true }, () => {
  const pack = script('package');
  assert.doesNotMatch(pack, /--skip-license/);
  assert.match(pack, /vsce package\b/);
  assert.match(pack, /--no-dependencies/);
  assert.match(pack, /--allow-missing-repository/, 'without a repository field vsce would otherwise prompt');
  assert.doesNotMatch(script(PUBLISH_SCRIPT), /--skip-license/);
});

test('AC-6: no packaged file contains "example-corp" in any case', { skip: true }, () => {
  const offenders = packagedFiles().filter((file) => /example-corp/i.test(readFileSync(join(ROOT, file)).toString('latin1')));
  assert.deepEqual(offenders, []);
});

test('AC-6: the excludeProjects setting description uses the acme example', { skip: true }, () => {
  const description = readManifest().contributes?.configuration?.properties?.['gitlabPipelines.excludeProjects']?.markdownDescription;
  assert.equal(description, EXCLUDE_PROJECTS_DESCRIPTION);
});

test('AC-6: the isExcluded test data in test/logFormat.test.ts uses acme and not example-corp', { skip: true }, () => {
  const source = readShipped('test/logFormat.test.ts');
  assert.doesNotMatch(source, /example-corp/i);
  assert.ok(source.includes("isExcluded('acme/billing', ['acme/billing'])"), 'isExcluded test data should use acme/...');
});

test('AC-7: the README shows the affiliation notice before its first ## heading', { skip: true }, () => {
  const readme = `\n${readShipped('README.md')}`;
  const firstSection = readme.indexOf('\n## ');
  assert.notEqual(firstSection, -1, 'README has no ## heading');
  assert.ok(readme.slice(0, firstSection).includes(AFFILIATION_NOTICE), `the notice "${AFFILIATION_NOTICE}" must appear above the first ## heading`);
});

test('AC-7: the Install section gives the Marketplace install first, then keeps the .vsix route', { skip: true }, () => {
  const install = markdownSection(readShipped('README.md'), /^##\s+Install\b/, 2);
  const marketplace = install.indexOf('code --install-extension dabz.gitlab-pipelines-multi');
  const vsix = install.indexOf('.vsix');
  assert.notEqual(marketplace, -1, 'Install lacks `code --install-extension dabz.gitlab-pipelines-multi`');
  assert.notEqual(vsix, -1, 'Install no longer mentions the .vsix route');
  assert.ok(marketplace < vsix, 'the Marketplace install must come before the .vsix route');
});

test('AC-7: the Development section has a Publishing subsection with the one-time setup and the release steps', { skip: true }, () => {
  const development = markdownSection(readShipped('README.md'), /^##\s+Development\b/, 2);
  const publishing = markdownSection(development, /^###\s+Publishing\b/, 3);
  assert.ok(publishing.includes('dabz'), 'one-time setup: create publisher dabz');
  assert.ok(publishing.includes('Azure DevOps'), 'one-time setup: Azure DevOps PAT');
  assert.match(publishing, /Marketplace\s*(›|>|->)\s*Manage/, 'one-time setup: the Marketplace › Manage scope');
  assert.ok(publishing.includes('CHANGELOG'), 'each release: CHANGELOG entry');
  assert.match(publishing, /\bversion\b/i, 'each release: version bump');
  assert.ok(publishing.includes('VSCE_PAT=… pnpm run marketplace:publish'), 'each release: `VSCE_PAT=… pnpm run marketplace:publish`');
});

test('AC-7: the README shows the token only as the VSCE_PAT=… placeholder', { skip: true }, () => {
  const readme = readShipped('README.md');
  const assignments = [...readme.matchAll(/VSCE_PAT=(.?)/g)].map((m) => m[1]);
  assert.ok(assignments.length > 0, 'README should show `VSCE_PAT=…` in the release steps');
  assert.deepEqual(assignments.filter((next) => next !== '…'), [], 'VSCE_PAT= must be followed by the placeholder …, never a value');
});

test('AC-7: the README has no relative markdown links or images', { skip: true }, () => {
  assert.deepEqual(relativeTargets(readShipped('README.md')), []);
});

test('AC-8: the CHANGELOG starts with "# Changelog" and every release heading reads "## <semver> - <YYYY-MM-DD>"', { skip: true }, () => {
  const changelog = readShipped('CHANGELOG.md');
  assert.equal(changelog.split(/\r?\n/)[0], '# Changelog');
  const headings = changelogHeadings(changelog);
  assert.ok(headings.length > 0, 'CHANGELOG has no release entries');
  assert.deepEqual(headings.filter((heading) => !CHANGELOG_HEADING.test(heading)), [], 'headings that do not match "## <semver> - <YYYY-MM-DD>"');
  for (const { heading, date } of changelogEntries(changelog)) {
    assert.equal(new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10), date, `${heading}: not a real calendar date`);
  }
});

test('AC-8: the CHANGELOG has the 0.2.0 and 0.1.1 entries, newest first', { skip: true }, () => {
  const entries = changelogEntries(readShipped('CHANGELOG.md'));
  const v020 = entries.find((entry) => entry.heading === '## 0.2.0 - 2026-11-23');
  const v011 = entries.find((entry) => entry.heading === '## 0.1.1 - 2026-11-23');
  assert.ok(v020, 'missing "## 0.2.0 - 2026-11-23"');
  assert.ok(v011, 'missing "## 0.1.1 - 2026-11-23"');
  assert.match(v020.body, /marketplace/i, '0.2.0 is the Marketplace readiness entry');
  assert.ok(v011.body.length >= 20, '0.1.1 needs a short summary of the initial release');
  const versions = entries.map((entry) => entry.version);
  const newestFirst = [...versions].sort((a, b) => compareSemver(b, a));
  assert.deepEqual(versions, newestFirst, 'entries must be ordered newest first');
});

test('AC-8: the first CHANGELOG entry is the version in package.json', { skip: true }, () => {
  const [first] = changelogEntries(readShipped('CHANGELOG.md'));
  assert.ok(first, 'CHANGELOG has no release entries');
  assert.equal(first.version, readManifest().version);
});

// ---------------------------------------------------------------------------------------------
// Review focus (spec "Review focus" 1-5)
// ---------------------------------------------------------------------------------------------

test('RF-1: nothing private ships: no src, tests, docs, .team, CLAUDE.md, DESIGN.md, source map, .env or .vsix', { skip: true }, () => {
  const offenders = packagedFiles().filter((file) => {
    const name = basename(file);
    return (
      /^(src|test|docs|\.team)\//.test(file) ||
      ['CLAUDE.md', 'DESIGN.md', 'GLOSSARY.md'].includes(name) ||
      name.endsWith('.map') ||
      name.startsWith('.env') ||
      name.endsWith('.vsix')
    );
  });
  assert.deepEqual(offenders, []);
});

test('RF-2: publishing always rebuilds for production first', { skip: true }, () => {
  const publish = script(PUBLISH_SCRIPT);
  const pack = script('package');
  assert.ok(publish.includes('pnpm run package'), 'the publish script must run `pnpm run package`');
  assert.ok(publish.indexOf('pnpm run package') < publish.indexOf('vsce publish'), '`pnpm run package` must come before `vsce publish`');
  assert.match(pack, /node esbuild\.mjs\s+--production\b/, 'the package script must pass --production to esbuild');
  assert.ok(pack.indexOf('--production') < pack.indexOf('vsce package'), 'the production build must run before `vsce package`');
  assert.doesNotMatch(pack, /--watch/);
});

test('RF-3: the publish script names the .vsix of the current version, not a glob', { skip: true }, () => {
  const packagePath = publishPackagePath();
  assert.doesNotMatch(packagePath, /[*?[\]{}]/, `--packagePath must not be a glob: ${packagePath}`);
  assert.match(packagePath, /^gitlab-pipelines-multi-\d+\.\d+\.\d+\.vsix$/);
  assert.equal(packagePath, `gitlab-pipelines-multi-${readManifest().version}.vsix`);
});

test('RF-4: a version bump comes with a CHANGELOG entry for that version', { skip: true }, () => {
  const [first] = changelogEntries(readShipped('CHANGELOG.md'));
  assert.ok(first, 'CHANGELOG has no release entries');
  assert.equal(first.version, readManifest().version, 'package.json version has no matching first CHANGELOG entry');
});

test('RF-5: no relative README link or image that would make vsce package fail', { skip: true }, () => {
  assert.deepEqual(relativeTargets(readShipped('README.md')), []);
});

// ---------------------------------------------------------------------------------------------
// Global constraint: "Shipped text is in English"
// ---------------------------------------------------------------------------------------------

test('GC-English: shipped text files contain no Thai script', { skip: true }, () => {
  const textFiles = packagedFiles().filter((file) => !file.endsWith('.png'));
  const offenders = textFiles.filter((file) => /[฀-๿]/.test(readFileSync(join(ROOT, file), 'utf8')));
  assert.deepEqual(offenders, []);
});
