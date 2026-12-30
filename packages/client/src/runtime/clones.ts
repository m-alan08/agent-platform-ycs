/**
 * (1.21.0) The copies of repositories on a computer where nobody cloned them. Asking GitHub what is new
 * takes seconds, so that happens beside the answers: every few minutes for those that its AI worked in
 * lately. An answer waits for it only when that has not worked for a while.
 */
import { existsSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { PushToken } from '@ycs/protocol';
import { type YcsClient, YcsApiError } from '../index';
import { cloneName, cloneRepository } from './push';
import { type AllowedRepository, keepSpare, loadAllowlist } from './repo';
import { hasRoom } from './room';

/** As new as this, it is used as it is. */
const NEW_MS = 10 * 60_000;
const EVERY_MS = 2 * 60_000;

export class Clones {
  /** One at a time for each: git locks its files. */
  private under = new Map<string, Promise<AllowedRepository>>();
  private unwanted = new Set<string>();
  private keeping = false;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private o: {
      client: YcsClient;
      agentId: string;
      root: string;
      log: (l: string) => void;
      /** Where its chats have their checkouts. */
      trees: string;
    },
  ) {}

  /** An answer can begin with it as it is. */
  isNew = (entry: AllowedRepository) => this.keeping && this.asked(entry, NEW_MS);

  /** Another worker on this computer may have asked GitHub, so the file system says when. */
  private asked(entry: AllowedRepository, ms: number): boolean {
    try {
      return Date.now() - statSync(join(entry.path, '.git', 'ycs-ready')).mtimeMs < ms;
    } catch {
      return false;
    }
  }

  bring(
    projectId: string,
    repository: string,
    token: () => Promise<PushToken>,
  ): Promise<AllowedRepository> {
    const name = cloneName(projectId, repository);
    const now =
      this.under.get(name) ??
      token()
        .then((t) => cloneRepository(projectId, repository, t, this.o.root))
        .finally(() => this.under.delete(name));
    this.under.set(name, now);
    return now;
  }

  /** Until `signal`: keeps them up to date. */
  keep(signal: AbortSignal, everyMs = EVERY_MS): void {
    this.keeping = true;
    const round = async () => {
      if (!existsSync(this.o.root)) return;
      const root = realpathSync(this.o.root) + sep;
      for (const [name, entry] of Object.entries(loadAllowlist().repositories)) {
        const [projectId, ...rest] = name.split('/');
        const repository = rest.join('/');
        if (signal.aborted) return;
        if (!repository || !entry.path.startsWith(root) || !existsSync(entry.path)) continue;
        if (this.unwanted.has(name)) continue;
        await this.ready(repository, entry);
        if (this.asked(entry, everyMs / 2)) continue;
        await this.bring(projectId!, repository, () =>
          this.o.client.cloneToken(this.o.agentId, {
            as: { kind: 'agent', id: this.o.agentId },
            projectId: projectId!,
            repository,
          }),
        ).catch((e: unknown) => {
          // Not its repository, or a server from before 1.21.0. The next answer there brings it.
          if (e instanceof YcsApiError && [403, 404, 409].includes(e.status))
            this.unwanted.add(name);
          else this.o.log(`${repository} is not up to date (${(e as Error).message})`);
        });
      }
    };
    const again = (ms: number) => {
      if (signal.aborted) return;
      this.timer = setTimeout(() => void round().finally(() => again(everyMs)), ms);
      this.timer.unref?.();
    };
    again(Math.min(1_000, everyMs));
    signal.addEventListener('abort', () => clearTimeout(this.timer), { once: true });
  }

  private making: Promise<void> = Promise.resolve();
  /** One at a time: a checkout that lies ready for the next new chat there. */
  ready(repository: string, entry: AllowedRepository, worked = false): Promise<void> {
    if (!this.keeping || this.over) return this.making;
    return (this.making = this.making.then(async () => {
      if (this.over || !hasRoom(this.o.trees)) return;
      await keepSpare(entry, repository, this.o.trees, this.o.agentId, worked).catch((e: unknown) =>
        this.o.log(`${repository}: no checkout lies ready (${(e as Error).message})`),
      );
    }));
  }
  /** Beside the answers: a checkout that was only read goes, and the next one lies ready. */
  instead(repository: string, entry: AllowedRepository, drop: () => Promise<void>): Promise<void> {
    this.making = this.making.then(drop);
    return this.ready(repository, entry, true);
  }
  private over = false;
  /** Git is not left in the middle of it. */
  close(): Promise<void> {
    this.over = true;
    return this.making;
  }

  /** An answer worked in it, so it is worth keeping. */
  used(projectId: string, repository: string): void {
    this.unwanted.delete(cloneName(projectId, repository));
  }
}
