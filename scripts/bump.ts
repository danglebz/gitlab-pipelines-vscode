// Bumps the version in package.json and adds a matching entry at the top of CHANGELOG.md.
//   node scripts/bump.ts <patch|minor|major> "<what changed>"
// Used by `make bump-patch`, `make bump-minor` and `make bump-major`.
import { readFileSync, writeFileSync } from 'node:fs';

const [level, message] = process.argv.slice(2);
if (!['patch', 'minor', 'major'].includes(level ?? '') || !message?.trim()) {
  console.error('usage: node scripts/bump.ts <patch|minor|major> "<what changed>"');
  process.exit(2);
}

const pkgText = readFileSync('package.json', 'utf8');
const current = (JSON.parse(pkgText) as { version: string }).version;
const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
if (!parts) {
  console.error(`package.json version "${current}" is not plain semver (X.Y.Z)`);
  process.exit(1);
}
let [major, minor, patch] = parts.slice(1).map(Number);
if (level === 'major') [major, minor, patch] = [major + 1, 0, 0];
else if (level === 'minor') [minor, patch] = [minor + 1, 0];
else patch += 1;
const next = `${major}.${minor}.${patch}`;

const versionLine = /^(\s*"version":\s*")[^"]+(")/m;
writeFileSync('package.json', pkgText.replace(versionLine, `$1${next}$2`));

// YYYY-MM-DD in local time, the format CHANGELOG.md headings use.
const today = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const log = readFileSync('CHANGELOG.md', 'utf8');
const firstEntry = log.indexOf('\n## ');
const entry = `\n## ${next} - ${today}\n\n- ${message.trim()}\n`;
writeFileSync(
  'CHANGELOG.md',
  firstEntry === -1 ? `${log.trimEnd()}\n${entry}` : `${log.slice(0, firstEntry)}${entry}${log.slice(firstEntry)}`,
);

console.log(`${current} -> ${next}`);
console.log(`Added "## ${next} - ${today}" to CHANGELOG.md. Commit with a subject starting "v${next}: ".`);
