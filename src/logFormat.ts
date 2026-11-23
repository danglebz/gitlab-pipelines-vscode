// Turns a raw GitLab job trace into plain text lines plus collapsible-section metadata.
// Handles both runner formats:
//   legacy:      "section_start:1700000000:build\r\x1b[0KHeader text"
//   timestamped: "2026-11-23T06:25:33.441937Z 00O section_start:...\r\x1b[0K"
//                "2026-11-23T06:25:33.441945Z 00O+\x1b[0KHeader text"   ("+" = continues previous line)

export interface LogSection {
  name: string;
  title: string;
  startLine: number;
  endLine: number;
  durationSec?: number;
  collapsed: boolean;
  depth: number;
}

export interface FormattedLog {
  lines: string[];
  sections: LogSection[];
}

const TS_PREFIX = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) [0-9a-f]{2}[OE]([ +])/;
const SECTION = /section_(start|end):(\d+):([A-Za-z0-9_.-]+)(?:\[([^\]]*)\])?\r?(?:\x1b\[0K)?/g;
const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;

function clockTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('en-GB', { hour12: false });
}

export function formatTrace(raw: string, opts: { timestamps?: boolean } = {}): FormattedLog {
  // 1. Re-assemble logical lines (timestamped runners split one write into several prefixed lines).
  const logical: { ts?: string; text: string }[] = [];
  const rawLines = raw.split('\n');
  if (rawLines.length && rawLines[rawLines.length - 1] === '') rawLines.pop();
  for (const line of rawLines) {
    const m = TS_PREFIX.exec(line);
    if (!m) {
      logical.push({ text: line });
      continue;
    }
    const rest = line.slice(m[0].length);
    if (m[2] === '+' && logical.length) logical[logical.length - 1].text += rest;
    else logical.push({ ts: m[1], text: rest });
  }

  // 2. Strip section markers (recording ranges), ANSI codes, and carriage-return overwrites.
  const lines: string[] = [];
  const sections: LogSection[] = [];
  const stack: { section: LogSection; startTs: number }[] = [];

  for (const { ts, text } of logical) {
    let header: LogSection | undefined;
    let hadMarker = false;
    const withoutMarkers = text.replace(SECTION, (_m, kind: string, tsStr: string, name: string, options?: string) => {
      hadMarker = true;
      const t = Number(tsStr);
      if (kind === 'start') {
        const section: LogSection = {
          name,
          title: name,
          startLine: lines.length,
          endLine: lines.length,
          collapsed: /collapsed=true/.test(options ?? ''),
          depth: stack.length,
        };
        stack.push({ section, startTs: t });
        sections.push(section);
        header = section;
      } else {
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].section.name !== name) continue;
          const closed = stack.splice(i);
          for (const c of closed) c.section.endLine = Math.max(c.section.startLine, lines.length - 1);
          closed[0].section.durationSec = Math.max(0, t - closed[0].startTs);
          break;
        }
      }
      return '';
    });

    let clean = withoutMarkers.replace(ANSI, '');
    if (clean.includes('\r')) {
      const parts = clean.split('\r').filter((p) => p.length > 0);
      clean = parts.length ? parts[parts.length - 1] : '';
    }
    if (hadMarker && clean.trim() === '') continue;

    const h = header as LogSection | undefined;
    if (h) h.title = clean.trim() || h.name;
    const prefix = opts.timestamps && ts ? `${clockTime(ts)} ` : '';
    lines.push(prefix + (h ? '▶ ' : '') + clean);
  }

  // Sections still open (job is running) extend to the end of the log.
  for (const { section } of stack) section.endLine = Math.max(section.startLine, lines.length - 1);

  return { lines, sections };
}
