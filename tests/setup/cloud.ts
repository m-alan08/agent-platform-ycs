/** Shared by the tests of cloud computers: a server that has them, two people, and what they do. */
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { ChatDetail, Computer } from '../../packages/protocol/src';
import { YcsClient } from '../../packages/client/src';
import { issueCredential } from '../../packages/storage/src';
import { DockerComputers } from '../../packages/backend/src/computers/docker';
import type { ComputerTimes } from '../../packages/backend/src/computers/service';
import { createApp } from '../../packages/backend/src/app';
import { startWorld } from '../../packages/backend/test/connect-world';

export type Cloud = Awaited<ReturnType<typeof startCloud>>;

export async function until<T>(
  what: string,
  look: () => T | Promise<T>,
  ms = 30_000,
): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ;) {
    const x = await look();
    if (x) return x as NonNullable<T>;
    if (Date.now() > end) throw new Error(`waited too long: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** The stand-ins for `docker` and `claude`, put into `dir`, which also keeps what they are told. */
export function standIns(dir: string) {
  const bin = join(dir, 'docker');
  copyFileSync(join(import.meta.dirname, 'fake-docker.mjs'), bin);
  copyFileSync(join(import.meta.dirname, 'fake-claude-cli.mjs'), join(dir, 'claude'));
  // Without a package.json beside them, Node looks inside to see that they are modules.
  for (const f of [bin, join(dir, 'claude')]) chmodSync(f, 0o755);
  writeFileSync(join(dir, 'client'), join(import.meta.dirname, '../../packages/client'));
  const lines = <T>(file: string): T[] =>
    existsSync(file)
      ? readFileSync(file, 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l) as T)
      : [];
  return {
    bin,
    /** Files that steer the stand-in for `docker`. */
    steer: (name: 'no-image' | 'broken' | 'hang', on = true) =>
      on ? writeFileSync(join(dir, name), '') : rmSync(join(dir, name), { force: true }),
    calls: () => lines<string[]>(join(dir, 'calls')),
    /** Everything the stand-in for `claude` was asked, on every computer. */
    prompts: () =>
      readdirSync(join(dir, 'volumes')).flatMap((v) =>
        lines<string>(join(dir, 'volumes', v, 'me', 'prompts')),
      ),
  };
}

/** `image`: with Docker itself. Otherwise with the stand-ins for `docker` and `claude`. */
export async function startCloud(
  o: {
    image?: string;
    signInForAll?: boolean;
    times?: Partial<ComputerTimes>;
    origins?: string[];
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'ycs-cloud-'));
  const { bin, steer, calls } = standIns(dir);
  const provider = new DockerComputers(o.image ? { image: o.image } : { image: 'stand-in', bin });
  const computers = {
    image: 'unused',
    provider,
    signInForAll: o.signInForAll ?? true,
    folder: join(dir, 'c'),
    times: { tickMs: 200, ...o.times },
  };
  const options = {
    dbPath: join(dir, 'test.sqlite'),
    managedRuns: 'on' as const,
    computers,
    allowedOrigins: o.origins ?? ['http://localhost:3317'],
  };
  const w = await startWorld(options);
  const ann = w.person('ann');
  const ben = w.person('ben');
  const org = w.org('acme', ann);
  w.member(org, ben);
  await w.project(org, ann, 'shop', ben);
  let app = w.app;
  const base = () => `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/v1`;
  const as = (id: string, workspaceId = org) => {
    const { token } = issueCredential(app.db, {
      kind: 'human',
      workspaceId,
      developerId: id,
      label: 'test',
      nowIso: new Date().toISOString(),
    });
    const me = { kind: 'human' as const, id };
    const client = () => new YcsClient({ baseUrl: base(), token });
    const computer = (look: (c: Computer) => unknown, ms?: number) =>
      until(
        'the computer',
        async () => {
          const c = await client().computer();
          return look(c) ? c : null;
        },
        ms,
      );
    return {
      me,
      token,
      client,
      computer,
      /** Up to the provider's page, then the code, then until the provider's program has said. */
      signIn: async (code = 'good-code') => {
        await client().signInOnComputer();
        await computer((c) => c.signIns[0]!.state === 'open');
        await client().sendSignInCode({ code });
        return computer((c) => ['done', 'none'].includes(c.signIns[0]!.state));
      },
      ask: (text: string) => client().startChat({ as: me, text, project: 'shop' }),
      chat: (id: string, look: (c: ChatDetail) => unknown, ms?: number) =>
        until(
          'the chat',
          async () => {
            const c = await client().getChat(id);
            // Nobody but the stand-in ever answers here: no test asks a real provider.
            for (const e of c.entries)
              if (e.type === 'answer' && e.text && !e.text.startsWith('Answered by'))
                throw new Error('this answer did not come from the stand-in');
            return look(c) ? c : null;
          },
          ms,
        ),
    };
  };
  return {
    w,
    dir,
    base,
    provider,
    org,
    ann: as(ann),
    ben: as(ben),
    as,
    db: () => app.db,
    steer,
    calls,
    /** The server stops and starts again; the computers do not notice. */
    restart: async () => {
      await app.close();
      app = createApp({
        ...options,
        dataMode: 'live',
        auth: 'required',
      });
      await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
    },
    close: async () => {
      const left = app.db.all<{ id: string; uid: number }>('SELECT id, uid FROM computers');
      await app.close();
      // One that was being started just now is there a moment later.
      await new Promise((r) => setTimeout(r, 1_000));
      for (const c of left) await provider.remove({ ...c, folder: '' }).catch(() => {});
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export const answerOf = (c: ChatDetail) => c.entries.findLast((e) => e.type === 'answer')?.text;
export const isDone = (c: ChatDetail) => c.chat.status.state === 'done';
