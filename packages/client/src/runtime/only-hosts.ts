/**
 * (1.17.0) The internet of a locked program (locked-program.ts) whose maker can make it load any
 * address, without asking and whatever its own rules say. The lock leaves it one connection: to this
 * proxy of the worker, which lets through only what it is told to, and nothing on this computer or
 * in its network. A key per program says whose rules count.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { type IncomingMessage, type Server, createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import {
  type AddressInfo,
  BlockList,
  type Server as NetServer,
  type Socket,
  connect,
  createServer as createNetServer,
  isIP,
} from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { BRIDGE } from './locked-program';

const NOT_PUBLIC = new BlockList();
for (const [net, bits] of [
  ...([
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
  ] as const),
  ...([
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
  ] as const),
  ...([
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
  ] as const),
  ...([
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 3],
  ] as const),
] as const)
  NOT_PUBLIC.addSubnet(net, bits, 'ipv4');
// Those that carry an IPv4 address, and the one for examples.
for (const [net, bits] of [
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
] as const)
  NOT_PUBLIC.addSubnet(net, bits, 'ipv6');
const PUBLIC_6 = new BlockList();
PUBLIC_6.addSubnet('2000::', 3, 'ipv6');

/** Whether an address is out in the internet. Any doubt is a no, so an IPv4 one written as IPv6 is. */
export function isPublic(address: string): boolean {
  const v = isIP(address);
  if (v === 4) return !NOT_PUBLIC.check(address, 'ipv4');
  return v === 6 && PUBLIC_6.check(address, 'ipv6') && !NOT_PUBLIC.check(address, 'ipv6');
}

type Lookup = (host: string) => Promise<string[]>;
const addressesOf: Lookup = async (h) => (await dnsLookup(h, { all: true })).map((a) => a.address);

/** Its addresses, and those of them out in the internet. Null: this computer does not know the name, but its proxy may. */
async function whereTo(host: string, upstream?: string, lookup = addressesOf) {
  const all = await lookup(host).catch((e: unknown) => {
    // Behind a company's proxy often only that one knows the names of the internet.
    if (upstream && /\.[a-z][a-z0-9-]*$/.test(host) && !/\.(local|localhost|internal)$/.test(host))
      return null;
    throw e;
  });
  return all && { all, outside: all.filter(isPublic) };
}

/**
 * Whether a page is out in the internet, and not on this computer or in its network. Who opens it asks
 * for its addresses anew and takes any, so one that is not is enough for a no.
 */
export const isOutside = (address: string, upstream?: string, lookup?: Lookup): Promise<boolean> =>
  Promise.resolve()
    .then(() => new URL(address).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, ''))
    .then((host) => whereTo(host, upstream, lookup))
    .then((a) => !a || (a.all.length > 0 && a.outside.length === a.all.length))
    .catch(() => false);

export type Allow = (host: string, port: number) => boolean;
interface Caller {
  allow: Allow;
  key: Buffer;
  open: Set<Duplex>;
}

export interface OnlyHostsOptions {
  /** The person's own proxy. */
  upstream?: string | undefined;
  /** Tests. */
  lookup?: Lookup;
  connect?: (address: string, port: number) => Socket;
}

class Refused extends Error {}

/** Both ways, and neither end outlives the other. */
function joined(a: Duplex, b: Duplex) {
  for (const [x, y] of [
    [a, b],
    [b, a],
  ] as const) {
    x.on('error', () => y.destroy());
    // At a proper end `pipe` ends the other, once that has got everything.
    x.on('close', () => x.readableEnded || y.destroy());
    x.pipe(y);
  }
}

export class OnlyHosts {
  private server: Promise<Server> | undefined;
  private callers = new Set<Caller>();
  private dir: string | undefined;
  private doors = new Map<number, Promise<NetServer>>();
  constructor(private o: OnlyHostsOptions = {}) {}

  async for(allow: Allow) {
    this.server ??= new Promise((resolve, reject) => {
      // Not for plain http: nothing that we start needs it.
      const s = createServer((_, res) => res.writeHead(403).end());
      s.on('connect', (req, socket) => void this.handle(req, socket));
      s.once('error', reject);
      s.listen(0, '127.0.0.1', () => resolve(s));
      s.unref();
    });
    const { port } = (await this.server).address() as AddressInfo;
    const secret = randomBytes(32).toString('hex');
    const key = Buffer.from(`Basic ${Buffer.from(`ycs:${secret}`).toString('base64')}`);
    const caller: Caller = { allow, key, open: new Set() };
    this.callers.add(caller);
    const url = `http://ycs:${secret}@127.0.0.1:${port}`;
    const [none, here] = ['', '127.0.0.1,localhost'];
    return {
      port,
      env: {
        ...{ HTTPS_PROXY: url, https_proxy: url, NO_PROXY: here, no_proxy: here },
        ...{ HTTP_PROXY: none, http_proxy: none, ALL_PROXY: none, all_proxy: none },
      },
      end: () => {
        this.callers.delete(caller);
        for (const s of caller.open) s.destroy();
      },
    };
  }

  /** A folder with a socket to each of these ports, for a lock without a network. */
  async doorsTo(ports: number[]): Promise<string> {
    if (!this.dir) {
      this.dir = mkdtempSync(join(tmpdir(), 'ycs-net-'));
      writeFileSync(join(this.dir, 'bridge.cjs'), BRIDGE);
    }
    const { dir } = this;
    for (const port of ports)
      if (!this.doors.has(port))
        this.doors.set(
          port,
          new Promise((resolve, reject) => {
            const s = createNetServer((c) => joined(c, connect(port, '127.0.0.1')));
            s.once('error', reject);
            s.listen(join(dir, `${port}.sock`), () => resolve(s));
            s.unref();
          }),
        );
    await Promise.all(ports.map((p) => this.doors.get(p)));
    return dir;
  }

  async close(): Promise<void> {
    const servers = [this.server, ...this.doors.values()];
    this.server = undefined;
    this.doors.clear();
    for (const c of this.callers) for (const s of c.open) s.destroy();
    this.callers.clear();
    for (const s of servers) (await s?.catch(() => undefined))?.close();
    if (this.dir) rmSync(this.dir, { recursive: true, force: true });
    this.dir = undefined;
  }

  private async handle(req: IncomingMessage, socket: Duplex) {
    socket.on('error', () => socket.destroy());
    const no = (status: string) => socket.end(`HTTP/1.1 ${status}\r\ncontent-length: 0\r\n\r\n`);
    const given = Buffer.from(req.headers['proxy-authorization'] ?? '');
    const caller = [...this.callers].find(
      (c) => c.key.length === given.length && timingSafeEqual(c.key, given),
    );
    if (!caller) return no('407 Proxy Authentication Required');
    const [, six, name, at] = /^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/.exec(req.url ?? '') ?? [];
    const host = (six ?? name ?? '').toLowerCase().replace(/\.$/, '');
    const port = Number(at);
    if (!host || !caller.allow(host, port)) return no('403 Forbidden');
    caller.open.add(socket);
    socket.once('close', () => caller.open.delete(socket));
    try {
      const out = await this.reach(host, port);
      if (socket.destroyed) return void out.destroy();
      socket.write('HTTP/1.1 200 Connection established\r\n\r\n');
      joined(socket, out);
    } catch (e) {
      no(e instanceof Refused ? '403 Forbidden' : '502 Bad Gateway');
    }
  }

  private async reach(host: string, port: number): Promise<Duplex> {
    const { upstream } = this.o;
    const to = await whereTo(host, upstream, this.o.lookup);
    // The person's proxy takes any of them, we only those outside.
    if (to && (!to.outside.length || (upstream && to.outside.length < to.all.length)))
      throw new Refused();
    // It gets the name, as its own rules go by names.
    if (upstream)
      return this.through(upstream, isIP(host) === 6 ? `[${host}]:${port}` : `${host}:${port}`);
    let last: unknown;
    // The address that was looked at, not the name: that could lead elsewhere a moment later.
    for (const address of to!.outside)
      try {
        const s =
          this.o.connect?.(address, port) ?? connect({ host: address, port, timeout: 10_000 });
        await new Promise<void>((resolve, reject) => {
          s.once('connect', resolve);
          s.once('error', reject);
          s.once('timeout', () => s.destroy(new Error('timeout')));
        });
        s.setTimeout(0);
        return s;
      } catch (e) {
        last = e;
      }
    throw last;
  }

  private through(proxy: string, path: string): Promise<Duplex> {
    const p = new URL(proxy.includes('://') ? proxy : `http://${proxy}`);
    const { username, password } = p;
    const auth = `${decodeURIComponent(username)}:${decodeURIComponent(password)}`;
    return new Promise((resolve, reject) => {
      const req = (p.protocol === 'https:' ? httpsRequest : httpRequest)({
        host: p.hostname.replace(/^\[|\]$/g, ''),
        port: p.port || (p.protocol === 'https:' ? 443 : 80),
        ...{ method: 'CONNECT', path, agent: false, timeout: 20_000 },
        headers: {
          host: path,
          ...(username
            ? { 'proxy-authorization': `Basic ${Buffer.from(auth).toString('base64')}` }
            : {}),
        },
      });
      req.once('connect', (res, s, head) => {
        s.setTimeout(0);
        if (res.statusCode !== 200) {
          s.destroy();
          return reject(new Error(`the proxy said ${res.statusCode}`));
        }
        if (head.length) s.unshift(head);
        resolve(s);
      });
      req.once('timeout', () => req.destroy(new Error('timeout')));
      req.once('error', reject);
      req.end();
    });
  }
}
