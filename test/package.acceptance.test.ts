// Acceptance tests for the private .vsix package: what `vsce` puts in it, what the manifest says,
// and what the README and CHANGELOG say (AC-1, AC-2, AC-4, AC-6..AC-8, review focus RF-1, RF-2, RF-4, RF-5).
// The extension ships as a `.vsix` built with `pnpm package`. Since ADR 0013 the CI `publish` job also sends that `.vsix` to the
// VS Code Marketplace, so the manifest carries the listing fields and the README leads its install steps with the Marketplace.
// Since 2026-12-02 (ADR 0008, which supersedes ADR 0001) the public GitHub copy is the extension's home: the manifest has
// `repository`, `bugs` and `homepage` on github.com, `LICENSE.md` ships, and the package script no longer skips vsce's checks.
// A packaging run (`pnpm package`) is checked by hand and is not part of `pnpm test`.
//
// Seams:
//   S1 manifest      package.json, read with JSON.parse
//   S2 package list  `vsce ls --no-dependencies`, spawned from the test
//   S3 shipped files the listed files, read from disk
//
// Every expected value below comes from the spec or the PNG format, never from the code under test.
// Nothing is mocked: the real vsce and the real files are used.
// All I/O happens inside the test bodies; the S2 package list is computed once and shared.
//
// CI (GitHub Actions, ADR 0009) checks the repository out with its `.git`, but a copy of the sources (an exported archive, a
// copy in a container) may have none. So no test here may depend on git, except the one AC-6 check on the hosts of the
// repository's remotes, which skips itself (with a reason) when there is no repository or no remote besides the public one.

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

/** AC-1: the exact set of files that ship: the original six plus LICENSE.md (ADR 0008, "the package now has seven files"). */
const PACKAGED_FILES = [
  'package.json',
  'README.md',
  'CHANGELOG.md',
  'LICENSE.md',
  'dist/extension.js',
  'media/pipeline.svg',
  'media/icon.png',
];

/** Global constraint: the affiliation notice, exact text. */
const AFFILIATION_NOTICE = 'Not affiliated with or endorsed by GitLab Inc.';

/** AC-6: the `gitlabPipelines.excludeProjects` markdownDescription after the rename (plan sre-4 pins the full string). */
const EXCLUDE_PROJECTS_DESCRIPTION =
  'Project or namespace paths to hide, e.g. `acme/sandbox` (hides the whole namespace too) or `product/*-legacy` (`*` wildcard).';

/**
 * RF-2: the package script, exact text (ADR 0008). The production build runs first. The repository and licence checks are no longer
 * skipped: `repository` is set and LICENSE.md ships, so vsce has nothing to ask.
 */
const PACKAGE_SCRIPT = 'node esbuild.mjs --production && vsce package --no-dependencies';

/** AC-2: the public home, exact values (ADR 0008). The GitHub copy, never the internal GitLab host. */
const REPOSITORY = { type: 'git', url: 'https://github.com/danglebz/gitlab-pipelines-vscode.git' };
const BUGS = { url: 'https://github.com/danglebz/gitlab-pipelines-vscode/issues' };
const HOMEPAGE = 'https://github.com/danglebz/gitlab-pipelines-vscode#readme';

// ---------------------------------------------------------------------------------------------
// S1: manifest
// ---------------------------------------------------------------------------------------------

interface Manifest {
  version?: unknown;
  license?: unknown;
  icon?: unknown;
  publisher?: unknown;
  private?: unknown;
  repository?: unknown;
  bugs?: unknown;
  homepage?: unknown;
  galleryBanner?: unknown;
  pricing?: unknown;
  qna?: unknown;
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

/** Entries up to 1.0.0, written by hand and then by semantic-release: "## <semver> - <YYYY-MM-DD>". */
const CHANGELOG_HEADING_LEGACY = /^## (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?) - (\d{4}-\d{2}-\d{2})$/;

/**
 * Entries written by Release Please (ADR 0010): "## [<semver>](<compare link>) (<YYYY-MM-DD>)". The link compares the previous
 * tag with this version's tag on the public home, never another host.
 */
const CHANGELOG_HEADING_RELEASE_PLEASE =
  /^## \[(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\]\(https:\/\/github\.com\/danglebz\/gitlab-pipelines-vscode\/compare\/v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\.\.\.v\1\) \((\d{4}-\d{2}-\d{2})\)$/;

/** The version and date of a release heading in either format, or undefined when the line is not one. */
function parseChangelogHeading(line: string): { version: string; date: string } | undefined {
  const m = CHANGELOG_HEADING_RELEASE_PLEASE.exec(line) ?? CHANGELOG_HEADING_LEGACY.exec(line);
  return m ? { version: m[1], date: m[2] } : undefined;
}

function changelogHeadings(changelog: string): string[] {
  return stripCode(changelog)
    .split(/\r?\n/)
    .filter((line) => line.startsWith('## '));
}

function changelogEntries(changelog: string): ChangelogEntry[] {
  const lines = changelog.split(/\r?\n/);
  const entries: ChangelogEntry[] = [];
  lines.forEach((line, i) => {
    const parsed = parseChangelogHeading(line);
    if (!parsed) return;
    const next = lines.findIndex((l, j) => j > i && l.startsWith('## '));
    entries.push({ heading: line, ...parsed, body: lines.slice(i + 1, next === -1 ? lines.length : next).join('\n').trim() });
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
// Hosts the package may name (AC-6)
// ---------------------------------------------------------------------------------------------

/** The extension bundle, the one file that carries third-party code. */
const BUNDLE = 'dist/extension.js';

/**
 * AC-6 keeps the internal GitLab hostname out of the package. Since the move to GitHub (ADR 0008, ADR 0009) the origin remote is the
 * public github.com, which the package names on purpose, so "the host of origin" no longer tells the internal host apart. The rule is
 * an explicit allowlist instead: any host a packaged file names that is not listed here, nor reserved for examples, fails the test.
 * The allowlist is written from the ADRs and from what is known to ship, never from `git remote`. A new public host needs a line here,
 * with its reason.
 */
const ALLOWED_HOSTS: Array<{ host: string; files: 'all' | string[]; why: string }> = [
  { host: 'github.com', files: 'all', why: 'the public home: package.json repository, bugs and homepage, and the README links (ADR 0008, 0009); also a link in a bundled dependency' },
  { host: 'keepachangelog.com', files: ['CHANGELOG.md'], why: 'the changelog format the CHANGELOG says it follows' },
  { host: 'www.w3.org', files: ['media/pipeline.svg', BUNDLE], why: 'the SVG namespace declaration; a spec link in a comment of a bundled dependency (development bundle)' },
  // The bundle comes in two kinds: `pnpm build` (development, keeps the comments of bundled dependencies) and `node esbuild.mjs --production`
  // (minified, strips them). `pnpm package` builds the production one, `pnpm check` may run against either, so every host that either kind
  // contains is listed. They are the sites named by comments and warnings in sanitize-html, htmlparser2, entities and postcss.
  { host: 'developer.mozilla.org', files: [BUNDLE], why: 'a documentation link in a comment of a bundled dependency (development bundle)' },
  { host: 'dom.spec.whatwg.org', files: [BUNDLE], why: 'a spec link in comments of a bundled dependency (development bundle)' },
  { host: 'evilmartians.com', files: [BUNDLE], why: 'a link in a warning of the bundled postcss library' },
  { host: 'www.w3ctech.com', files: [BUNDLE], why: 'a link in a warning of the bundled postcss library' },
  { host: 'relative-site', files: [BUNDLE], why: "the placeholder base URL of the bundled sanitize-html library (not a real host)" },
];

/** RFC 2606 and RFC 6761 reserve these names for examples and tests: they can never be an internal host, so a document may use them freely. */
const RESERVED_EXAMPLE_DOMAINS = ['example.com', 'example.net', 'example.org'];
const RESERVED_TLDS = new Set(['example', 'invalid', 'localhost', 'test']);

function isReservedHost(host: string): boolean {
  return RESERVED_EXAMPLE_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`)) || RESERVED_TLDS.has(host.split('.').at(-1) ?? '');
}

/** Whole-host match, never a suffix or a substring: `github.com.evil.net` and `evil.github.com` are not `github.com`. */
function isAllowedHost(host: string, file: string): boolean {
  return isReservedHost(host) || ALLOWED_HOSTS.some((entry) => entry.host === host && (entry.files === 'all' || entry.files.includes(file)));
}

/** A host that is allowed in every file: the hosts a git remote may have without being a leak. */
function isPublicHost(host: string): boolean {
  return isReservedHost(host) || ALLOWED_HOSTS.some((entry) => entry.host === host && entry.files === 'all');
}

/** URI schemes whose "authority" is not a network host: for `vscode://publisher.extension/path` it is the extension ID. Only that prefix is dropped, since a link's query can hold a real URL. */
const NON_NETWORK_URI = /\b(?:vscode|vscode-insiders|file|data|command):\/\/[^\s/?#)>\]"'`\\]*/gi;

/**
 * Common top-level domains for the `@host` and bare-name scans, which would otherwise read any `word.word` in the bundle's tables or in
 * prose as a host. The RFC 2606 ones are in the list so that `gitlab.example` is read, then allowed. URLs need no list: any host is read.
 */
const KNOWN_TLDS = 'com|org|net|io|dev|app|co|cloud|ai|me|xyz|sg|th|uk|us|eu|de|jp|info|biz|tech|site|online|gov|edu|internal|local|corp|lan|intranet|home|example|invalid|localhost|test';

/**
 * Every host a text names, lower-case: in network URLs (`https://user:token@host:port/path`, also percent-encoded as in the query of a
 * link), in `user@host` and `git@host:path` forms and, with `bare`, as dotted names in prose (`see host.example.net`). The bare scan is for
 * text files: minified code is full of `a.b.c` property chains that look like hosts, so the bundle is scanned for URLs and `@host` only.
 * The `@host` and bare scans only know common top-level domains (`KNOWN_TLDS`); the URL scan reads any host. Hosts that are not valid DNS names (`${e}` in a template string) are ignored.
 */
function hostsNamedIn(raw: string, { bare }: { bare: boolean }): string[] {
  const text = raw.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
  const hosts = new Set<string>();
  const add = (candidate: string) => {
    const host = candidate.toLowerCase();
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(host)) hosts.add(host);
  };
  const withoutUrls = text.replace(NON_NETWORK_URI, ' ').replace(/\b[a-z][a-z0-9+.-]*:\/\/([^\s/?#)>\]"'`\\]*)[^\s)>\]"'`\\]*/gi, (_whole, authority: string) => {
    add(authority.slice(authority.lastIndexOf('@') + 1).split(':')[0]);
    return ' ';
  });
  for (const match of withoutUrls.matchAll(new RegExp(`[\\w.+-]+@((?:[a-z0-9-]+\\.)+(?:${KNOWN_TLDS}))(?![\\w-])`, 'gi'))) add(match[1]);
  if (bare) {
    const prose = new RegExp(`(?<![\\w.@/-])((?:[a-z0-9-]+\\.)*[a-z0-9-]{3,}\\.(?:${KNOWN_TLDS}))(?![\\w-])`, 'gi');
    for (const match of withoutUrls.matchAll(prose)) add(match[1]);
  }
  return [...hosts].sort();
}

/** Text files are scanned for bare host names too; the bundle and the PNG only for URLs and `@host`. */
function hostsInPackagedFile(file: string): string[] {
  return hostsNamedIn(readFileSync(join(ROOT, file)).toString('latin1'), { bare: /\.(md|json|svg)$/.test(file) });
}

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
 * The hosts of every remote this clone has (`remote.<name>.url` and `pushurl`), or an empty list when there is no git repository, no
 * remote or no git. Only hosts leave this function: a remote URL can carry a token, so URLs and git's error text are never returned
 * or printed.
 */
function remoteHosts(): string[] {
  const result = spawnSync('git', ['config', '--local', '--get-regexp', '^remote\\..*\\.(push)?url$'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 10_000,
    // Never find a repository above ROOT: a copy of the sources must not borrow the remotes of whatever directory holds it.
    env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(ROOT) },
  });
  if (result.error || result.status !== 0) return [];
  const hosts = result.stdout
    .split('\n')
    .map((line) => hostOfRemote(line.slice(line.indexOf(' ') + 1)))
    .filter((host): host is string => host !== undefined);
  return [...new Set(hosts)];
}

/** Files git tracks or would add (not the ignored ones: dist, node_modules, .vsix), or an empty list without a git repository. */
function repositoryFiles(): string[] {
  const result = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 10_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(ROOT) },
  });
  if (result.error || result.status !== 0) return [];
  return result.stdout.split('\0').filter((file) => file.length > 0 && existsSync(join(ROOT, file)));
}

/** Hosts of this clone's remotes that are not public (for example a retired internal GitLab remote kept as a backup). Empty in CI and in a fresh clone. */
function nonPublicRemoteHosts(): string[] {
  return remoteHosts().filter((host) => !isPublicHost(host));
}

// ---------------------------------------------------------------------------------------------
// Acceptance criteria
// ---------------------------------------------------------------------------------------------

test('AC-1: the package contains exactly the seven files (the six runtime files and LICENSE.md), no more and no fewer', () => {
  const listed = packagedFiles();
  const missing = PACKAGED_FILES.filter((file) => !listed.includes(file));
  const unexpected = listed.filter((file) => !PACKAGED_FILES.includes(file));
  assert.deepEqual({ missing, unexpected }, { missing: [], unexpected: [] });
  assert.equal(PACKAGED_FILES.length, 7, 'the expected list is the seven files of ADR 0008');
  assert.equal(listed.length, PACKAGED_FILES.length, `a file is listed twice: ${listed.join(', ')}`);
});

test('AC-2: the manifest is private to npm and MIT-licensed (ADR 0013), has the icon, points to the GitHub copy with exactly repository, bugs and homepage, and has its Marketplace listing fields', () => {
  const manifest = readManifest();
  assert.equal(manifest.license, 'MIT');
  assert.equal(manifest.icon, 'media/icon.png');
  assert.equal(manifest.publisher, 'danglebz');
  assert.equal(manifest.private, true);
  // ADR 0008: the public home is the GitHub copy. Exact values: no other host, no `directory`, no extra key.
  assert.deepEqual(manifest.repository, REPOSITORY);
  assert.deepEqual(manifest.bugs, BUGS);
  assert.equal(manifest.homepage, HOMEPAGE);
  // ADR 0013: the Marketplace listing. A stable, free extension whose questions go to the GitHub issues; no badges or sponsor link.
  assert.deepEqual(manifest.galleryBanner, { color: '#24292f', theme: 'dark' });
  assert.equal(manifest.pricing, 'Free');
  assert.equal(manifest.qna, BUGS.url);
  for (const key of ['preview', 'badges', 'sponsor']) {
    assert.equal(Object.hasOwn(manifest, key), false, `package.json must not have a "${key}" field`);
  }
  // Only the CI `publish` job publishes (ADR 0013), so no script may publish or log in by hand.
  const scripts = manifest.scripts ?? {};
  assert.equal(Object.hasOwn(scripts, 'marketplace:publish'), false, 'package.json must not have a "marketplace:publish" script');
  const publishing = Object.entries(scripts).filter(([, command]) => /\bvsce\s+(publish|login)\b/.test(command)).map(([name]) => name);
  assert.deepEqual(publishing, [], 'no script may run vsce publish or vsce login');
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
  assert.equal(hostOfRemote('https://x-access-token:s3cr3t@GitLab.Example.com/group/repo.git'), expected);
  assert.equal(hostOfRemote('https://user@gitlab.example.com:8443/group/repo.git'), expected);
  assert.equal(hostOfRemote('ssh://git@gitlab.example.com:2222/group/repo.git'), expected);
  assert.equal(hostOfRemote('git@gitlab.example.com:group/repo.git'), expected);
  assert.equal(hostOfRemote('gitlab.example.com:group/repo.git'), expected);
  for (const remote of ['/srv/git/repo.git', '../repo.git', 'file:///srv/git/repo.git', 'git@localhost:repo.git', '']) {
    assert.equal(hostOfRemote(remote), undefined, 'a remote without a dotted hostname has no host to look for');
  }
});

test('AC-6: the host scanner reads hosts from URLs, encoded links, git@ remotes and prose, and the allowlist matches whole hosts only', () => {
  // `git.acme-corp.net` stands for any host that is not on the allowlist. The real internal host is never written here.
  const stranger = 'git.acme-corp.net';
  assert.deepEqual(hostsNamedIn(`See https://GitHub.com/acme/api and http://user:tok@${stranger}:8443/x/y.git.`, { bare: false }), [stranger, 'github.com']);
  assert.deepEqual(hostsNamedIn(`vscode://pub.ext/mr?url=https%3A%2F%2F${stranger}%2Fa%2Fb`, { bare: false }), [stranger], 'the encoded link is read, and the vscode:// authority is an extension ID, not a host');
  assert.deepEqual(hostsNamedIn(`git clone git@${stranger}:group/repo.git`, { bare: false }), [stranger]);
  assert.deepEqual(hostsNamedIn(`Mirrored at ${stranger}.`, { bare: true }), [stranger], 'a host in prose is read in a text file');
  assert.deepEqual(hostsNamedIn(`Mirrored at ${stranger}.`, { bare: false }), [], 'but not in the bundle, where a.b.c property chains are everywhere');
  assert.deepEqual(hostsNamedIn('extension.js, package.json, e.test(x) and `https://${e}/x`', { bare: true }), [], 'file names, regex calls and template placeholders are not hosts');

  assert.equal(isAllowedHost('github.com', 'README.md'), true);
  assert.equal(isAllowedHost('gitlab.example.com', 'README.md'), true, 'RFC 2606 example hosts are allowed');
  assert.equal(isAllowedHost('app.example.org', 'README.md'), true);
  assert.equal(isAllowedHost('fragment.invalid', 'dist/extension.js'), true, 'RFC 6761 reserved names are allowed');
  for (const host of ['github.com.evil.net', 'evil.github.com', 'notgithub.com', 'example.com.evil.net', 'notexample.com', stranger]) {
    assert.equal(isAllowedHost(host, 'README.md'), false, `${host} must not match the allowlist`);
  }
  assert.equal(isAllowedHost('evilmartians.com', 'dist/extension.js'), true, 'a library link is allowed in the bundle');
  assert.equal(isAllowedHost('evilmartians.com', 'README.md'), false, 'and only there');
});

test('AC-6: every host a packaged file names is github.com (the project home), an RFC 2606 example host or a listed public host', () => {
  const files = packagedFiles();
  const hostsByFile = new Map(files.map((file) => [file, hostsInPackagedFile(file)]));
  // A scanner that finds nothing would pass this test for the wrong reason.
  assert.ok(hostsByFile.get('package.json')?.includes('github.com'), 'the scan found no github.com in package.json (repository, bugs, homepage): the scanner is broken');
  assert.ok(hostsByFile.get('README.md')?.includes('github.com'), 'the scan found no github.com in README.md (Repository, Issues, License links): the scanner is broken');
  const offenders = files.flatMap((file) => (hostsByFile.get(file) ?? []).filter((host) => !isAllowedHost(host, file)).map((host) => `${file}: ${host}`));
  assert.deepEqual(offenders, [], 'these hosts are not on the allowlist; if one is a new public host, add it to ALLOWED_HOSTS with its reason, otherwise remove it from the package');
});

test('AC-6: no packaged file contains the host of any non-public git remote of this clone', (t) => {
  const hosts = nonPublicRemoteHosts();
  if (hosts.length === 0) {
    t.skip('this clone has no git remote besides the public one (or no git repository at all, for example an exported copy of the sources), so there is no private host to look for');
    return;
  }
  // The hosts are not printed: the failure message lists file names only. Substring match, so a host inside minified code or a longer URL is found too.
  const offenders = packagedFiles().filter((file) => {
    const content = readFileSync(join(ROOT, file)).toString('latin1').toLowerCase();
    return hosts.some((host) => content.includes(host));
  });
  assert.deepEqual(offenders, [], 'these packaged files contain the host of a non-public git remote');
});

test('AC-6: no file in the repository contains the host of any non-public git remote of this clone', (t) => {
  const hosts = nonPublicRemoteHosts();
  const files = repositoryFiles();
  if (hosts.length === 0 || files.length === 0) {
    t.skip('this clone has no git remote besides the public one, or no git repository (for example an exported copy of the sources), so there is no private host to look for');
    return;
  }
  // ADR 0009: the whole repository is public on GitHub, not only the .vsix. The hosts are not printed: the failure message lists file names only.
  const offenders = files.filter((file) => {
    const content = readFileSync(join(ROOT, file)).toString('latin1').toLowerCase();
    return hosts.some((host) => content.includes(host));
  });
  assert.deepEqual(offenders, [], 'these files in the repository contain the host of a non-public git remote');
});

test('AC-6: the shipped LICENSE.md is in the package and names no internal hostname, home path or company', () => {
  assert.ok(packagedFiles().includes('LICENSE.md'), 'LICENSE.md must ship (ADR 0008)');
  const text = readFileSync(join(ROOT, 'LICENSE.md')).toString('latin1');
  assert.doesNotMatch(text, /example-corp/i, 'LICENSE.md names the company');
  assert.equal(text.includes('/Users/'), false, 'LICENSE.md has a local home path');
  // The licence is stricter than the rest of the package: any host it names must be the public GitHub copy.
  assert.deepEqual(hostsNamedIn(text, { bare: true }).filter((host) => host !== 'github.com'), [], 'LICENSE.md mentions a host other than github.com');
  // The hosts of this clone's non-public remotes, when it has any (not printed, so a failure names no host).
  for (const host of nonPublicRemoteHosts()) assert.equal(text.toLowerCase().includes(host), false, 'LICENSE.md contains the host of a non-public git remote');
});

test('AC-6: the three public-home fields in package.json are https URLs on github.com', () => {
  const manifest = readManifest();
  const urls = [(manifest.repository as { url?: string } | undefined)?.url, (manifest.bugs as { url?: string } | undefined)?.url, manifest.homepage];
  assert.equal(urls.length, 3);
  for (const url of urls) {
    assert.equal(typeof url, 'string');
    assert.equal(new URL(url as string).hostname, 'github.com');
    assert.equal(new URL(url as string).protocol, 'https:');
  }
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

test('AC-7: Install leads with the Marketplace ID, then gives the .vsix from a release and the pnpm package build', () => {
  const install = markdownSection(readShipped('README.md'), /^Install$/, 2);
  const marketplace = install.indexOf('code --install-extension danglebz.gitlab-pipelines-multi-instance\n');
  const release = install.indexOf('code --install-extension gitlab-pipelines-multi-instance-<version>.vsix');
  const build = install.indexOf('code --install-extension gitlab-pipelines-multi-instance-*.vsix');
  assert.notEqual(marketplace, -1, 'Install lacks `code --install-extension danglebz.gitlab-pipelines-multi-instance`');
  assert.notEqual(release, -1, 'Install lacks `code --install-extension gitlab-pipelines-multi-instance-<version>.vsix`');
  assert.notEqual(build, -1, 'Install lacks `code --install-extension gitlab-pipelines-multi-instance-*.vsix`');
  assert.ok(marketplace < release && release < build, 'Install must give the Marketplace first, then the released .vsix, then the build from source');
  assert.ok(install.includes('pnpm package'), 'Install lacks `pnpm package`');
});

test('AC-7: the README has a "## Development" section', () => {
  const headings = headingLines(readShipped('README.md').split(/\r?\n/))
    .filter((h) => h.level === 2 && h.text.startsWith('Development'))
    .map((h) => h.text);
  assert.deepEqual(headings, ['Development']);
});

test('AC-7: the README does not mention VSCE_PAT or marketplace:publish', () => {
  const readme = readShipped('README.md');
  assert.doesNotMatch(readme, /VSCE_PAT/, 'Trusted Publishing needs no publish token (ADR 0013)');
  assert.doesNotMatch(readme, /marketplace:publish/, 'there is no publish script: only the CI publish job publishes (ADR 0013)');
});

test('AC-7: the README has no relative markdown links or images', () => {
  assert.deepEqual(relativeTargets(readShipped('README.md')), []);
});

test('AC-8: the CHANGELOG starts with "# Changelog" and every release heading is "## <semver> - <YYYY-MM-DD>" or Release Please\'s "## [<semver>](<compare link>) (<YYYY-MM-DD>)"', () => {
  const changelog = readShipped('CHANGELOG.md');
  assert.equal(changelog.split(/\r?\n/)[0], '# Changelog');
  const headings = changelogHeadings(changelog);
  assert.ok(headings.length > 0, 'CHANGELOG has no release entries');
  assert.deepEqual(headings.filter((heading) => !parseChangelogHeading(heading)), [], 'headings in neither release format');
  for (const { heading, date } of changelogEntries(changelog)) {
    assert.equal(new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10), date, `${heading}: not a real calendar date`);
  }
});

test('AC-8: a Release Please heading is read only when its compare link is on the public home and ends at its own version', () => {
  const home = 'https://github.com/danglebz/gitlab-pipelines-vscode';
  assert.deepEqual(parseChangelogHeading(`## [1.1.0](${home}/compare/v1.0.0...v1.1.0) (2026-12-04)`), { version: '1.1.0', date: '2026-12-04' });
  assert.deepEqual(parseChangelogHeading('## 1.0.0 - 2026-12-03'), { version: '1.0.0', date: '2026-12-03' });
  assert.equal(parseChangelogHeading(`## [1.1.0](${home}/compare/v1.0.0...v1.2.0) (2026-12-04)`), undefined, 'the link ends at another version');
  assert.equal(parseChangelogHeading('## [1.1.0](https://gitlab.example.com/acme/x/compare/v1.0.0...v1.1.0) (2026-12-04)'), undefined, 'the link is on another host');
  assert.equal(parseChangelogHeading(`### [1.0.1](${home}/compare/v1.0.0...v1.0.1) (2026-12-04)`), undefined, 'a level-3 heading is not an entry');
});

test('AC-8: the CHANGELOG has the 0.2.0, 0.1.2 and 0.1.1 entries, newest first', () => {
  const entries = changelogEntries(readShipped('CHANGELOG.md'));
  const headings = entries.map((entry) => entry.heading);
  const wanted = ['## 0.2.0 - 2026-11-23', '## 0.1.2 - 2026-11-23', '## 0.1.1 - 2026-11-23'];
  for (const heading of wanted) assert.ok(headings.includes(heading), `missing "${heading}"`);
  const positions = wanted.map((heading) => headings.indexOf(heading));
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b), 'entries 0.2.0, 0.1.2 and 0.1.1 must appear in that order');

  const body = (heading: string) => entries.find((entry) => entry.heading === heading)?.body ?? '';
  assert.ok(body(wanted[0]).length > 0, '0.2.0 needs a summary');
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
// Review focus (RF-1, RF-2, RF-4, RF-5)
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

test('RF-2: the package script always rebuilds for production first, so a dev bundle from pnpm watch never ships', () => {
  assert.equal(script('package'), PACKAGE_SCRIPT);
});

test('RF-2: vsce package has nothing to ask: the script skips no check, the manifest has a repository and LICENSE.md ships (ADR 0008)', () => {
  const command = script('package');
  assert.doesNotMatch(command, /--allow-missing-repository|--skip-license|--allow-star-activation|--allow-unused-files-pattern|(^|\s)(-y|--yes)(\s|$)/);
  assert.equal(typeof (readManifest().repository as { url?: unknown } | undefined)?.url, 'string', 'no repository: vsce warns, and asks "Do you want to continue? [y/N]" in a terminal');
  assert.ok(existsSync(join(ROOT, 'LICENSE.md')), 'no LICENSE.md next to package.json: vsce warns, and asks "Do you want to continue? [y/N]" in a terminal');
  assert.ok(packagedFiles().includes('LICENSE.md'), 'LICENSE.md is not in the package list: vsce warns, and asks "Do you want to continue? [y/N]" in a terminal');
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
