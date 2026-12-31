/**
 * The event stream under readers that misbehave, over real HTTP: one that stops reading, one whose
 * key ends while it is stalled. Neither may cost the other people on the server anything.
 */
import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addMember, createWorkspace, issueCredential } from '@ycs/storage';
import { newId } from '@ycs/protocol';
import { EventBus } from '../src/bus';
import { startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
const sockets: net.Socket[] = [];
afterEach(async () => {
  for (const c of sockets.splice(0)) c.destroy();
  await s?.close().catch(() => {});
  s?.cleanup();
  vi.useRealTimers();
});
const now = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: () => boolean) => {
  for (let i = 0; i < 400 && !what(); i++) await sleep(5);
  expect(what()).toBe(true);
};

async function world() {
  s = await startServer(undefined, undefined, { auth: 'required', managedRuns: 'on' });
  const db = s.app.db;
  const ws = db.tx(() => createWorkspace(db, 'acme', 'Acme', now()));
  const key = (id: string) => {
    const { token } = issueCredential(db, {
      kind: 'human',
      workspaceId: ws.id,
      developerId: id,
      label: 't',
      nowIso: now(),
    });
    return {
      id,
      call: <T = { id: string }>(m: string, p: string, b?: unknown) =>
        s.call<T>(m, p, b, { Authorization: `Bearer ${token}` }),
    };
  };
  const member = (handle: string, role: 'owner' | 'member') => {
    const id = newId('developer');
    db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      id,
      handle,
      JSON.stringify({ schemaVersion: 1, id, handle, displayName: handle, createdAt: now() }),
    );
    addMember(db, ws.id, id, role, now());
    return key(id);
  };
  const alan = member('alan', 'owner');
  const project = (await alan.call('POST', '/projects', { slug: 'core', name: 'core' })).data.id;
  return { ws, alan, member, key, project };
}
type Person = Awaited<ReturnType<typeof world>>['alan'];

/** A reader on a plain socket. One that does not read never takes a byte off the wire. */
async function open(who: Person, read: boolean) {
  const before = s.app.bus.size;
  const { ticket } = (await who.call<{ ticket: string }>('POST', '/stream/ticket', {})).data;
  const c = net.connect(Number(new URL(s.url).port), '127.0.0.1');
  sockets.push(c);
  const seen = { text: '', closed: false };
  if (read) c.on('data', (d: Buffer) => (seen.text += d.toString('utf8')));
  else c.pause();
  c.on('close', () => (seen.closed = true));
  c.on('error', () => {});
  c.write(`GET /v1/stream?ticket=${ticket} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`);
  await until(() => s.app.bus.size === before + 1);
  return Object.assign(c, { seen });
}

/** The server's end of every connection, to see what it still holds for a reader. */
function serverEnds() {
  const ends: net.Socket[] = [];
  s.app.server.on('connection', (c) => ends.push(c));
  return (client: net.Socket) => ends.find((c) => c.remotePort === client.localPort)!;
}

/**
 * Sends events until the wire is full and the server has to hold the next one itself. The system
 * makes room as it goes, so full means: still held after a while.
 */
async function stall(end: net.Socket, project: string) {
  const text = 'x'.repeat(64 * 1024);
  for (let i = 0, held = 0; i < 2000 && held < 5; i++) {
    if (end.writableLength === 0) {
      held = 0;
      for (let n = 0; n < 8 && end.writableLength === 0; n++)
        s.app.bus.emit('chat.parts', project, 'cht_x', { text });
    } else held++;
    await sleep(20);
  }
  expect(end.writableLength).toBeGreaterThan(0);
}

/** What would have ended the process, caught here instead of by the test runner. */
function uncaught() {
  const theirs = process.listeners('uncaughtException');
  process.removeAllListeners('uncaughtException');
  const got: string[] = [];
  process.on('uncaughtException', (e: NodeJS.ErrnoException) => got.push(e.code ?? e.message));
  return {
    got,
    restore: () => {
      process.removeAllListeners('uncaughtException');
      for (const l of theirs) process.on('uncaughtException', l);
    },
  };
}

describe('event stream: a reader that has stopped reading', () => {
  it('does not end the process when its key is revoked', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const w = await world();
    const endOf = serverEnds();
    const base = s.app.bus.size;
    const mal = w.member('mal', 'member');
    const again = w.key(mal.id);
    expect((await w.alan.call('POST', '/projects/core/access', { developer: 'mal' })).status).toBe(
      200,
    );
    const c = await open(mal, false);
    await stall(endOf(c), w.project);
    const own = (await mal.call<{ credentialId: string }>('GET', '/me')).data.credentialId;
    expect((await mal.call('POST', `/auth/credentials/${own}/revoke`, {})).status).toBe(200);
    const fatal = uncaught();
    try {
      vi.advanceTimersByTime(15_000); // the check that ends a stream whose key is gone
      // The next thing that happens in their project, by anybody.
      const made = await again.call('POST', '/tasks', {
        project: 'core',
        title: 't',
        as: { kind: 'human', id: mal.id },
      });
      await sleep(50);
      expect(fatal.got).toEqual([]);
      expect(made.status).toBe(201);
      expect(s.app.bus.size).toBe(base);
    } finally {
      fatal.restore();
    }
  });
});

describe('event stream: what the server holds for a reader', () => {
  it('lets go of a reader that is more than about 1 MB behind, and of nobody else', async () => {
    const w = await world();
    const endOf = serverEnds();
    const base = s.app.bus.size;
    const slow = await open(w.alan, false);
    const well = await open(w.alan, true);
    const end = endOf(slow);
    const text = 'x'.repeat(64 * 1024);
    let most = 0;
    // 64 MB, far more than the system takes for a reader that takes nothing.
    for (let i = 0; i < 1000 && !end.destroyed; i++) {
      s.app.bus.emit('chat.parts', w.project, 'cht_x', { text });
      most = Math.max(most, end.writableLength);
      if (i % 8 === 7) await sleep(1);
    }
    expect(end.destroyed).toBe(true);
    expect(most).toBeLessThan(1.5 * 1024 * 1024);
    expect(s.app.bus.size).toBe(base + 1);
    // The reader that reads is still there and hears the next event.
    s.app.bus.emit('task.updated', w.project, 'tsk_after');
    await until(() => well.seen.text.includes('tsk_after'));
    expect(well.seen.closed).toBe(false);
  });

  it('keeps a reader that is behind, and leaves out answers in progress for it (1.26.0)', async () => {
    const w = await world();
    const endOf = serverEnds();
    const slow = await open(w.alan, false);
    const end = endOf(slow);
    const text = 'x'.repeat(64 * 1024);
    let most = 0;
    // Each is the whole answer so far: the next one makes up for any that was left out.
    for (let i = 0; i < 1000; i++) {
      s.app.bus.emit('chat.live', w.project, 'cht_x', { text });
      most = Math.max(most, end.writableLength);
      if (i % 8 === 7) await sleep(1);
    }
    expect(end.destroyed).toBe(false);
    expect(most).toBeLessThan(512 * 1024);
  });
});

describe('event bus', () => {
  it('a listener that throws does not keep an event from the others', () => {
    const bus = new EventBus();
    const heard: string[] = [];
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    bus.subscribe(() => {
      throw new Error('broken reader');
    });
    bus.subscribe((e) => heard.push(e.type));
    expect(() => bus.emit('task.updated', null, null)).not.toThrow();
    expect(heard).toEqual(['task.updated']);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
