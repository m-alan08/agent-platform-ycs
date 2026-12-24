/**
 * The ways out of a cloud computer (1.16.0). The computer has no network at all, so it reaches no
 * other computer, nothing on this machine and no metadata address, whatever runs in it. It has two
 * sockets in a folder of its own:
 *
 * - `server.sock` is this server's own HTTP, for its worker.
 * - `web.sock` is a proxy to public addresses on port 443. It passes encrypted connections on and
 *   sees host names only: a login or a chat with a provider is not readable here.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import { type Server as HttpServer, createServer as createHttpServer } from 'node:http';
import { BlockList, type Server, type Socket, connect, createServer, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';

const CLOSED = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // where clouds keep a machine's own keys
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  CLOSED.addSubnet(net, bits, 'ipv4');
const OPEN6 = new BlockList();
OPEN6.addSubnet('2000::', 3, 'ipv6'); // everything public is in here
// Of those, the ones that carry another address inside, or lead nowhere.
const CLOSED6 = new BlockList();
for (const [net, bits] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const)
  CLOSED6.addSubnet(net, bits, 'ipv6');

/** A public address on the internet, and not one of this machine's own. */
export function isPublic(address: string, own = networkInterfaces()): boolean {
  const kind = isIP(address);
  if (!kind) return false;
  if (kind === 4 ? CLOSED.check(address, 'ipv4') : !OPEN6.check(address, 'ipv6')) return false;
  if (kind === 6 && CLOSED6.check(address, 'ipv6')) return false;
  const mine = new BlockList();
  for (const a of Object.values(own).flatMap((x) => x ?? []))
    mine.addAddress(a.address, a.family === 'IPv4' ? 'ipv4' : 'ipv6');
  return !mine.check(address, kind === 4 ? 'ipv4' : 'ipv6');
}

type Lookup = (host: string) => Promise<string[]>;
const resolveAll: Lookup = async (host) =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** Where a CONNECT may go, as an address: asking for the name again could give another one. */
export async function addressFor(target: string, lookup = resolveAll): Promise<string | null> {
  const m = /^([a-z0-9.-]{1,253}|\[[0-9a-f:]+\]):443$/i.exec(target);
  if (!m) return null;
  const host = m[1]!.replace(/^\[|\]$/g, '');
  const all = isIP(host) ? [host] : await lookup(host).catch(() => []);
  // One private address among them is enough to refuse: which one is used is not ours to say.
  return all.length && all.every((a) => isPublic(a)) ? all[0]! : null;
}

export interface GateOptions {
  folder: string;
  /** Who it is, where the server asks for a request's address. */
  name: string;
  server: HttpServer;
  /** Something in the computer spoke to the server. */
  onContact: () => void;
  lookup?: Lookup;
}

/** At once through each socket, so that one computer cannot use up what all of them need. */
const CONNECTIONS = 200;
const CONNECT_MS = 30_000;
/** A provider that thinks for long still says something now and then. */
const SILENT_MS = 15 * 60_000;

const listen = (s: Server | HttpServer, path: string) =>
  new Promise<void>((done, fail) => {
    // Linux cuts longer ones off or refuses them, and the message would not say why.
    if (Buffer.byteLength(path) > 100) return fail(new Error(`this path is too long: ${path}`));
    rmSync(path, { force: true });
    s.once('error', fail);
    s.listen(path, () => {
      // The computer's own user is a stranger here. Others on this machine cannot get to the folder.
      chmodSync(path, 0o666);
      done();
    });
  });

/** Holds a computer's two sockets open. Returns what closes them. */
export async function openGate(o: GateOptions): Promise<() => void> {
  mkdirSync(o.folder, { recursive: true, mode: 0o755 });
  const live = new Set<Socket>();
  const keep = (s: Socket) => {
    live.add(s);
    s.once('close', () => live.delete(s));
    s.on('error', () => s.destroy());
  };
  const toServer = createServer((s) => {
    keep(s);
    // Its own address: one that guesses is not blocked together with everybody on this machine.
    Object.defineProperty(s, 'remoteAddress', { value: o.name });
    o.onContact();
    o.server.emit('connection', s);
  });
  const toWeb = createHttpServer((_, res) => {
    res.writeHead(405).end();
  });
  toWeb.on('connect', (req, here: Socket, head: Buffer) => {
    keep(here);
    void addressFor(req.url ?? '', o.lookup).then((address) => {
      if (here.destroyed) return;
      if (!address) return here.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      const there = connect({ host: address, port: 443 });
      keep(there);
      there.setTimeout(CONNECT_MS, () => there.destroy());
      there.once('connect', () => {
        there.setTimeout(SILENT_MS);
        here.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        there.write(head);
        here.pipe(there).pipe(here);
      });
      there.once('close', () => here.destroy());
      here.once('close', () => there.destroy());
    });
  });
  toServer.maxConnections = CONNECTIONS;
  toWeb.maxConnections = CONNECTIONS;
  const close = () => {
    for (const s of [toServer, toWeb]) s.close();
    for (const s of live) s.destroy();
    toWeb.closeAllConnections();
  };
  try {
    await listen(toServer, join(o.folder, 'server.sock'));
    await listen(toWeb, join(o.folder, 'web.sock'));
  } catch (e) {
    close();
    throw e;
  }
  return close;
}
