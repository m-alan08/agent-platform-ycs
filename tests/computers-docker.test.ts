/**
 * Cloud computers (1.16.0) in real containers: that they are as closed as docker.ts says, and that a
 * chat is answered from one that was asleep. It runs where Docker and the image are, and is skipped
 * elsewhere:
 *
 *   docker build -f deploy/computer/Dockerfile -t agentycs-computer .
 *
 * `claude` is a stand-in in an image made from that one: nobody signs in and no provider is asked.
 */
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Cloud, answerOf, isDone, startCloud, until } from './setup/cloud';

const has =
  spawnSync('docker', ['image', 'inspect', 'agentycs-computer'], {
    stdio: 'ignore',
    timeout: 10_000,
  }).status === 0;
const IMAGE = 'agentycs-computer-test';
const nameOf = (id: string) => `agentycs-${id.slice(4).toLowerCase()}`;

describe.skipIf(!has)('in a real container', () => {
  let c: Cloud;
  let ann: string;
  let ben: string;
  /** A program in a person's computer, as that computer's own user. */
  // Not waited for in one piece: the server that answers it is in this very process.
  const inside = (name: string, ...args: string[]) =>
    new Promise<{ ok: boolean; text: string }>((done) => {
      execFile('docker', ['exec', name, ...args], { timeout: 60_000 }, (e, out, err) =>
        done({ ok: !e, text: out + err }),
      );
    });
  const sh = (name: string, script: string) => inside(name, 'sh', '-c', script);

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ycs-image-'));
    copyFileSync(join(import.meta.dirname, 'setup/fake-claude-cli.mjs'), join(dir, 'claude.mjs'));
    writeFileSync(
      join(dir, 'Dockerfile'),
      `FROM agentycs-computer
RUN rm -r /usr/local/bin/claude /opt/claude
COPY --chmod=755 claude.mjs /usr/local/bin/claude.mjs
RUN ln -s claude.mjs /usr/local/bin/claude
`,
    );
    execFileSync('docker', ['build', '--quiet', '--network', 'none', '--tag', IMAGE, dir]);
    rmSync(dir, { recursive: true, force: true });
    c = await startCloud({ image: IMAGE });
    await Promise.all([c.ann.signIn(), c.ben.signIn()]);
    const id = (who: string) =>
      nameOf(
        c.db().get<{ id: string }>('SELECT id FROM computers WHERE developer_id = ?', who)!.id,
      );
    ann = id(c.ann.me.id);
    ben = id(c.ben.me.id);
  }, 240_000);
  afterAll(async () => {
    await c?.close();
    if (has) spawnSync('docker', ['image', 'rm', '--force', IMAGE], { stdio: 'ignore' });
  }, 60_000);

  it('reaches no other person, no server and no metadata address (E45)', async () => {
    const own = (await sh(ann, 'id -u; cat ~/.claude/.credentials.json')).text;
    const uid = own.split('\n')[0]!;
    expect(own).toContain(`LOGIN-OF-${uid}`);
    expect((await sh(ben, 'id -u')).text.trim()).not.toBe(uid);
    // Nothing but its own disk: no other login, no database, no Docker.
    const files = (await sh(ann, 'cat /proc/mounts; ls -d /var/run/docker.sock /run/docker.sock'))
      .text;
    expect(files).not.toContain(ben);
    expect(files).not.toContain('test.sqlite');
    expect(files).toMatch(/cannot access '\/run\/docker.sock'/);
    expect(
      (await sh(ann, 'grep -rl LOGIN-OF /home /tmp /mnt 2>/dev/null | wc -l')).text.trim(),
    ).toBe('1');
    expect((await sh(ann, 'env')).text).not.toMatch(/TOKEN|SECRET|KEY|ycs_/i);

    // A server on this machine, on every address it has.
    const here = createServer((_, res) => res.end('host'));
    await new Promise<void>((r) => here.listen(0, '0.0.0.0', r));
    const { port } = here.address() as AddressInfo;
    try {
      const get = async (url: string, proxy = false) =>
        (
          await inside(
            ann,
            'node',
            '-e',
            proxy
              ? `const r=require('http').request({port:4318,method:'CONNECT',path:'${url}'});
               r.on('connect',(x)=>{console.log(x.statusCode);process.exit(0)}).on('error',(e)=>{console.log(e.code);process.exit(1)}).end()`
              : `fetch('${url}',{signal:AbortSignal.timeout(3000)}).then(async(r)=>console.log('GOT',await r.text()),(e)=>console.log('NO',e.cause?.code??e.name))`,
          )
        ).text;
      expect((await sh(ann, 'tail -n +3 /proc/net/dev')).text.trim()).toMatch(/^lo:[^\n]*$/);
      for (const url of [
        `http://127.0.0.1:${port}/`,
        `http://172.17.0.1:${port}/`,
        'http://169.254.169.254/latest/meta-data/',
        'http://1.1.1.1/',
      ])
        expect(await get(url), url).toMatch(/^NO/);
      for (const to of ['169.254.169.254:443', '127.0.0.1:443', 'localhost:443', '10.0.0.1:443'])
        expect(await get(to, true), to).toMatch(/^403/);
      // The way to the server is there, and it knows who comes.
      expect(await get('http://127.0.0.1:4317/v1/health')).toMatch(/^GOT .*"ok":true/);
      expect(await get('http://127.0.0.1:4317/v1/computer')).toMatch(/unauthorized/);
    } finally {
      here.close();
    }
  });

  it('has no rights to widen what it may do', async () => {
    const { text } = await sh(ann, 'cat /proc/self/status');
    expect(text).toMatch(/CapEff:\s+0{16}/);
    expect(text).toMatch(/CapBnd:\s+0{16}/);
    expect(text).toMatch(/NoNewPrivs:\s+1/);
    expect(text).toMatch(/Seccomp:\s+2/);
    for (const no of [
      'touch /app/x',
      'touch /etc/x',
      'touch /mnt/agentycs/x',
      'echo 1 > /proc/sys/kernel/panic',
      'echo b > /proc/sysrq-trigger',
      'mount -t tmpfs none /tmp',
      'cat /etc/shadow',
      'kill -0 1 && nsenter -t 1 -m true',
    ])
      expect((await sh(ann, no)).ok, no).toBe(false);
    const limits = JSON.parse(
      execFileSync('docker', ['inspect', '--format', '{{json .HostConfig}}', ann], {
        encoding: 'utf8',
      }),
    ) as Record<string, unknown>;
    expect(limits).toMatchObject({
      Privileged: false,
      NetworkMode: 'none',
      Memory: 2 * 1024 ** 3,
      NanoCpus: 1e9,
      PidsLimit: 512,
      ReadonlyRootfs: true,
    });
  });

  it('locks in the code of an AI: no network, no login, no way out (U4)', async () => {
    const { chat } = await c.ann.ask('Hello');
    const text = answerOf(await c.ann.chat(chat.id, isDone))!;
    // Where the lock does not hold, there is no code. Both are right; which one is said here.
    const locked = text.includes('with Bash: true');
    console.log(`code on a computer here: ${locked ? 'locked in' : 'off'}`);
    const opts = execFileSync(
      'docker',
      ['inspect', '--format', '{{json .HostConfig.SecurityOpt}}', ann],
      { encoding: 'utf8' },
    );
    expect(opts.includes('seccomp')).toBe(locked);
    if (!locked) return;
    // The same lock as Claude Code makes: closed folders are covered.
    const lock =
      'bwrap --ro-bind / / --dev /dev --unshare-net --unshare-pid --proc /proc ' +
      '--tmpfs /home/person --tmpfs /mnt -- ';
    expect((await sh(ann, `${lock} ls -A /home/person /mnt`)).text.trim()).toBe(
      '/home/person:\n\n/mnt:',
    );
    const out = await sh(
      ann,
      `${lock} node -e "fetch('http://127.0.0.1:4317/v1/health').then(()=>console.log('GOT'),()=>console.log('NO'))"`,
    );
    expect(out.text.trim()).toBe('NO');
  });

  it('answers from a computer that was asleep, within ten seconds (N1)', async () => {
    const { chat } = await c.ann.ask('One');
    await c.ann.chat(chat.id, isDone);
    const row = c
      .db()
      .get<{ id: string; uid: number }>(
        'SELECT id, uid FROM computers WHERE developer_id = ?',
        c.ann.me.id,
      )!;
    await c.provider.sleep({ ...row, folder: '' });
    await until('the server sees that it sleeps', async () =>
      (await c.ann.client().computer()).state === 'asleep' ? true : null,
    );
    expect(await c.provider.status({ ...row, folder: '' })).toBe('asleep');
    const began = Date.now();
    await c.ann.client().sendToChat(chat.id, { as: c.ann.me, text: 'Two' });
    await c.ann.chat(chat.id, (x) => isDone(x) && x.entries.length === 4);
    const ms = Date.now() - began;
    console.log(`from asleep to answered: ${ms} ms`);
    expect(ms).toBeLessThan(10_000);
    // Its login was on its disk all the time.
    expect((await sh(ann, 'cat ~/.claude/.credentials.json')).text).toContain('LOGIN-OF');
  });

  it('is gone with everything on it when its person removes it (F25)', async () => {
    await c.ben.client().removeComputer(true);
    const left = execFileSync('docker', ['volume', 'ls', '--quiet'], { encoding: 'utf8' });
    expect(left).not.toContain(ben);
    expect(left).toContain(ann);
    expect((await inside(ben, 'true')).ok).toBe(false);
  });

  it('leaves nothing of a login with the server (N2)', () => {
    for (const f of ['test.sqlite', 'test.sqlite-wal']) {
      const text = readFileSync(join(c.dir, f), 'latin1');
      expect(text).not.toContain('LOGIN-OF');
      expect(text).not.toContain('good-code');
    }
    const logs = execFileSync('docker', ['logs', ann], { encoding: 'utf8' });
    expect(logs).not.toMatch(/LOGIN-OF|good-code|ycs_/);
  });
});
