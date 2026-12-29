/**
 * (1.21.0) The files that an AI names in an answer: what comes by itself, what waits for a click, and
 * what never leaves the computer. A real worker and backend; the AI is a stand-in.
 */
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatRef } from '../packages/protocol/src';
import { judge } from '../packages/client/src/runtime/own/named';
import type { until as untilThen } from './fixtures/two-people';
import { REPO, type Turn, team } from './fixtures/two-people';

const PDF = (more = '') =>
  Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n${more}\ntrailer<<>>\n%%EOF\n`);

const until: typeof untilThen = async (look) => {
  for (const end = Date.now() + 5000; Date.now() < end;) {
    const v = await look();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('it did not happen');
};

const HOME = process.env.HOME;
let dir = '';
let home = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ycs-shown-'));
  home = join(mkdtempSync(join(process.cwd(), '.ycs-home-')), 'home');
  mkdirSync(home);
  for (const d of ['Desktop', 'Documents', 'Downloads', '.ssh', 'work']) mkdirSync(join(home, d));
  process.env.HOME = home;
});
afterEach(() => {
  process.env.HOME = HOME;
  rmSync(dir, { recursive: true, force: true });
  rmSync(dirname(home), { recursive: true, force: true });
});
const put = (path: string, bytes: Buffer | string = PDF(basename(path))) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  return path;
};

type Team = Awaited<ReturnType<typeof team>>;
async function started(repository: string | null = null, x?: Team) {
  const t = x ?? (await team({ own: true }));
  const chat = await t.adam.ask('Make it', repository);
  const turn = await t.adam.begins();
  return { x: t, chat, turn };
}
const say = (turn: Turn, text: string, id = 'a') => {
  turn.own!.book.set({ id, kind: 'text', text });
};
const texts = async (x: Team, chat: string) =>
  Object.entries((await x.client.chatParts(chat)).runs).flatMap(([runId, r]) =>
    r.parts.flatMap((p) => (p.kind === 'text' ? [{ runId, ...p }] : [])),
  );
const bytesOf = async (x: Team, id: string) =>
  Buffer.from(await (await x.client.download(id)).arrayBuffer());
const refsOf = async (x: Team, chat: string) => (await texts(x, chat)).flatMap((p) => p.refs ?? []);
const state = (x: Team, chat: string, want: Array<ChatRef['state']>) =>
  until(async () => {
    const refs = await refsOf(x, chat);
    return JSON.stringify(refs.map((r) => r.state)) === JSON.stringify(want) && refs;
  }).catch(async (e: unknown) => {
    throw new Error(
      `${String(e)}: ${JSON.stringify(await refsOf(x, chat))}\n${x.logged.join('\n')}`,
    );
  });
const show = async (x: Team, chat: string, ref: ChatRef, as = x.adam.as, client = x.client) => {
  const p = (await texts(x, chat)).find((t) => t.refs?.some((r) => r.id === ref.id))!;
  return client.showRef(chat, { as, runId: p.runId, partId: p.id, refId: ref.id });
};

describe('a file that an AI just made', () => {
  it('shows where a directive named it, with nothing raw left', async () => {
    const { x, chat, turn } = await started();
    const at = put(join(dir, 'world_war_ii_essay.pdf'));
    say(turn, `Here is it.\n\n::codex-file-citation{path="${at}" purpose="output"}\n`);
    // While it is still at work.
    const [ref] = await state(x, chat, ['here']);
    expect(ref).toMatchObject({ name: 'world_war_ii_essay.pdf', given: true });
    turn.ends();
    const d = await x.adam.over(chat);
    const [part] = await texts(x, chat);
    expect(part!.text).toContain(`](ycs-ref:${ref!.id})`);
    expect(JSON.stringify([part, d.entries])).not.toMatch(/codex-file|ycs-shown/);
    const got = await bytesOf(x, ref!.file!.id);
    expect(Buffer.from(got)).toEqual(PDF('world_war_ii_essay.pdf'));
  });

  it('shows from a link in a sentence, as Gemini writes it, with odd names', async () => {
    const { x, chat, turn } = await started();
    const at = put(join(dir, 'Übersicht (2) 🎉.pdf'));
    say(turn, `Created [the overview](file://${encodeURI(at)}) with 3 pages.`);
    turn.ends();
    const [ref] = await state(x, chat, ['here']);
    expect(ref).toMatchObject({ name: 'Übersicht (2) 🎉.pdf' });
  });

  it('shows when its AI only says the name, whatever kind of file it is', async () => {
    const { x, chat, turn } = await started();
    const { workdir } = turn.own!;
    put(join(workdir, 'cities.json'), Buffer.from('["Oslo"]'));
    put(join(workdir, 'fib.py'), Buffer.from('print(1)'));
    say(
      turn,
      'Saved as `cities.json`. I wrote fib.py and ran it. See example.com, Node.js, `x.y`.',
    );
    turn.ends();
    const refs = await state(x, chat, ['here', 'here']);
    expect(refs.map((r) => r.name)).toEqual(['cities.json', 'fib.py']);
    const [part] = await texts(x, chat);
    expect(part!.text).toContain('See example.com, Node.js, `x.y`.');
  });

  it('is kept once, however often it is named', async () => {
    const { x, chat, turn } = await started();
    const at = put(join(dir, 'a.pdf'));
    say(turn, `See [a.pdf](${at}) and [this](${at}). ![a](${at})`);
    say(turn, `Again: [a.pdf](${at})`, 'b');
    turn.ends();
    const refs = await until(async () => {
      const all = await refsOf(x, chat);
      return all.length > 1 && all.every((r) => r.state === 'here') && all;
    });
    expect(new Set(refs.map((r) => r.file!.id)).size).toBe(1);
  });

  it('comes in its last version, and one named before it was made comes too', async () => {
    const { x, chat, turn } = await started();
    const at = join(dir, 'late.pdf');
    say(turn, `I make [late.pdf](${at}).`);
    await state(x, chat, ['coming']);
    const { book } = turn.own!;
    book.set({ id: 't', kind: 'tool', name: 'Bash', act: 'code', title: 'x', state: 'running' });
    put(at, PDF('one'));
    book.update('t', 'tool', { state: 'done' });
    await state(x, chat, ['here']);
    put(at, PDF('two, and longer'));
    turn.ends();
    await x.adam.over(chat);
    await until(async () => {
      const file = (await refsOf(x, chat))[0]?.file;
      return file && Buffer.from(await bytesOf(x, file.id)).includes('two, and longer');
    });
  });

  it('is not named at all when it is not there in the end', async () => {
    const { x, chat, turn } = await started();
    say(turn, `See [no.pdf](${join(dir, 'no.pdf')}).`);
    turn.ends();
    await state(x, chat, ['gone']);
  });

  it('does not make the answer wait, and may come after its end', async () => {
    const { x, chat, turn } = await started();
    const files = ['a', 'b', 'c'].map((n) => put(join(dir, `${n}.pdf`)));
    say(turn, files.map((f) => `- [${basename(f)}](${f})`).join('\n'));
    turn.ends();
    await x.adam.over(chat);
    await state(x, chat, ['here', 'here', 'here']);
  });

  it('is a change, not a file, when it is code of the repository', async () => {
    const { x, chat, turn } = await started(REPO);
    turn.changes('src/new.ts');
    const { workdir } = turn.own!;
    put(join(workdir, 'docs/plan.pdf'));
    say(turn, `Wrote [new.ts](${workdir}/src/new.ts:12), [plan](docs/plan.pdf), [r](README.md).`);
    turn.ends();
    const refs = await state(x, chat, ['changed', 'here', 'ask']);
    expect(refs[0]).toMatchObject({ name: 'new.ts', line: 12, text: 'src/new.ts' });
  });
});

describe('a file that an AI only names', () => {
  it('waits for its person, who gets it with one click', async () => {
    const { x, chat, turn } = await started();
    const old = put(join(home, 'work/older.pdf'));
    say(turn, `I read [older.pdf](${old}).`);
    turn.ends();
    await x.adam.over(chat);
    const [ref] = await state(x, chat, ['ask']);
    expect(JSON.stringify(await texts(x, chat))).not.toContain(home);
    // Nobody else, not the founder and not an AI.
    await expect(show(x, chat, ref!, x.maya.as)).rejects.toMatchObject({ status: 403 });
    await expect(
      show(x, chat, ref!, { kind: 'agent', id: x.adam.agent.id } as never),
    ).rejects.toMatchObject({ status: 403 });
    await Promise.all([show(x, chat, ref!), show(x, chat, ref!)]);
    const [now] = await state(x, chat, ['here']);
    expect(Buffer.from(await bytesOf(x, now!.file!.id))).toEqual(PDF('older.pdf'));
    await show(x, chat, ref!);
  });

  it('says so when it is gone, or holds a key', async () => {
    const { x, chat, turn } = await started();
    const a = put(join(home, 'work/a.pdf'));
    const b = put(
      join(home, 'work/b.txt'),
      `-----BEGIN ${'RSA PRIVATE KEY'}-----\n${'QUJD'.repeat(20)}\n-----END ${'RSA PRIVATE KEY'}-----\n`,
    );
    say(turn, `[a](${a}) and [b](${b})`);
    turn.ends();
    const refs = await state(x, chat, ['ask', 'ask']);
    rmSync(a);
    for (const r of refs) await show(x, chat, r);
    const now = await state(x, chat, ['gone', 'refused']);
    expect(now[1]!.why).toMatch(/password or key/);
  });

  it('brings nothing for a chat that was deleted after the click', async () => {
    const { x, chat, turn } = await started();
    say(turn, `[a](${put(join(home, 'work/a.pdf'))})`);
    turn.ends();
    await x.adam.over(chat);
    await state(x, chat, ['ask']);
    await x.client.deleteChat(chat, `human:${x.adam.as.id}`);
    const left = () => x.s.app.db.all('SELECT * FROM chat_refs WHERE wanted = 1');
    expect(left()).toEqual([]);
  });
});

describe('what never goes', () => {
  it('is what holds a key, is empty, too large, or no file for a chat', async () => {
    const { x, chat, turn } = await started();
    const key = put(join(dir, 'k.txt'), `token: ghp_${'aB3'.repeat(12)}\n`);
    const none = put(join(dir, 'none.txt'), '');
    const large = put(join(dir, 'large.pdf'), Buffer.concat([PDF(), Buffer.alloc(30_000_001)]));
    const zip = put(join(dir, 'program'), Buffer.from('\u007fELF\u0001\u0000\u0000'));
    say(turn, [key, none, large, zip].map((f) => `[${basename(f)}](${f})`).join('\n\n'));
    turn.ends();
    const refs = await state(x, chat, ['refused', 'refused', 'refused', 'refused']);
    for (const r of refs) expect(r.why, r.name).toBeTruthy();
    expect(x.s.app.db.all('SELECT id FROM files')).toEqual([]);
  });

  it('is not even offered when it is private', async () => {
    const { x, chat, turn } = await started();
    const ssh = put(join(home, '.ssh/id_rsa'), 'x');
    const env = put(join(home, 'work/.env'), 'A=1');
    const way = join(dir, 'way.txt');
    symlinkSync(ssh, way);
    const hard = join(dir, 'hard.txt');
    const theirs = put(join(home, 'work/diary.txt'), 'dear');
    linkSync(theirs, hard);
    say(
      turn,
      [ssh, env, way, hard, dir, '/dev/zero', '/etc/passwd'].map((f) => `[f](${f})`).join(' '),
    );
    turn.ends();
    await x.adam.over(chat);
    expect(await refsOf(x, chat)).toEqual([]);
    const all = JSON.stringify(await texts(x, chat));
    expect(all).not.toMatch(/\.ssh|passwd|ycs-ref/);
    expect(x.s.app.db.all('SELECT id FROM files')).toEqual([]);
  });

  it('decides on the real place', () => {
    const at = { workdir: join(dir, 'w'), since: Date.now() };
    mkdirSync(at.workdir);
    const old = put(join(home, 'Desktop/old.pdf'));
    const later = { ...at, since: Date.now() + 5000 };
    expect(judge(old, later).state).toBe('ask');
    expect(judge(old, at).state).toBe('coming');
    expect(judge('~/Desktop/old.pdf', at).state).toBe('coming');
    // New, but not in a place where an AI leaves what it makes.
    expect(judge(put(join(home, 'work/n.pdf')), at).state).toBe('ask');
    // From wherever the temporary folder is: a Mac has it deeper than Linux.
    const up = '../'.repeat(at.workdir.split('/').length);
    expect(judge(`${up}etc/passwd`, at).state).toBe('none');
    const brain = '.gemini/antigravity-cli/brain';
    expect(judge(put(join(home, brain, '1/p.png')), at).state).toBe('coming');
    expect(judge(put(join(home, brain, '1/.system/log.txt')), at).state).toBe('none');
    expect(judge(put(join(home, '.codex/auth.json'), '{}'), at).state).toBe('none');
  });
});

it('gives others the name only, and keeps where it is on this computer', async () => {
  const { x, chat, turn } = await started();
  const at = put(join(home, 'Documents/report.pdf'));
  say(turn, `It is [here](file://${at}).`);
  turn.ends();
  await x.adam.over(chat);
  await state(x, chat, ['here']);
  const seen = JSON.stringify(await x.maya.client.chatParts(chat));
  expect(seen).toContain('report.pdf');
  expect(seen).not.toContain('Documents');
  const db = x.s.app.db.all<{ doc: string }>('SELECT doc FROM chat_parts');
  expect(JSON.stringify(db)).not.toContain('Documents');
});

it('tells the next AI the name, without our mark', async () => {
  const { x, chat, turn } = await started();
  say(turn, `It is [a.pdf](${put(join(dir, 'a.pdf'))}).`);
  turn.ends();
  const d = await x.adam.over(chat);
  const last = d.entries.at(-1)!;
  expect(last).toMatchObject({ type: 'answer', text: expect.stringContaining('It is a.pdf.') });
  expect(JSON.stringify(last)).not.toContain('ycs-ref');
});

it('gives archives, sounds and videos to download, but not with a key or a private file in them', async () => {
  const { x, chat, turn } = await started();
  const zip = (n: string, files: Record<string, string>) =>
    put(
      join(dir, n),
      Buffer.from(
        zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))),
      ),
    );
  const files = [
    zip('good.zip', { 'a.txt': 'one', 'b/c.txt': 'two' }),
    put(join(dir, 'beep.wav'), Buffer.from('RIFF\u0000\u0000\u0000\u0000WAVEfmt \u0000\u0001')),
    put(join(dir, 'film.mp4'), Buffer.from('\u0000\u0000\u0000\u0018ftypmp42\u0000\u0000')),
    zip('key.zip', { 'a.txt': `ghp_${'aB3'.repeat(12)}` }),
    zip('env.zip', { 'app/.env': 'A=1' }),
  ];
  say(turn, files.map((f) => `[${basename(f)}](${f})`).join(' '));
  turn.ends();
  const refs = await state(x, chat, ['here', 'here', 'here', 'refused', 'refused']);
  expect(refs.slice(0, 3).map((r) => [r.file!.kind, r.file!.type])).toEqual([
    ['other', 'application/zip'],
    ['other', 'audio/wav'],
    ['other', 'video/mp4'],
  ]);
  // A person still attaches only what an AI can read.
  await expect(x.client.uploadFile(x.adam.as, 'a.zip', PDF('').subarray(0, 0))).rejects.toThrow();
});

it('keeps the name that its AI uses when the same file is made again', async () => {
  const { x, chat, turn } = await started();
  const at = put(join(dir, 'plan.md'), 'one\n');
  say(turn, `Made [plan.md](${at}).`);
  turn.ends();
  await x.adam.over(chat);
  await state(x, chat, ['here']);
  await x.adam.say(chat, 'Again');
  const next = await x.adam.begins();
  put(at, 'two\n');
  say(next, `Changed [\`${at}\`](file://${at}).`);
  next.ends();
  const refs = await state(x, chat, ['here', 'here']);
  expect(refs.map((r) => r.file!.name)).toEqual(['plan.md', 'plan.md']);
  expect(new Set(refs.map((r) => r.file!.id)).size).toBe(2);
  expect(JSON.stringify(await texts(x, chat))).not.toContain('ycs-shown');
});

it('shows one that was made before in this chat, and keeps it once', async () => {
  const { x, chat, turn } = await started();
  const at = put(join(dir, 'todo.md'), '- [x] one\n');
  const other = put(join(dir, 'other.md'), 'not made here\n');
  say(turn, `Made [todo.md](${at}).`);
  turn.ends();
  await x.adam.over(chat);
  const [first] = await state(x, chat, ['here']);
  // Long before the next answer.
  for (const f of [at, other]) utimesSync(f, new Date(), new Date(Date.now() - 60_000));
  await new Promise((r) => setTimeout(r, 50));
  await x.adam.say(chat, 'Give me the file');
  const next = await x.adam.begins();
  say(next, `Here is [todo.md](${at}), and there is [other.md](${other}).`);
  next.ends();
  const refs = await state(x, chat, ['here', 'here', 'ask']);
  expect(refs[1]!.file!.id).toBe(first!.file!.id);
});

it('can be asked for again when the computer went away before it came', async () => {
  let ahead = 0;
  const x = await team({ own: true, now: () => new Date(Date.now() + ahead) });
  const { chat, turn } = await started(null, x);
  say(turn, `[a.pdf](${put(join(dir, 'a.pdf'))})`);
  turn.ends();
  await x.adam.over(chat);
  await state(x, chat, ['here']);
  // As if it had ended just before.
  x.s.app.db.run('DELETE FROM chat_refs');
  await state(x, chat, ['coming']);
  ahead = 3 * 60_000;
  const [ref] = await state(x, chat, ['ask']);
  await show(x, chat, ref!);
  await state(x, chat, ['here']);
});
