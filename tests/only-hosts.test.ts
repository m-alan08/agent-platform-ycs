/** (1.17.0) The one connection that a locked program is left with, and that there is no other. */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { type Server, createServer, request } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  OnlyHosts,
  type OnlyHostsOptions,
  canLockIn,
  isOutside,
  isPublic,
  lockedIn,
  seatbeltProfile,
} from '../packages/client/src/runtime';

const ends: Array<() => unknown> = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
});
const listen = async (s: Server) => {
  await new Promise<void>((done) => s.listen(0, '127.0.0.1', done));
  ends.push(() => (s.closeAllConnections(), s.close()));
  return (s.address() as AddressInfo).port;
};
let site: number;
beforeEach(async () => {
  site = await listen(createServer((_, res) => res.end('the page')));
});

/** Its names are all of the internet, and lead to the page above. */
function only(o: OnlyHostsOptions = {}) {
  const went: string[] = [];
  const net = new OnlyHosts({
    lookup: async () => ['93.184.215.14'],
    connect: (address, port) => (went.push(`${address}:${port}`), connect(site, '127.0.0.1')),
    ...o,
  });
  ends.push(() => net.close());
  return { net, went };
}

/** The status of a CONNECT, and what the page says through it. */
const through = (proxy: string, to: string) =>
  new Promise<string>((resolve, reject) => {
    const { port, username, password } = new URL(proxy);
    const auth = Buffer.from(`${username}:${password}`).toString('base64');
    const headers = { 'proxy-authorization': `Basic ${auth}` };
    request({ host: '127.0.0.1', port, method: 'CONNECT', path: to, headers })
      .on('connect', (res, socket) => {
        if (res.statusCode !== 200) return (socket.destroy(), resolve(String(res.statusCode)));
        let said = '';
        socket.on('data', (d) => (said += String(d))).on('close', () => resolve(said.slice(-8)));
        socket.write('GET / HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n');
      })
      .on('error', reject)
      .end();
  });

describe('what is let through', () => {
  it('is only what is allowed, by the key of the program', async () => {
    const { net, went } = only();
    const a = await net.for((host, port) => host === 'maker.example' && port === 443);
    const b = await net.for(() => false);
    expect(await through(a.env.HTTPS_PROXY, 'maker.example:443')).toBe('the page');
    expect(await through(a.env.HTTPS_PROXY, 'MAKER.example.:443')).toBe('the page');
    for (const to of ['maker.example:80', 'other.example:443', 'maker.example', '[::1]:443', ':1'])
      expect(await through(a.env.HTTPS_PROXY, to), to).toBe('403');
    expect(await through(b.env.HTTPS_PROXY, 'maker.example:443')).toBe('403');
    expect(await through(`http://ycs:x@127.0.0.1:${a.port}`, 'maker.example:443')).toBe('407');
    a.end();
    expect(await through(a.env.HTTPS_PROXY, 'maker.example:443')).toBe('407');
    expect(went).toEqual(['93.184.215.14:443', '93.184.215.14:443']);
    // Plain http, and without a key.
    const r = await fetch(`http://127.0.0.1:${a.port}/`);
    expect(r.status).toBe(403);
  });

  it('is nothing of this computer or its network, whatever a name leads to', async () => {
    const no = ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254'];
    no.push('100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1');
    no.push('fd00::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '64:ff9b::7f00:1', '2002:7f00:1::');
    no.push('ff02::1', '2001:db8::1', 'localhost', '');
    for (const a of no) expect(isPublic(a), a).toBe(false);
    for (const a of ['8.8.8.8', '172.32.0.1', '2606:4700::1111']) expect(isPublic(a), a).toBe(true);
    // Of several, only those outside are tried.
    const { net, went } = only({ lookup: async () => ['127.0.0.1', '93.184.215.14'] });
    const { env } = await net.for(() => true);
    expect(await through(env.HTTPS_PROXY, 'both.example:443')).toBe('the page');
    expect(went.splice(0)).toHaveLength(1);
    const to = (list: string[]) => async () => list;
    expect(await isOutside('http://both.example/', undefined, to(['8.8.8.8', '1.1.1.1']))).toBe(
      true,
    );
    expect(await isOutside('http://both.example/', undefined, to(['8.8.8.8', '10.0.0.1']))).toBe(
      false,
    );
    expect(await isOutside('http://router.example/', undefined, to(['192.168.1.1']))).toBe(false);
    for (const h of ['192.168.1.1', '169.254.169.254', '[::1]', '127.0.0.1', 'not an address'])
      expect(await isOutside(`http://${h}/`), h).toBe(false);
    const real = new OnlyHosts();
    ends.push(() => real.close());
    const r = await real.for(() => true);
    for (const h of ['127.0.0.1', 'localhost', '[::1]', '[::ffff:127.0.0.1]', '2130706433'])
      expect(await through(r.env.HTTPS_PROXY, `${h}:${site}`), h).toMatch(/^(403|502)$/);
    expect(went).toEqual([]);
  });

  it('goes through the person’s own proxy, which gets the name', async () => {
    const asked: unknown[] = [];
    const own = createServer();
    own.on('connect', (req, socket) => {
      asked.push([req.url, req.headers['proxy-authorization']]);
      if (req.url === 'shut.example:443') return socket.end('HTTP/1.1 407 no\r\n\r\n');
      socket.write('HTTP/1.1 200 ok\r\n\r\n');
      const s = connect(site, '127.0.0.1');
      s.pipe(socket).pipe(s);
    });
    const upstream = `http://ann:p%40ss@127.0.0.1:${await listen(own)}`;
    const unknown = async () => Promise.reject(new Error('ENOTFOUND'));
    const { env } = await only({ upstream, lookup: unknown }).net.for(() => true);
    expect(await through(env.HTTPS_PROXY, 'maker.example:443')).toBe('the page');
    expect(await through(env.HTTPS_PROXY, 'shut.example:443')).toBe('502');
    expect(await through(env.HTTPS_PROXY, 'intranet:443')).toBe('502');
    expect(await through(env.HTTPS_PROXY, 'printer.local:443')).toBe('502');
    const auth = `Basic ${Buffer.from('ann:p@ss').toString('base64')}`;
    expect(asked).toEqual([
      ['maker.example:443', auth],
      ['shut.example:443', auth],
    ]);
    const inside = await only({ upstream, lookup: async () => ['10.0.0.1'] }).net.for(() => true);
    expect(await through(inside.env.HTTPS_PROXY, 'inside.example:443')).toBe('403');
  });
});

const locks = process.platform === 'linux' && (await canLockIn());
describe('the lock around it', () => {
  const lock = { program: process.execPath, read: [], write: [], keep: [], hide: [] };
  it('leaves a Mac’s program these ports and nothing else', () => {
    const rules = seatbeltProfile({ ...lock, only: { ports: [4001, 4002], doors: '/x' } }).split(
      '\n',
    );
    const at = rules.indexOf('(deny network*)');
    expect(rules.slice(at, at + 3)).toEqual([
      '(deny network*)',
      '(allow network-outbound (remote ip "localhost:4001"))',
      '(allow network-outbound (remote ip "localhost:4002"))',
    ]);
  });

  it.skipIf(!locks || process.execPath.startsWith(homedir()))(
    'has no way out on Linux but the doors',
    async () => {
      const root = mkdtempSync(join(realpathSync(tmpdir()), 'ycs-only-'));
      ends.push(() => rmSync(root, { recursive: true, force: true }));
      mkdirSync(join(root, 'run'));
      const other = await listen(createServer((_, res) => res.end('never')));
      const { net } = only();
      const { port, env } = await net.for((h) => h === 'maker.example');
      const ports = [port, site];
      writeFileSync(
        join(root, 'run', 'try.cjs'),
        `const get = (p) => fetch('http://127.0.0.1:' + p).then((r) => r.status, () => 'none');
         Promise.all([${port}, ${site}, ${other}].map(get)).then((all) => {
           console.log(JSON.stringify([all, process.argv[2]])); process.exit(7); });`,
      );
      const { bin, args } = lockedIn(
        [join(root, 'run', 'try.cjs'), 'an argument'],
        {
          ...lock,
          read: [join(root, 'run')],
          alone: true,
          only: { ports, doors: await net.doorsTo(ports) },
        },
        join(root, 'run'),
      )!;
      const [code, out] = await new Promise<[unknown, string]>((done) =>
        execFile(bin, args, { env: { ...process.env, ...env } }, (e, stdout) =>
          done([e?.code, stdout]),
        ),
      );
      expect(JSON.parse(out)).toEqual([[403, 200, 'none'], 'an argument']);
      expect(code).toBe(7);
    },
  );
});
