/**
 * N5: five people, each with four AIs that all answer at once. How long a word takes from the worker
 * to the screen of whoever reads along, and what the server needs for it. The AIs are stand-ins that
 * write 30 pieces a second; the server is a process of its own, as in reality. About 40 seconds.
 *
 *   node_modules/.bin/tsx scripts/load.ts [seconds]
 */
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../packages/backend/test/helpers';
import { YcsClient } from '../packages/client/src/index';
import { type OwnInput, SimulatedExecutor, runWorker } from '../packages/client/src/runtime';
import type { ChatPartsEvent, StreamEvent } from '../packages/protocol/src/index';

if (process.argv[2] === 'server') {
  const s = await startServer(process.argv[3]);
  process.send!(s.url);
  let used = process.cpuUsage();
  let at = performance.now();
  process.on('message', () => {
    const { user, system } = process.cpuUsage(used);
    const cpu = (user + system) / 1000 / (performance.now() - at);
    process.send!({ cpu, mb: process.memoryUsage().rss / 1e6 });
    used = process.cpuUsage();
    at = performance.now();
  });
  await new Promise(() => {});
}

const SECONDS = Number(process.argv[2] ?? 25);
const PEOPLE = 5;
const EACH = 4;
const work = mkdtempSync(join(tmpdir(), 'ycs-load-'));
const child = fork(fileURLToPath(import.meta.url), ['server', join(work, 'load.sqlite')], {
  execArgv: process.execArgv,
});
const says = <T>() => new Promise<T>((r) => child.once('message', (m) => r(m as T)));
const url = await says<string>();
const rest = (ms: number) => new Promise((r) => setTimeout(r, ms));
const admin = new YcsClient({ baseUrl: url });
await admin.createProject({ slug: 'load', name: 'Load' });

/** Each piece says when it was written, so that its way can be measured where it arrives. */
let writing = 0;
class Writer extends SimulatedExecutor {
  own = {
    setup: () => Promise.resolve({ own: true, modes: [], commands: [] }),
    close: () => Promise.resolve(),
    answer: async ({ book }: OwnInput) => {
      writing++;
      book.set({ id: 'a', kind: 'text', text: 'Begin ' });
      for (const end = Date.now() + SECONDS * 1000; Date.now() < end; await rest(33))
        book.append('a', 'text', `<${Date.now()}> some words of it `);
      writing--;
      return { provider: 'stand-in', session: 's' };
    },
  };
}

const stop = new AbortController();
const workers: Array<Promise<unknown>> = [];
const chats: string[] = [];
const people: Array<() => Promise<void>> = [];
for (let p = 0; p < PEOPLE; p++)
  for (let n = 0; n < EACH; n++) {
    const { agent } = await admin.register({
      agent: {
        ...{ agentKey: `ai-${p}-${n}`, provider: 'claude-code', displayName: `AI ${p} ${n}` },
        ...{ origin: 'test_client', capabilities: ['managed_runs'] },
      },
      developer: { handle: `person-${p}`, displayName: `Person ${p}` },
      session: { project: 'load', providerSessionRef: `s-${p}-${n}` },
    });
    workers.push(
      runWorker({
        ...{ client: new YcsClient({ baseUrl: url }), agentId: agent.id, workerId: `w-${p}-${n}` },
        ...{ executor: new Writer([]), workRoot: join(work, `runs-${p}-${n}`) },
        ...{ signal: stop.signal, log: () => {} },
        own: { agreed: (r) => r === 'setup', ask: () => Promise.resolve(false) },
      }).catch((e: Error) => console.log(e.message)),
    );
    people.push(async () => {
      while (!(await admin.agentSetup(agent.id)).own) await rest(100);
      const as = { kind: 'human' as const, id: agent.developerId };
      const { chat } = await admin.startChat({
        as,
        project: 'load',
        text: 'Go',
        agentId: agent.id,
      });
      chats.push(chat.id);
    });
  }

/** A page of each person: everything the server tells comes to it, of all twenty chats. */
const late: number[] = [];
const seen = new Set<string>();
const page = async () => {
  const res = await fetch(`${url}/stream`, { signal: stop.signal });
  const text = new TextDecoder();
  let rest = '';
  for await (const chunk of res.body!) {
    rest += text.decode(chunk as Uint8Array, { stream: true });
    const blocks = rest.split('\n\n');
    rest = blocks.pop()!;
    const now = Date.now();
    for (const b of blocks) {
      if (!b.includes('event: chat.parts')) continue;
      const data = b.split('\n').find((l) => l.startsWith('data:'))!;
      const e = JSON.parse(data.slice(5)) as StreamEvent;
      seen.add(e.entityId!);
      // Of the pieces that come together, the first has waited longest. A part that is sent whole
      // again has old ones in front: those are counted once.
      const all = [...JSON.stringify((e.data as ChatPartsEvent).changes).matchAll(/<(\d{13})>/g)];
      const last = pages.get(e.entityId!) ?? 0;
      const fresh = all.map((m) => Number(m[1])).filter((at) => at > last);
      if (!fresh.length) continue;
      if (last) late.push(now - fresh[0]!);
      pages.set(e.entityId!, fresh.at(-1)!);
    }
  }
};
const pages = new Map<string, number>();
const readers = Array.from({ length: PEOPLE }, (_, i) =>
  // One of them measures; the others make the server send as much as in reality.
  (i ? fetch(`${url}/stream`, { signal: stop.signal }).then((r) => r.arrayBuffer()) : page()).catch(
    () => {},
  ),
);
await Promise.all(people.map((f) => f()));
for (const end = Date.now() + 20_000; writing < PEOPLE * EACH && Date.now() < end;) await rest(50);
console.log(`${writing} answers at once, ${SECONDS} s`);
void child.send('measure');
await says();
// Meanwhile people do what they always do.
const clicks: number[] = [];
while (writing) {
  const t = performance.now();
  await Promise.all([admin.listChats(), admin.getChat(chats[clicks.length % chats.length]!)]);
  clicks.push(performance.now() - t);
  await rest(200);
}
void child.send('measure');
const { cpu, mb } = await says<{ cpu: number; mb: number }>();
const over = Date.now();
let done = 0;
while (done < chats.length && Date.now() - over < 20_000) {
  const states = await Promise.all(
    chats.map(async (c) => (await admin.getChat(c)).chat.status.state),
  );
  done = states.filter((s) => s === 'done').length;
  await rest(100);
}
const at = (a: number[], q: number) =>
  Math.round([...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))] ?? NaN);
const line = (what: string, a: number[]) =>
  console.log(`${what}: half ${at(a, 0.5)} ms, 95 % ${at(a, 0.95)} ms, longest ${at(a, 1)} ms`);
line(`A word to the screen (${late.length} times, ${seen.size} chats)`, late);
line('A page opened meanwhile', clicks);
console.log(`The server: ${Math.round(cpu * 100)} % of one processor, ${Math.round(mb)} MB`);
console.log(`Ended as they should: ${done} of ${chats.length}, ${Date.now() - over} ms after`);
stop.abort();
await Promise.race([Promise.all([...workers, ...readers]), rest(5_000)]);
child.kill();
rmSync(work, { recursive: true, force: true });
const ok = at(late, 1) <= 500 && done === chats.length && seen.size === chats.length;
console.log(ok ? 'As it should be.' : 'NOT as it should be.');
process.exit(ok ? 0 : 1);
