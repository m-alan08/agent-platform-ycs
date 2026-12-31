/**
 * A list that is asked for by a project's id checks that id like one asked for by its name: the
 * caller has the project, or the answer is the same as for a project that does not exist. Hiding the
 * rows afterwards is a second layer, not the only one.
 */
import { afterEach, expect, it } from 'vitest';
import {
  type Ctx,
  addMember,
  authenticate,
  createWorkspace,
  issueCredential,
  requestScope,
} from '@ycs/storage';
import { listDecisions } from '@ycs/memory';
import { newId } from '@ycs/protocol';
import { startServer } from './helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close().catch(() => {});
  s?.cleanup();
});
const now = () => new Date().toISOString();

async function world() {
  s = await startServer(undefined, undefined, { auth: 'required', managedRuns: 'on' });
  const db = s.app.db;
  const ws = db.tx(() => createWorkspace(db, 'acme', 'Acme', now()));
  const member = (handle: string, role: 'owner' | 'member') =>
    db.tx(() => {
      const id = newId('developer');
      db.run(
        'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
        id,
        handle,
        JSON.stringify({ schemaVersion: 1, id, handle, displayName: handle, createdAt: now() }),
      );
      addMember(db, ws.id, id, role, now());
      const { token } = issueCredential(db, {
        ...{ kind: 'human', workspaceId: ws.id, developerId: id, label: 't', nowIso: now() },
      });
      const call = <T = { id: string }>(m: string, p: string, b?: unknown) =>
        s.call<T>(m, p, b, { Authorization: `Bearer ${token}` });
      return { id, token, ref: { kind: 'human' as const, id }, call };
    });
  const alan = member('alan', 'owner');
  const adam = member('adam', 'member');
  for (const slug of ['core', 'lab']) await alan.call('POST', '/projects', { slug, name: slug });
  const all = (await alan.call<Array<{ id: string; slug: string }>>('GET', '/projects')).data;
  const ids = Object.fromEntries(all.map((p) => [p.slug, p.id]));
  await alan.call('POST', '/projects/core/access', { developer: 'adam' });
  const decided = await alan.call('POST', '/decisions', {
    ...{ project: 'lab', as: alan.ref, kind: 'architecture' },
    ...{ title: 'CANARY in the lab', body: 'Nobody outside knows.' },
  });
  expect(decided.status).toBe(201);
  return { db, alan, adam, core: ids.core!, lab: ids.lab! };
}

const LISTS = [
  ...['/decisions', '/coordination', '/conversations', '/objectives', '/overview', '/agents'],
  ...['/handoffs', '/evidence', '/reviews'],
];

it.each(LISTS)('%s by the id of a project the caller does not have is not found', async (path) => {
  const w = await world();
  for (const id of [w.lab, newId('project')]) {
    const r = await w.adam.call<unknown>('GET', `${path}?projectId=${id}`);
    expect(r.status, `${path} ${id}`).toBe(404);
    expect(JSON.stringify(r.data ?? null)).not.toContain('CANARY');
  }
  // By its name it was so already, and both answers are the same.
  expect((await w.adam.call('GET', `${path}?project=lab`)).status).toBe(404);
  // Who has the project gets the list, by id as by name.
  expect((await w.alan.call('GET', `${path}?projectId=${w.lab}`)).status).toBe(200);
  expect((await w.adam.call('GET', `${path}?projectId=${w.core}`)).status).toBe(200);
});

it('what was decided is read only from projects the caller has, also without the route', async () => {
  const w = await world();
  const ctx = { db: w.db } as Ctx;
  const as = (token: string) =>
    requestScope.run(authenticate(w.db, token, now()), () =>
      listDecisions(ctx, { projectId: w.lab }),
    );
  expect(as(w.alan.token).map((d) => d.title)).toEqual(['CANARY in the lab']);
  expect(as(w.adam.token)).toEqual([]);
});
