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
// All I/O happens inside the test bodies; the S2 package list is computed once and shared.
//
// CI runs `pnpm test` in a herokuish `/app` copy of the repo with Node 26, where `.git` may be missing.
// So no test here may depend on git, except the one AC-6 check on the host of the `origin` remote,
// which skips itself (with a reason) when there is no repository or no remote.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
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

/** AC-7: the README line that tells readers where to ask questions. */
const FEEDBACK_LINE = 'Questions and feedback: use the Q & A tab on this Marketplace page.';

/**
 * AC-7: the release command. It runs in a subshell, so the token is dropped however the command ends (Ctrl-C included).
 * The token is read without echo, so it never lands in shell history. An empty input stops before vsce can prompt for and store a PAT.
 */
const RELEASE_COMMAND = '(read -rs VSCE_PAT && [ -n "$VSCE_PAT" ] && export VSCE_PAT && pnpm run marketplace:publish)';

/** AC-7: the Microsoft Entra ID route, for when the PAT route has stopped working. */
const ENTRA_COMMAND = `pnpm run package && env -u VSCE_PAT pnpm exec vsce publish --azure-credential --packagePath "gitlab-pipelines-multi-$(node -p 'require("./package.json").version').vsix"`;

/** AC-7: the sentence that introduces the Entra route. */
const PAT_FALLBACK_INTRO = 'If the PAT route has stopped working:';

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

interface HeadingLine {
  index: number;
  level: number;
  text: string;
}

/** Every Markdown heading, with its line index. Lines inside fenced code (for example `# comments`) are not headings. */
function headingLines(lines: string[]): HeadingLine[] {
  const headings: HeadingLine[] = [];
  let fence = false;
  lines.forEach((line, index) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const m = fence ? null : /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (m) headings.push({ index, level: m[1].length, text: m[2] });
  });
  return headings;
}

/** The text of a Markdown section: from its heading line up to the next heading of the same or a higher level. `headingPattern` is matched against the heading text, without the `#` marks. */
function markdownSection(markdown: string, headingPattern: RegExp, level: number): string {
  const lines = markdown.split(/\r?\n/);
  const headings = headingLines(lines);
  const start = headings.find((h) => h.level === level && headingPattern.test(h.text));
  assert.ok(start, `no level-${level} heading matching ${headingPattern}`);
  const end = headings.find((h) => h.index > start.index && h.level <= level)?.index ?? lines.length;
  return lines.slice(start.index, end).join('\n');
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
// The host of the git origin remote (AC-6, review finding F23)
// ---------------------------------------------------------------------------------------------

/**
 * The hostname in a git remote URL, lower-case: no scheme, no `user:token@`, no port, no path.
 * Undefined when the remote has no dotted hostname (a local path, `file://`, a one-word host such as
 * `localhost`), because a one-word host would match ordinary text.
 */
function hostOfRemote(remote: string): string | undefined {
  const withoutScheme = remote.trim().replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//, '');
  const authority = withoutScheme.split('/')[0]; // for `git@host:group/repo.git` this is `git@host:group`
  const host = authority.slice(authority.lastIndexOf('@') + 1).split(':')[0].toLowerCase();
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : undefined;
}

/**
 * The host of `git remote get-url origin`, or undefined when there is no git repository, no `origin` remote or no git.
 * Only the host leaves this function: CI remotes carry a job token, so the URL and git's error text are never returned or printed.
 */
function originHost(): string | undefined {
  const result = spawnSync('git', ['remote', 'get-url', 'origin'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 10_000,
    // Never find a repository above ROOT: a copy of the sources must not borrow the remote of whatever directory holds it.
    env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(ROOT) },
  });
  if (result.error || result.status !== 0) return undefined;
  return hostOfRemote(result.stdout);
}

// ---------------------------------------------------------------------------------------------
// Acceptance criteria
// ---------------------------------------------------------------------------------------------

test('AC-1: the package contains exactly the seven runtime files, no more and no fewer', () => {
  const listed = packagedFiles();
  const missing = PACKAGED_FILES.filter((file) => !listed.includes(file));
  const unexpected = listed.filter((file) => !PACKAGED_FILES.includes(file));
  assert.deepEqual({ missing, unexpected }, { missing: [], unexpected: [] });
  assert.equal(listed.length, PACKAGED_FILES.length, `a file is listed twice: ${listed.join(', ')}`);
});

test('AC-2: the manifest has the Marketplace metadata and no repository, bugs or homepage', () => {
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

test('AC-3: LICENSE is the standard MIT text with the copyright line for DABz', () => {
  const license = readShipped('LICENSE');
  assert.equal(license.split(/\r?\n/)[0], 'MIT License');
  assert.ok(license.includes('Copyright (c) 2026 DABz'), 'missing "Copyright (c) 2026 DABz"');
  // Two sentences that are in the standard MIT text and nowhere else.
  assert.ok(license.includes('Permission is hereby granted, free of charge, to any person obtaining a copy'));
  assert.ok(license.includes('THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND'));
});

test('AC-4: media/icon.png is a 256x256 PNG', () => {
  const png = readFileSync(join(ROOT, 'media/icon.png'));
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'not a PNG (bad signature)');
  assert.equal(png.toString('ascii', 12, 16), 'IHDR', 'first PNG chunk is not IHDR');
  assert.equal(png.readUInt32BE(16), 256, 'icon width');
  assert.equal(png.readUInt32BE(20), 256, 'icon height');
});

test('AC-4: the icon is white strokes on a #24292f rounded square, with no other hue', () => {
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

test('AC-5: marketplace:publish runs pnpm run package, then vsce publish on the current version\'s .vsix', () => {
  const publish = script(PUBLISH_SCRIPT);
  assert.match(publish, /pnpm run package\s*&&\s*vsce publish\b/, 'the build must run first, and a failed build must stop the publish');
  const { version } = readManifest();
  assert.equal(publishPackagePath(), `gitlab-pipelines-multi-${version}.vsix`);
});

test('AC-5: the publish script carries no token and no --pat or -p flag', () => {
  const publish = script(PUBLISH_SCRIPT);
  assert.doesNotMatch(publish, /--pat\b/, 'a token must come from VSCE_PAT, never from --pat');
  assert.doesNotMatch(publish, /(^|\s)-p(\s|=|$)/, 'a token must come from VSCE_PAT, never from -p');
  assert.doesNotMatch(publish, /VSCE_PAT\s*=/, 'no inline VSCE_PAT assignment');
  assert.doesNotMatch(publish, /glpat-|\b[a-z2-7]{52}\b/i, 'the script text looks like it holds a token');
});

test('AC-5: the package script builds for production and no longer skips the license check', () => {
  const pack = script('package');
  assert.doesNotMatch(pack, /--skip-license/);
  assert.match(pack, /vsce package\b/);
  assert.match(pack, /--no-dependencies/);
  assert.match(pack, /--allow-missing-repository/, 'without a repository field vsce would otherwise prompt');
  assert.doesNotMatch(script(PUBLISH_SCRIPT), /--skip-license/);
});

test('AC-6: no packaged file contains "example-corp" in any case', () => {
  const offenders = packagedFiles().filter((file) => /example-corp/i.test(readFileSync(join(ROOT, file)).toString('latin1')));
  assert.deepEqual(offenders, []);
});

test('AC-6: no packaged file contains a local home path (/Users/)', () => {
  const offenders = packagedFiles().filter((file) => readFileSync(join(ROOT, file)).toString('latin1').includes('/Users/'));
  assert.deepEqual(offenders, []);
});

test('AC-6: the git remote host is read without user, token, port or path', () => {
  const expected = 'gitlab.example.com';
  assert.equal(hostOfRemote('https://gitlab-ci-token:s3cr3t@GitLab.Example.com/group/repo.git'), expected);
  assert.equal(hostOfRemote('https://user@gitlab.example.com:8443/group/repo.git'), expected);
  assert.equal(hostOfRemote('ssh://git@gitlab.example.com:2222/group/repo.git'), expected);
  assert.equal(hostOfRemote('git@gitlab.example.com:group/repo.git'), expected);
  assert.equal(hostOfRemote('gitlab.example.com:group/repo.git'), expected);
  for (const remote of ['/srv/git/repo.git', '../repo.git', 'file:///srv/git/repo.git', 'git@localhost:repo.git', '']) {
    assert.equal(hostOfRemote(remote), undefined, 'a remote without a dotted hostname has no host to look for');
  }
});

test('AC-6: no packaged file contains the host of the git origin remote', (t) => {
  const host = originHost();
  if (host === undefined) {
    t.skip('there is no git repository, no origin remote or no dotted remote host here (for example the CI /app copy), so there is no host to look for');
    return;
  }
  // The host is not printed: the failure message lists file names only.
  const offenders = packagedFiles().filter((file) => readFileSync(join(ROOT, file)).toString('latin1').toLowerCase().includes(host));
  assert.deepEqual(offenders, [], 'these packaged files contain the host of the origin remote');
});

test('AC-6: the excludeProjects setting description uses the acme example', () => {
  const description = readManifest().contributes?.configuration?.properties?.['gitlabPipelines.excludeProjects']?.markdownDescription;
  assert.equal(description, EXCLUDE_PROJECTS_DESCRIPTION);
});

test('AC-6: the isExcluded test data in test/logFormat.test.ts uses acme and not example-corp', () => {
  const source = readShipped('test/logFormat.test.ts');
  assert.doesNotMatch(source, /example-corp/i);
  assert.ok(source.includes("isExcluded('acme/billing', ['acme/billing'])"), 'isExcluded test data should use acme/...');
});

test('AC-7: the README shows the affiliation notice before its first ## heading', () => {
  const readme = `\n${readShipped('README.md')}`;
  const firstSection = readme.indexOf('\n## ');
  assert.notEqual(firstSection, -1, 'README has no ## heading');
  assert.ok(readme.slice(0, firstSection).includes(AFFILIATION_NOTICE), `the notice "${AFFILIATION_NOTICE}" must appear above the first ## heading`);
});

test('AC-7: the README has the exact Questions and feedback line before ## Features', () => {
  const lines = readShipped('README.md').split(/\r?\n/);
  const feedback = lines.findIndex((line) => line.trim() === FEEDBACK_LINE);
  const features = headingLines(lines).find((h) => h.level === 2 && h.text === 'Features');
  assert.notEqual(feedback, -1, `no line reads exactly "${FEEDBACK_LINE}"`);
  assert.ok(features, 'README has no "## Features" heading');
  assert.ok(feedback < features.index, `the line "${FEEDBACK_LINE}" must come before "## Features"`);
});

test('AC-7: Install gives "### From the Marketplace" first, then "### From a local build (.vsix)"', () => {
  const install = markdownSection(readShipped('README.md'), /^Install$/, 2);
  const headings = headingLines(install.split('\n')).filter((h) => h.level === 3).map((h) => h.text);
  const marketplace = headings.indexOf('From the Marketplace');
  const local = headings.indexOf('From a local build (.vsix)');
  assert.notEqual(marketplace, -1, 'Install lacks "### From the Marketplace"');
  assert.notEqual(local, -1, 'Install lacks "### From a local build (.vsix)"');
  assert.ok(marketplace < local, 'the Marketplace install must come before the local .vsix route');

  assert.ok(
    markdownSection(install, /^From the Marketplace$/, 3).includes('code --install-extension dabz.gitlab-pipelines-multi'),
    'the Marketplace install lacks `code --install-extension dabz.gitlab-pipelines-multi`',
  );
  assert.ok(markdownSection(install, /^From a local build \(\.vsix\)$/, 3).includes('.vsix'), 'the local build route no longer mentions the .vsix');
});

test('AC-7: the maintainer section is "## Development (maintainers)" and has a "### Publishing" subsection', () => {
  const readme = readShipped('README.md');
  const developmentHeadings = headingLines(readme.split(/\r?\n/))
    .filter((h) => h.level === 2 && h.text.startsWith('Development'))
    .map((h) => h.text);
  assert.deepEqual(developmentHeadings, ['Development (maintainers)']);
  const development = markdownSection(readme, /^Development \(maintainers\)$/, 2);
  assert.ok(markdownSection(development, /^Publishing$/, 3).length > 0, '"### Publishing" is empty');
});

test('AC-7: Publishing has the one-time setup and the release steps', () => {
  const development = markdownSection(readShipped('README.md'), /^Development \(maintainers\)$/, 2);
  const publishing = markdownSection(development, /^Publishing$/, 3);
  assert.ok(publishing.includes('dabz'), 'one-time setup: create publisher dabz');
  assert.ok(publishing.includes('Azure DevOps'), 'one-time setup: Azure DevOps PAT');
  assert.match(publishing, /Marketplace\s*(›|>|->)\s*Manage/, 'one-time setup: the Marketplace › Manage scope');
  assert.match(publishing, /\bexpir/i, 'one-time setup: the shortest expiry');
  assert.ok(publishing.includes('CHANGELOG'), 'each release: CHANGELOG entry');
  assert.match(publishing, /\bversion\b/i, 'each release: version bump');
  assert.match(publishing, /\brevoke\b/i, 'each release: revoke the PAT after publishing');
});

test('AC-7: the release command is a subshell that reads the token with read -rs and refuses an empty one', () => {
  const development = markdownSection(readShipped('README.md'), /^Development \(maintainers\)$/, 2);
  const publishing = markdownSection(development, /^Publishing$/, 3);
  assert.ok(publishing.includes(RELEASE_COMMAND), `Publishing lacks the release command: ${RELEASE_COMMAND}`);
});

test('AC-7: the README never says unset VSCE_PAT, because the subshell drops the token however the command ends', () => {
  assert.doesNotMatch(readShipped('README.md'), /unset\s+VSCE_PAT/);
});

test('AC-7: the README has no VSCE_PAT= assignment anywhere, so no token can sit on a command line', () => {
  assert.doesNotMatch(readShipped('README.md'), /VSCE_PAT\s*=/);
});

test('AC-7: under "If the PAT route has stopped working:" a dated note and the Entra ID command come after the release command', () => {
  const development = markdownSection(readShipped('README.md'), /^Development \(maintainers\)$/, 2);
  const publishing = markdownSection(development, /^Publishing$/, 3);
  const release = publishing.indexOf(RELEASE_COMMAND);
  const intro = publishing.indexOf(PAT_FALLBACK_INTRO);
  const entra = publishing.indexOf(ENTRA_COMMAND);
  assert.notEqual(release, -1, 'Publishing lacks the release command');
  assert.notEqual(intro, -1, `Publishing lacks the sentence "${PAT_FALLBACK_INTRO}"`);
  assert.notEqual(entra, -1, `Publishing lacks the Entra ID command: ${ENTRA_COMMAND}`);
  assert.ok(release < intro, 'the PAT fallback must come after the release command');
  assert.ok(intro < entra, 'the Entra ID command must come under the PAT fallback sentence');
  assert.ok(release < entra, 'the Entra ID command must come after the release command');
  const fallback = publishing.slice(intro);
  assert.match(fallback, /\b20\d{2}\b/, 'the note on the global-PAT retirement must be dated');
  assert.ok(fallback.includes('AZURE_'), 'remind the reader to unset the AZURE_* variables');
});

test('AC-7: the README has no relative markdown links or images', () => {
  assert.deepEqual(relativeTargets(readShipped('README.md')), []);
});

test('AC-8: the CHANGELOG starts with "# Changelog" and every release heading reads "## <semver> - <YYYY-MM-DD>"', () => {
  const changelog = readShipped('CHANGELOG.md');
  assert.equal(changelog.split(/\r?\n/)[0], '# Changelog');
  const headings = changelogHeadings(changelog);
  assert.ok(headings.length > 0, 'CHANGELOG has no release entries');
  assert.deepEqual(headings.filter((heading) => !CHANGELOG_HEADING.test(heading)), [], 'headings that do not match "## <semver> - <YYYY-MM-DD>"');
  for (const { heading, date } of changelogEntries(changelog)) {
    assert.equal(new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10), date, `${heading}: not a real calendar date`);
  }
});

test('AC-8: the CHANGELOG has the 0.2.0, 0.1.2 and 0.1.1 entries, newest first', () => {
  const entries = changelogEntries(readShipped('CHANGELOG.md'));
  const headings = entries.map((entry) => entry.heading);
  const wanted = ['## 0.2.0 - 2026-11-23', '## 0.1.2 - 2026-11-23', '## 0.1.1 - 2026-11-23'];
  for (const heading of wanted) assert.ok(headings.includes(heading), `missing "${heading}"`);
  const positions = wanted.map((heading) => headings.indexOf(heading));
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b), 'entries 0.2.0, 0.1.2 and 0.1.1 must appear in that order');

  const body = (heading: string) => entries.find((entry) => entry.heading === heading)?.body ?? '';
  assert.match(body(wanted[0]), /marketplace/i, '0.2.0 is the first release on the VS Code Marketplace');
  assert.match(body(wanted[1]), /maintenance|no change|unchanged|not change/i, '0.1.2 is a maintenance release with no change to the extension');
  assert.ok(body(wanted[2]).length >= 20, '0.1.1 needs a short summary of the initial release');

  const versions = entries.map((entry) => entry.version);
  assert.deepEqual(versions, [...versions].sort((a, b) => compareSemver(b, a)), 'entries must be ordered newest first');
});

test('AC-8: the first CHANGELOG entry is the version in package.json', () => {
  const [first] = changelogEntries(readShipped('CHANGELOG.md'));
  assert.ok(first, 'CHANGELOG has no release entries');
  assert.equal(first.version, readManifest().version);
});

// ---------------------------------------------------------------------------------------------
// Review focus (spec "Review focus" 1-5)
// ---------------------------------------------------------------------------------------------

test('RF-1: nothing private ships: no src, tests, docs, .team, CLAUDE.md, DESIGN.md, source map, .env or .vsix', () => {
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

test('RF-2: publishing always rebuilds for production first', () => {
  const publish = script(PUBLISH_SCRIPT);
  const pack = script('package');
  assert.ok(publish.includes('pnpm run package'), 'the publish script must run `pnpm run package`');
  assert.ok(publish.indexOf('pnpm run package') < publish.indexOf('vsce publish'), '`pnpm run package` must come before `vsce publish`');
  assert.match(pack, /node esbuild\.mjs\s+--production\b/, 'the package script must pass --production to esbuild');
  assert.ok(pack.indexOf('--production') < pack.indexOf('vsce package'), 'the production build must run before `vsce package`');
  assert.doesNotMatch(pack, /--watch/);
});

test('RF-3: the publish script names the .vsix of the current version, not a glob', () => {
  const packagePath = publishPackagePath();
  assert.doesNotMatch(packagePath, /[*?[\]{}]/, `--packagePath must not be a glob: ${packagePath}`);
  assert.match(packagePath, /^gitlab-pipelines-multi-\d+\.\d+\.\d+\.vsix$/);
  assert.equal(packagePath, `gitlab-pipelines-multi-${readManifest().version}.vsix`);
});

test('RF-4: a version bump comes with a CHANGELOG entry for that version', () => {
  const [first] = changelogEntries(readShipped('CHANGELOG.md'));
  assert.ok(first, 'CHANGELOG has no release entries');
  assert.equal(first.version, readManifest().version, 'package.json version has no matching first CHANGELOG entry');
});

test('RF-5: no relative README link or image that would make vsce package fail', () => {
  assert.deepEqual(relativeTargets(readShipped('README.md')), []);
});

// ---------------------------------------------------------------------------------------------
// Global constraint: "Shipped text is in English"
// ---------------------------------------------------------------------------------------------

test('GC-English: shipped text files contain no Thai script', () => {
  const textFiles = packagedFiles().filter((file) => !file.endsWith('.png'));
  const offenders = textFiles.filter((file) => /[฀-๿]/.test(readFileSync(join(ROOT, file), 'utf8')));
  assert.deepEqual(offenders, []);
});
