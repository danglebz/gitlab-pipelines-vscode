import { promises as fs } from 'node:fs';
import * as path from 'node:path';

/**
 * Every VS Code window runs its own extension host. Without coordination, each window would
 * poll GitLab and pop the same notification. The focused window (or, when none is focused,
 * whichever window polled last) holds a small lock file; the other windows stay quiet.
 */
export class Leader {
  readonly #dir: string;
  readonly #file: string;

  constructor(dir: string) {
    this.#dir = dir;
    this.#file = path.join(dir, 'poll-leader.json');
  }

  async check(focused: boolean, staleMs: number): Promise<boolean> {
    const now = Date.now();
    let current: { pid?: number; ts?: number } | undefined;
    try {
      current = JSON.parse(await fs.readFile(this.#file, 'utf8'));
    } catch {
      current = undefined;
    }
    const mine = current?.pid === process.pid;
    const stale = !current?.ts || now - current.ts > staleMs;
    if (!focused && !mine && !stale) return false;
    try {
      await fs.mkdir(this.#dir, { recursive: true });
      await fs.writeFile(this.#file, JSON.stringify({ pid: process.pid, ts: now }));
    } catch {
      // storage not writable: behave as the only window
    }
    return true;
  }
}
