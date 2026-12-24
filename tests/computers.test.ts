/**
 * Cloud computers (1.16.0) with stand-ins for `docker` and `claude`: signing in, waking, sleeping and
 * removing, against a real server and the computer's own program. What only a real container can show
 * is in computers-docker.test.ts. E43 to E50: master-plans/2026-12-24-works-like-a-normal-ai.md.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { YcsClient } from '../packages/client/src';
import { cloneOrUpdate } from '../packages/client/src/clone';
import { SOCKETS, makeRoom } from '../packages/client/src/computer';
import { allowRepository, git, privatePlaces } from '../packages/client/src/runtime';
import { loadConfig } from '../packages/backend/src/config';
import { addressFor, isPublic } from '../packages/backend/src/computers/gate';
import { signInAddress } from '../packages/backend/src/computers/service';
import { startWorld } from '../packages/backend/test/connect-world';
import { type Cloud, answerOf, isDone, startCloud, until } from './setup/cloud';

let c: Cloud | undefined;
afterEach(async () => {
  await c?.close();
  c = undefined;
  vi.restoreAllMocks();
});
const root = join(import.meta.dirname, '..');
/** Everything in a folder, as text. */
const read = (d: string): string =>
  readdirSync(d, { withFileTypes: true })
    .map((e) => {
      const p = join(d, e.name);
      return e.isDirectory() ? read(p) : e.isFile() ? readFileSync(p, 'latin1') : '';
    })
    .join('\n');

describe('a chat on a cloud computer', () => {
  it('is answered from a computer that was asleep, by its person’s own Claude', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    c = await startCloud({ times: { idleMs: 700 } });
    const { ann } = c;
    expect(await ann.client().computer()).toMatchObject({
      available: true,
      allowed: 'yes',
      state: 'none',
      signIns: [{ provider: 'claude-code', state: 'none' }],
    });
    await ann.client().signInOnComputer();
    const open = await ann.computer((x) => x.signIns[0]!.state === 'open');
    expect(open.signIns[0]!.url).toBe('https://claude.ai/oauth/authorize?code=true&state=st4te');
    await ann.client().sendSignInCode({ code: ' good-code ' });
    await ann.computer((x) => x.signIns[0]!.state === 'done');

    const first = await ann.ask('Hello');
    const answered = await ann.chat(first.chat.id, isDone);
    expect(answerOf(answered)).toMatch(/^Answered by/);

    await ann.computer((x) => x.state === 'asleep');
    const { ais } = await ann.client().chatOptions(`human:${ann.me.id}`);
    expect(ais[0]).toMatchObject({ name: 'Claude', ready: true, answers: true });
    const asked = await ann.client().sendToChat(first.chat.id, { as: ann.me, text: 'Again' });
    expect(asked.chat.status.state).toBe('queued');
    expect((await ann.client().getChat(first.chat.id)).chat.status.computer).toBe('starting');
    const again = await ann.chat(first.chat.id, isDone);
    expect(again.entries.filter((e) => e.type === 'answer')).toHaveLength(2);

    // The founder sees that it is there and what it does. A member does not.
    expect(await ann.client().teamComputers()).toEqual([
      { developerId: ann.me.id, state: expect.any(String), chat: null },
    ]);
    await expect(c.ben.client().teamComputers()).rejects.toMatchObject({ status: 403 });

    // (N2) The code and the login are in nothing the server keeps, says or calls.
    await ann.computer((x) => x.state === 'asleep');
    const kept = [
      ...['test.sqlite', 'test.sqlite-wal', 'calls', 'log'].map((f) =>
        existsSync(join(c!.dir, f)) ? readFileSync(join(c!.dir, f), 'latin1') : '',
      ),
      read(join(c.dir, 'c')),
      JSON.stringify(warn.mock.calls),
    ].join('\n');
    for (const secret of ['good-code', 'LOGIN-OF', 'ycs_cmp_']) expect(kept).not.toContain(secret);
    expect(read(join(c.dir, 'volumes'))).toContain('LOGIN-OF');
  });

  it('goes on when the server was restarted, and wakes for what came meanwhile (E47)', async () => {
    c = await startCloud({ times: { idleMs: 500 } });
    const { ann } = c;
    await ann.signIn();
    await ann.computer((x) => x.state === 'asleep');
    // Messages in quick succession, some of them while it falls asleep or wakes.
    const chat = (await ann.ask('One')).chat.id;
    for (let i = 0; i < 3; i++) {
      await ann.chat(chat, isDone);
      await new Promise((r) => setTimeout(r, 450 + i * 60));
      await ann.client().sendToChat(chat, { as: ann.me, text: `More ${i}` });
    }
    const all = await ann.chat(chat, isDone);
    expect(all.entries.filter((e) => e.type === 'answer')).toHaveLength(4);
    await c.restart();
    await ann.client().sendToChat(chat, { as: ann.me, text: 'After' });
    await ann.chat(chat, (x) => isDone(x) && x.entries.length === 10);
  });
});

describe('signing in (F20)', () => {
  it('asks again after a wrong code, once for two tabs, and ends by itself (E43)', async () => {
    c = await startCloud({ times: { signInMs: 4_000 } });
    const { ann } = c;
    const both = [ann.client().signInOnComputer(), ann.client().signInOnComputer()];
    await Promise.all(both);
    await ann.computer((x) => x.signIns[0]!.state === 'open');
    // The page was closed and is opened again: the same sign-in.
    expect((await ann.client().signInOnComputer()).signIns[0]!.state).toBe('open');
    expect(c.calls().filter((a) => a.includes('login'))).toHaveLength(1);

    for (const code of ['', '  ', 'two\nlines', 'x'.repeat(2_001)]) {
      const e = await ann
        .client()
        .sendSignInCode({ code })
        .catch((x: Error) => x);
      expect(e).toMatchObject({ status: 400 });
      if (code.trim()) expect((e as Error).message).not.toContain(code);
    }
    await ann.client().sendSignInCode({ code: 'wrong-code' });
    await expect(ann.client().sendSignInCode({ code: 'good-code' })).rejects.toMatchObject({
      status: 409,
    });
    const refused = await ann.computer((x) => x.signIns[0]!.state === 'none');
    expect(refused.signIns[0]!.problem).toBe('code');

    await ann.client().signInOnComputer();
    await ann.computer((x) => x.signIns[0]!.state === 'open');
    const over = await ann.computer((x) => x.signIns[0]!.state === 'none');
    expect(over.signIns[0]!.problem).toBe('expired');
    expect((await ann.signIn()).signIns[0]).toEqual({ provider: 'claude-code', state: 'done' });
  });

  it('says that a plan is needed, and keeps the message when the login ends (E44)', async () => {
    c = await startCloud();
    const { ann } = c;
    const free = await ann.signIn('free-code');
    expect(free.signIns[0]).toMatchObject({ state: 'none', problem: 'plan' });
    await ann.signIn();
    const { chat } = await ann.ask('WITHDRAWN');
    const out = await ann.chat(chat.id, (x) => x.chat.status.computer === 'signed_out');
    expect(out.entries).toHaveLength(1);
    expect((await ann.client().computer()).signIns[0]!.state).toBe('none');
    const { ais } = await ann.client().chatOptions(`human:${ann.me.id}`);
    expect(ais[0]!.models).toBeUndefined();
    // The stand-in withdraws a login each time it reads that word, so this one is asked for anew.
    await ann
      .client()
      .sendToChat(chat.id, { as: ann.me, text: 'Hello', editOf: out.entries[0]!.id });
    await ann.signIn();
    await ann.chat(chat.id, (x) => isDone(x) && !!answerOf(x));
  });

  it('is for the server’s founder alone until it is turned on, and only when they say so', async () => {
    c = await startCloud({ signInForAll: false });
    const { ann, ben } = c;
    expect((await ann.client().computer()).allowed).toBe('only_me');
    await expect(ann.client().signInOnComputer()).rejects.toMatchObject({ status: 403 });
    await ann.client().signInOnComputer({ onlyMe: true });
    expect((await ben.client().computer()).allowed).toBe('no');
    await expect(ben.client().signInOnComputer({ onlyMe: true })).rejects.toMatchObject({
      status: 403,
    });
    // Whoever connects a repository owns an organization of their own.
    const eve = c.w.person('eve');
    const own = c.as(eve, c.w.org('elsewhere', eve));
    expect((await own.client().computer()).allowed).toBe('no');
  });

  it('sends nobody to another address than Anthropic’s', () => {
    const at = (url: string) => signInAddress(`Visit: ${url}\n`);
    expect(at('https://claude.ai/oauth/authorize?a=1')).toBe(
      'https://claude.ai/oauth/authorize?a=1',
    );
    expect(at('https://claude.com/cai/oauth')).toBe('https://claude.com/cai/oauth');
    for (const bad of [
      'https://claude.ai.evil.test/x',
      'https://claude.ai@evil.test/x',
      'https://user:pw@claude.ai/x',
      'https://claude.ai:8443/x',
      'http://claude.ai/x',
      'https://evil.test/?https://claude.ai',
    ])
      expect(at(bad), bad).toBeNull();
    // Half an address, as it may arrive.
    expect(signInAddress('visit: https://claude.ai/oauth/auth')).toBeNull();
  });
});

describe('each computer is alone (E45)', () => {
  it('has a user, a disk, a folder and a key of its own, and no rights', async () => {
    c = await startCloud();
    const { ann, ben } = c;
    await Promise.all([ann.signIn(), ben.signIn()]);
    const runs = c.calls().filter((a) => a[0] === 'run' && a.includes('--detach'));
    expect(runs).toHaveLength(2);
    const of = (a: string[], name: string) => a[a.indexOf(name) + 1];
    expect(new Set(runs.map((a) => of(a, '--user'))).size).toBe(2);
    for (const a of runs) {
      expect(of(a, '--network')).toBe('none');
      expect(of(a, '--cap-drop')).toBe('ALL');
      expect(of(a, '--memory')).toBe('2g');
      expect(of(a, '--cpus')).toBe('1');
      expect(of(a, '--pids-limit')).toBe('512');
      expect(a).toContain('--read-only');
      expect(a).toContain('no-new-privileges');
      // Its own volume and its own folder: nothing else of this machine.
      const mounts = a.filter((_, i) => a[i - 1] === '--mount');
      expect(mounts).toEqual([
        `type=volume,src=${of(a, '--name')},dst=/home/person`,
        `type=bind,src=${join(c.dir, 'c', of(a, '--user')!.split(':')[0]!)},dst=${SOCKETS},readonly`,
      ]);
      expect(a.join(' ')).not.toMatch(/privileged|cap-add|docker\.sock|ycs_|--publish|-v /);
      // This stand-in cannot lock code in, so nothing is loosened for it either.
      expect(a.join(' ')).not.toMatch(/seccomp|systempaths/);
    }
    expect(statSync(join(c.dir, 'c')).mode & 0o777).toBe(0o700);
    await until('both have joined', () => {
      const keys = c!.db().all('SELECT 1 FROM computers WHERE joined_at IS NOT NULL');
      return keys.length === 2;
    });
    // Its key is its own AI's: nobody else's computer, chats or sign-in.
    const session = (id: string) => {
      const row = c!
        .db()
        .get<{ id: string }>('SELECT id FROM computers WHERE developer_id = ?', id)!;
      const at = join(c!.dir, 'volumes', `agentycs-${row.id.slice(4).toLowerCase()}`);
      return JSON.parse(readFileSync(join(at, 'me/.local/state/ycs/computer.json'), 'utf8')) as {
        token: string;
        agentId: string;
      };
    };
    const his = session(ben.me.id);
    const as = new YcsClient({ baseUrl: ben.client().baseUrl, token: his.token });
    expect(await as.me()).toMatchObject({
      agent: { id: his.agentId },
      developer: { handle: 'ben' },
    });
    await expect(as.signInOnComputer()).rejects.toMatchObject({ status: 403 });
    await expect(as.computer()).rejects.toMatchObject({ status: 403 });
    await expect(
      as.claimRun({ as: { kind: 'agent', id: session(ann.me.id).agentId }, workerId: 'x' }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('takes a code once, from its own computer, and not after ten minutes', async () => {
    c = await startCloud();
    const { ann, ben } = c;
    await Promise.all([ann.signIn(), ben.signIn()]);
    const uid = (id: string) =>
      c!.db().get<{ uid: number }>('SELECT uid FROM computers WHERE developer_id = ?', id)!.uid;
    const code = `ycs_cmp_${'a'.repeat(32)}`;
    const give = (expires: string) =>
      c!
        .db()
        .run(
          'UPDATE computers SET code_hash = ?, code_expires_at = ? WHERE developer_id = ?',
          createHash('sha256').update(code).digest('hex'),
          expires,
          ann.me.id,
        );
    /** As a program in this person's computer would. */
    const from = (id: string) =>
      new Promise<number>((done, fail) => {
        const r = request({
          socketPath: join(c!.dir, 'c', String(uid(id)), 'server.sock'),
          path: '/v1/computer/join',
          method: 'POST',
          headers: { host: '127.0.0.1', 'content-type': 'application/json' },
        });
        r.once('response', (res) => done(res.resume().statusCode!)).once('error', fail);
        r.end(JSON.stringify({ code }));
      });
    give('2020-01-01T00:00:00.000Z');
    expect(await from(ann.me.id)).toBe(401);
    give('2099-01-01T00:00:00.000Z');
    await expect(ann.client().joinComputer({ code })).rejects.toMatchObject({ status: 401 });
    expect(await from(ben.me.id)).toBe(401);
    expect(await from(ann.me.id)).toBe(201);
    expect(await from(ann.me.id)).toBe(401);
  });

  it('reaches public addresses only, by the address that was looked at', async () => {
    for (const bad of [
      ...['127.0.0.1', '10.1.2.3', '172.17.0.1', '192.168.1.1', '169.254.169.254', '100.100.1.1'],
      ...['0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00:ec2::254'],
      ...[
        '::ffff:10.0.0.1',
        '::ffff:a00:1',
        '64:ff9b::a00:1',
        '2002:a00:1::',
        '2001::1',
        'nonsense',
      ],
    ])
      expect(isPublic(bad, {}), bad).toBe(false);
    for (const good of ['1.1.1.1', '160.79.104.10', '2606:4700::1111'])
      expect(isPublic(good, {}), good).toBe(true);
    const mine = { eth0: [{ address: '93.184.216.34', family: 'IPv4' }] };
    expect(isPublic('93.184.216.34', mine as never)).toBe(false);

    const dns =
      (...a: string[]) =>
      () =>
        Promise.resolve(a);
    expect(await addressFor('api.anthropic.com:443', dns('160.79.104.10'))).toBe('160.79.104.10');
    expect(await addressFor('two.test:443', dns('1.1.1.1', '10.0.0.1'))).toBeNull();
    expect(await addressFor('one.test:22', dns('1.1.1.1'))).toBeNull();
    expect(await addressFor('169.254.169.254:443')).toBeNull();
    expect(await addressFor('[::ffff:7f00:1]:443')).toBeNull();
    expect(await addressFor('none.test:443', dns())).toBeNull();
    expect(await addressFor('http://a.test:443', dns('1.1.1.1'))).toBeNull();
  });

  it('keeps its ways out where code that an AI runs cannot look', () => {
    // `privatePlaces` closes /mnt wherever there is one.
    if (existsSync('/mnt')) expect(privatePlaces('/nowhere', {})).toContain('/mnt');
    expect(SOCKETS.startsWith('/mnt/')).toBe(true);
  });
});

describe('when it goes wrong', () => {
  it('says so after a time, and starts when it is asked again (E46)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    c = await startCloud({ times: { idleMs: 300, startMs: 5_000 } });
    const { ann } = c;
    await ann.signIn();
    await ann.computer((x) => x.state === 'asleep');
    c.steer('broken');
    const { chat } = await ann.ask('Hello');
    await ann.chat(chat.id, (x) => x.chat.status.computer === 'failed');
    expect((await ann.client().computer()).state).toBe('failed');
    // Not tried for ever by itself.
    const tries = () => c!.calls().filter((a) => a[0] === 'run' && a.includes('--detach')).length;
    const before = tries();
    await new Promise((r) => setTimeout(r, 800));
    expect(tries()).toBe(before);

    // Starts, but nobody in it answers.
    c.steer('broken', false);
    c.steer('hang');
    await ann.client().wakeComputer();
    await ann.chat(chat.id, (x) => x.chat.status.computer === 'starting');
    await ann.chat(chat.id, (x) => x.chat.status.computer === 'failed');
    c.steer('hang', false);
    await ann.client().wakeComputer();
    await ann.chat(chat.id, isDone);
  });

  it('repeats an answer that its computer did not live to finish (E46)', async () => {
    c = await startCloud({ times: { idleMs: 60_000 } });
    const { ann } = c;
    await ann.signIn();
    const { chat } = await ann.ask('SLOW');
    await ann.chat(chat.id, (x) => x.chat.status.state === 'working');
    await until('the stand-in has begun', () => read(join(c!.dir, 'volumes')).length && c);
    await new Promise((r) => setTimeout(r, 500));
    const row = c.db().get<{ id: string; uid: number }>('SELECT id, uid FROM computers')!;
    await c.provider.sleep({ ...row, folder: '' });
    // As two minutes later: the lease of the lost worker is over.
    c.db().run("UPDATE runs SET lease_expires_at = '2020-01-01T00:00:00.000Z'");
    await ann.chat(chat.id, isDone);
  });

  it('makes room on a full disk with worktrees of finished work, the oldest first (E46)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ycs-room-'));
    try {
      const repo = join(dir, 'repo');
      mkdirSync(repo);
      await git(['init', '-q', '-b', 'main'], repo);
      const by = ['-c', 'user.name=T', '-c', 'user.email=t@example.test'];
      await git([...by, 'commit', '-q', '--allow-empty', '-m', 'one'], repo);
      await allowRepository('shop', repo);
      const trees = join(dir, 'trees');
      for (const run of ['run_done', 'run_open', 'run_dirty'])
        await git(['worktree', 'add', '-q', '-b', run, join(trees, 'shop', run)], repo);
      writeFileSync(join(trees, 'shop', 'run_dirty', 'new.txt'), 'not saved');
      const getRun = (id: string) =>
        Promise.resolve({ status: id === 'run_open' ? 'running' : 'succeeded' } as never);
      expect(await makeRoom({ getRun }, trees, () => 2 ** 40)).toEqual([]);
      expect(await makeRoom({ getRun }, trees, () => 0)).toEqual([join(trees, 'shop', 'run_done')]);
      expect(readdirSync(join(trees, 'shop')).sort()).toEqual(['run_dirty', 'run_open']);
      expect(await git(['branch', '--list', 'run_done'], repo)).toContain('run_done');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a server without them (E49)', () => {
  it('says so, without an image and without the setting', async () => {
    c = await startCloud();
    c.steer('no-image');
    expect((await c.ann.client().computer()).available).toBe(false);
    await expect(c.ann.client().signInOnComputer()).rejects.toMatchObject({ status: 409 });
    const w = await startWorld({ managedRuns: 'on' });
    try {
      const ann = w.person('ann');
      const get = w.dashboard(w.org('acme', ann), ann);
      expect((await get('GET', '/computer')).data).toEqual({
        available: false,
        allowed: 'no',
        state: 'none',
        signIns: [],
      });
      expect((await get('POST', '/computer/sign-in', {})).status).toBe(409);
    } finally {
      await w.close();
    }
  });

  it('has them only by name, on a shared server with managed runs', () => {
    expect(loadConfig({}).computers).toBeUndefined();
    const on = { YCS_COMPUTER_IMAGE: 'agentycs-computer', YCS_AUTH: 'required' };
    expect(() => loadConfig(on)).toThrow(/YCS_MANAGED_RUNS=on/);
    expect(() => loadConfig({ YCS_COMPUTER_IMAGE: 'x' })).toThrow(/YCS_AUTH=required/);
    expect(() => loadConfig({ YCS_CLOUD_SIGN_IN: 'on' })).toThrow(/YCS_COMPUTER_IMAGE/);
    const all = { ...on, YCS_MANAGED_RUNS: 'on' };
    expect(loadConfig(all).computers).toMatchObject({ signInForAll: false });
    expect(loadConfig({ ...all, YCS_CLOUD_SIGN_IN: 'on' }).computers).toMatchObject({
      image: 'agentycs-computer',
      signInForAll: true,
    });
    expect(() => loadConfig({ ...all, YCS_COMPUTER_IMAGE: '--privileged' })).toThrow(/name of an/);
  });
});

describe('removing one (F25)', () => {
  it('asks first when a chat has changes that are only there (E50)', async () => {
    c = await startCloud();
    const { ann } = c;
    await ann.signIn();
    const { chat } = await ann.ask('Hello');
    await ann.chat(chat.id, isDone);
    c.db().run(
      `UPDATE runs SET doc = json_set(doc, '$.result.workspace', json('{"commit":"b","baseCommit":"a","changedFiles":[],"diffStat":"","scopeViolations":[]}'))`,
    );
    const no = await ann
      .client()
      .removeComputer()
      .catch((e: Error) => e);
    expect(no).toMatchObject({
      status: 409,
      details: { chats: [{ id: chat.id, title: 'Hello' }] },
    });
    expect((await ann.client().removeComputer(true)).state).toBe('none');
    expect(readdirSync(join(c.dir, 'volumes'))).toEqual([]);
    expect(c.db().all('SELECT * FROM computers')).toEqual([]);
    const { ais } = await ann.client().chatOptions(`human:${ann.me.id}`);
    expect(ais.filter((a) => a.answers)).toEqual([]);
    // Another one later is the same AI again.
    await ann.signIn();
    await ann.client().sendToChat(chat.id, { as: ann.me, text: 'Again' });
    await ann.chat(chat.id, (x) => isDone(x) && x.entries.length === 4);
  });

  it('happens by itself when its person leaves the organization, also in an answer', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    c = await startCloud();
    const { ben, ann } = c;
    await ben.signIn();
    const { chat } = await ben.ask('SLOW');
    await ben.chat(chat.id, (x) => x.chat.status.state === 'working');
    const { removeMember } = await import('../packages/storage/src');
    removeMember(c.db(), c.org, ben.me.id, new Date().toISOString());
    await until('it is gone', () => !c!.db().get('SELECT 1 FROM computers'));
    expect(readdirSync(join(c.dir, 'volumes'))).toEqual([]);
    expect((await ann.client().getChat(chat.id)).chat.status.state).toBe('stopped');
  });
});

describe('the image', () => {
  it('has no Codex: OpenAI does not allow it in hosted services', () => {
    const file = readFileSync(join(root, 'deploy/computer/Dockerfile'), 'utf8');
    const code = file.replace(/^#.*$/gm, '');
    expect(code).not.toMatch(/codex|openai/i);
    // What it installs from our own code brings none either.
    expect(readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')).not.toContain('@openai/');
    expect(readFileSync(join(root, 'packages/client/src/computer.ts'), 'utf8')).not.toMatch(
      /codex/i,
    );
  });

  it('is made of fixed versions, and of nothing private', () => {
    const file = readFileSync(join(root, 'deploy/computer/Dockerfile'), 'utf8');
    for (const [from] of file.matchAll(/^FROM .*$/gm)) expect(from).toMatch(/@sha256:[0-9a-f]{64}/);
    expect(file).toMatch(/@anthropic-ai\/claude-code@\d+\.\d+\.\d+/);
    const ignored = readFileSync(join(root, 'deploy/computer/Dockerfile.dockerignore'), 'utf8');
    expect(ignored.split('\n').filter((l) => l && !l.startsWith('#'))[0]).toBe('*');
  });

  it('gets Docker’s own filter with five calls more', () => {
    const rules = JSON.parse(readFileSync(join(root, 'deploy/computer/seccomp.json'), 'utf8')) as {
      defaultAction: string;
      syscalls: Array<{ names: string[]; action: string }>;
    };
    expect(rules.defaultAction).toBe('SCMP_ACT_ERRNO');
    expect(rules.syscalls.at(-1)!.names).toEqual([
      ...['clone', 'mount', 'pivot_root', 'umount2', 'unshare'],
    ]);
  });
});

describe('a repository on a cloud computer (F23)', () => {
  it('is cloned once, without old contents or inner repositories, and updated (E48)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ycs-clone-'));
    const g = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', ...args], {
        cwd,
        encoding: 'utf8',
      }).trim();
    try {
      const from = join(dir, 'from');
      mkdirSync(from);
      g(from, 'init', '-q', '-b', 'trunk');
      g(from, 'config', 'uploadpack.allowFilter', 'true');
      const commit = (text: string) => {
        writeFileSync(join(from, 'a.txt'), text);
        writeFileSync(join(from, '.gitmodules'), '[submodule "x"]\npath = x\nurl = ./nowhere\n');
        writeFileSync(join(from, 'big.bin'), 'version https://git-lfs.github.com/spec/v1\n');
        g(from, 'add', '-A');
        g(from, 'commit', '-q', '-m', text);
      };
      commit('old');
      commit('one');
      const token = 'ghs_not-a-real-token';
      const o = {
        name: 'shop',
        url: `file://${from}`,
        token,
        branch: 'trunk',
        root: join(dir, 'clones'),
      };
      await expect(cloneOrUpdate(o)).rejects.toThrow(/https/);
      const first = await cloneOrUpdate(o, 'file');
      expect(first.notes).toEqual(['Repositories inside this one were not fetched.']);
      expect(first.repository).toMatchObject({ baseBranch: 'trunk' });
      const at = first.repository.path;
      expect(readFileSync(join(at, 'a.txt'), 'utf8')).toBe('one');
      expect(readFileSync(join(at, 'big.bin'), 'utf8')).toMatch(/^version/);
      expect(g(at, 'rev-list', '--count', 'HEAD')).toBe('2');
      const missing = g(at, 'rev-list', '--objects', '--missing=print', 'HEAD').match(/^\?/gm);
      expect(missing).toHaveLength(1);

      commit('two');
      const second = await cloneOrUpdate(o, 'file');
      expect(second.notes).toEqual([]);
      expect(readFileSync(join(at, 'a.txt'), 'utf8')).toBe('two');
      expect(read(dir)).not.toContain(token);
      // It goes nowhere but over https, and with no key in the address.
      for (const url of [
        'https://x:y@example.test/a',
        'http://example.test/a',
        'ssh://example.test/a',
      ])
        await expect(cloneOrUpdate({ ...o, url })).rejects.toThrow(/https/);
      await expect(cloneOrUpdate({ ...o, branch: '--upload-pack=x' }, 'file')).rejects.toThrow(
        /branch/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
