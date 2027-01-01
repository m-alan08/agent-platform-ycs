/**
 * What the answers of a run used, kept on this computer until the server has it. A worker can die or lose
 * its run before the server heard of it, and by then the run may have ended, so that no worker gets it
 * again. So every attempt writes it down in a file of its own, and the next worker of the same agent here
 * tells the server, whatever became of the run.
 */
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ReportSpentRequest, RunUsage } from '@ycs/protocol';
import { spentAtLeast } from './executor';

type Kept = Omit<ReportSpentRequest, 'as'> & { runId: string };

export class SpentHere {
  /** Of the answers under way in this worker: it goes with their signs of life. */
  private going = new Set<string>();
  /** The server does not take these, and will not the next time either. */
  private refused = new Set<string>();

  constructor(
    private dir: string,
    private agentId: string,
  ) {}

  private names(): string[] {
    try {
      const its = (n: string) => n.startsWith(`${this.agentId}-`) && n.endsWith('.json');
      return readdirSync(this.dir).filter(its);
    } catch {
      return []; // nothing was ever kept
    }
  }

  private read(name: string): Kept | undefined {
    try {
      return JSON.parse(readFileSync(join(this.dir, name), 'utf8')) as Kept;
    } catch {
      return undefined;
    }
  }

  private drop = (name: string) => rmSync(join(this.dir, name), { force: true });

  /** One attempt at a run. Its lease is a right to speak for the run, so only the hash is written down. */
  attempt(runId: string, leaseToken: string) {
    const lease = createHash('sha256').update(leaseToken).digest('hex');
    const name = `${this.agentId}-${runId}-${lease.slice(0, 16)}.json`;
    this.going.add(name);
    return {
      /** What attempts before this one left here. */
      before: (): RunUsage | undefined =>
        this.names()
          .map((n) => this.read(n))
          .reduce<RunUsage | undefined>(
            (sum, k) => (k?.runId === runId ? spentAtLeast(sum, k.usage) : sum),
            undefined,
          ),
      /** All that the run used by now. Written beside and then moved there: what was kept is never lost. */
      keep: (usage: RunUsage) => {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        const path = join(this.dir, name);
        const kept: Kept = { runId, lease, usage };
        writeFileSync(`${path}.new`, JSON.stringify(kept), { mode: 0o600 });
        renameSync(`${path}.new`, path);
      },
      /** The server has this much of it. More may have been said since. */
      told: (usage: RunUsage | undefined) => {
        if (isDeepStrictEqual(this.read(name)?.usage, usage)) this.drop(name);
      },
      over: () => void this.going.delete(name),
    };
  }

  /** Tells the server what it may not have heard. `isAway`: nobody answered, so it is tried again. */
  async tell(
    send: (runId: string, it: Omit<ReportSpentRequest, 'as'>) => Promise<unknown>,
    isAway: (e: unknown) => boolean,
  ): Promise<void> {
    for (const name of this.names()) {
      if (this.going.has(name) || this.refused.has(name)) continue;
      const kept = this.read(name);
      if (!kept) continue;
      try {
        await send(kept.runId, { lease: kept.lease, usage: kept.usage });
        // Another worker here may be at that answer, and have written down more meanwhile.
        if (isDeepStrictEqual(this.read(name), kept)) this.drop(name);
      } catch (e) {
        if (isAway(e)) return;
        // Such as a server from before it could be told. The run's next attempt still says it.
        this.refused.add(name);
      }
    }
  }

  /** Those that no server took. */
  tidy(days = 30): void {
    try {
      for (const n of readdirSync(this.dir))
        if (Date.now() - statSync(join(this.dir, n)).mtimeMs > days * 24 * 3_600_000) this.drop(n);
    } catch {
      // There are none.
    }
  }
}
