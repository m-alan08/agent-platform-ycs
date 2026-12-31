/** Whether there is a newer app. It is offered, never installed by itself. */
import { readFileSync, writeFileSync } from 'node:fs';
import type { AppUpdate } from '@ycs/protocol';

const parts = (v: string) => /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(v)?.slice(1).map(Number);

/** False for anything that is not a plain version. */
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [parts(a), parts(b)];
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i]! > y[i]!;
}

export const RELEASES = 'https://api.github.com/repos/m-alan08/agent-platform-ycs/releases/latest';

/** The newest published version, when it is newer. Null also when nobody answers. */
export async function newerVersion(
  mine: string,
  get: typeof fetch = fetch,
  address = RELEASES,
): Promise<string | null> {
  try {
    const r = await get(address, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!r.ok) return null;
    const { tag_name: tag, draft, prerelease } = (await r.json()) as Record<string, unknown>;
    if (typeof tag !== 'string' || draft || prerelease || !isNewer(tag, mine)) return null;
    return tag.replace(/^v/, '');
  } catch {
    return null;
  }
}

/**
 * What the person is offered. Each version is asked about once, in a dialog. After that it waits as a
 * button in the window, until it is taken.
 */
export class Offer {
  private version: string | null = null;
  private loading: number | null = null;
  constructor(
    private readonly o: {
      /** Remembers which version was asked about. */
      file: string;
      ask: (version: string) => Promise<boolean>;
      /** Ends the app when it works. */
      install: (version: string, loaded: (part: number) => void) => Promise<void>;
      changed: (now: AppUpdate | null) => void;
    },
  ) {}
  now(): AppUpdate | null {
    return this.version ? { version: this.version, loading: this.loading } : null;
  }
  get busy(): boolean {
    return this.loading !== null;
  }
  /** Null also when nobody could say: what was offered stays. */
  async found(version: string | null): Promise<void> {
    if (!version || this.busy) return;
    if (version !== this.version) {
      this.version = version;
      this.o.changed(this.now());
    }
    if (this.asked() === version) return;
    // Before the answer: whoever quits instead of answering has seen it too.
    try {
      writeFileSync(this.o.file, JSON.stringify({ asked: version }), { mode: 0o600 });
    } catch {
      /* then it is asked again */
    }
    if (await this.o.ask(version)) await this.take();
  }
  async take(): Promise<void> {
    if (!this.version || this.busy) return;
    this.load(0);
    try {
      await this.o.install(this.version, (part) => this.load(part));
    } finally {
      this.loading = null;
      this.o.changed(this.now());
    }
  }
  private load(part: number) {
    // The page hears of whole percents, not of every piece.
    const next = Math.floor(Math.min(Math.max(part, 0), 1) * 100) / 100;
    if (next === this.loading) return;
    this.loading = next;
    this.o.changed(this.now());
  }
  private asked(): string | null {
    try {
      const { asked } = JSON.parse(readFileSync(this.o.file, 'utf8')) as { asked?: unknown };
      return typeof asked === 'string' ? asked : null;
    } catch {
      return null;
    }
  }
}
