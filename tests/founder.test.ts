/** The founder looks at one person's chats (F26, E51), on a server with sign-in. */
import { afterEach, expect, it } from 'vitest';
import { YcsClient } from '../packages/client/src';
import { newId } from '../packages/protocol/src';
import { addMember, createWorkspace, issueCredential } from '../packages/storage/src';
import { startServer } from '../packages/backend/test/helpers';

let s: Awaited<ReturnType<typeof startServer>>;
afterEach(async () => {
  await s?.close();
  s?.cleanup();
});

async function setup() {
  s = await startServer(undefined, () => new Date(), { auth: 'required', managedRuns: 'on' });
  const db = s.app.db;
  const now = new Date().toISOString();
  const ws = db.tx(() => createWorkspace(db, 'acme', 'Acme', now));
  const person = (handle: string, role: 'owner' | 'member') => {
    const id = newId('developer');
    db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      id,
      handle,
      JSON.stringify({ schemaVersion: 1, id, handle, displayName: handle, createdAt: now }),
    );
    addMember(db, ws.id, id, role, now);
    const { token } = issueCredential(db, {
      kind: 'human',
      workspaceId: ws.id,
      developerId: id,
      label: 't',
      nowIso: now,
    });
    return { id, client: new YcsClient({ baseUrl: s.url, token }) };
  };
  const fay = person('fay', 'owner');
  const max = person('max', 'member');
  const zoe = person('zoe', 'member');
  const { project } = await fay.client.createProject({
    slug: 'shop',
    name: 'Shop',
    repositories: [],
  });
  for (const p of [max, zoe])
    db.run(
      'INSERT INTO project_access (project_id, developer_id, created_at) VALUES (?, ?, ?)',
      project.id,
      p.id,
      now,
    );
  /** Chats as the server keeps them, a minute apart, the newest last. */
  const chats = async (owner: string, n: number) => {
    const { id: model } = await fay.client.createTask({
      project: 'shop',
      as: { kind: 'human', id: fay.id },
      title: 'x',
    });
    const task = db.get<Record<string, string>>('SELECT * FROM tasks WHERE id = ?', model)!;
    const columns = Object.keys(task);
    db.tx(() => {
      for (let i = 0; i < n; i++) {
        const taskId = newId('task');
        const at = new Date(Date.parse('2026-01-01T00:00:00Z') + i * 60_000).toISOString();
        db.run(
          `INSERT INTO tasks (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`,
          ...columns.map((c) =>
            c === 'id'
              ? taskId
              : c === 'doc'
                ? JSON.stringify({ ...JSON.parse(task.doc!), id: taskId })
                : task[c]!,
          ),
        );
        const id = newId('chat');
        const doc = {
          ...{ schemaVersion: 1, id, projectId: project.id, taskId, ownerId: owner },
          ...{ title: `Chat ${i}`, repository: null, createdAt: at, updatedAt: at },
        };
        db.run(
          'INSERT INTO chats (id, project_id, task_id, owner_id, updated_at, doc) VALUES (?, ?, ?, ?, ?, ?)',
          ...[id, project.id, taskId, owner, at, JSON.stringify(doc)],
        );
      }
    });
  };
  return { fay, max, zoe, chats };
}

it('shows all of one person’s chats, 50 at a time, and searches only them', async () => {
  const { fay, max, zoe, chats } = await setup();
  await chats(max.id, 120);
  await chats(fay.id, 3);
  expect(await fay.client.chatPeople()).toEqual([
    { id: fay.id, name: 'fay' },
    { id: max.id, name: 'max' },
    { id: zoe.id, name: 'zoe' },
  ]);
  const all = [];
  for (let page; !page || page.length === 50;) {
    page = await fay.client.listChats({ owner: max.id, before: all.at(-1) });
    all.push(...page);
  }
  expect(all.map((c) => c.title)).toEqual(Array.from({ length: 120 }, (_, i) => `Chat ${119 - i}`));
  expect(new Set(all.map((c) => c.ownerId))).toEqual(new Set([max.id]));
  expect(await fay.client.listChats({ owner: zoe.id })).toEqual([]);

  expect((await fay.client.searchChats('Chat 2')).map((h) => h.ownerId)).toContain(fay.id);
  expect(new Set((await fay.client.searchChats('Chat 2', max.id)).map((h) => h.ownerId))).toEqual(
    new Set([max.id]),
  );
});

it('E51: a member finds nothing by asking for somebody else', async () => {
  const { fay, max, zoe } = await setup();
  const nothing = { status: 404 };
  await expect(max.client.listChats({ owner: zoe.id })).rejects.toMatchObject(nothing);
  await expect(max.client.listChats({ owner: fay.id })).rejects.toMatchObject(nothing);
  await expect(max.client.searchChats('Chat', zoe.id)).rejects.toMatchObject(nothing);
  await expect(max.client.chatPeople()).rejects.toMatchObject(nothing);
  expect(await max.client.listChats({ owner: max.id })).toEqual([]);
});

it('E51: pages stay under 200 ms with 10,000 chats, and a busy team hides nobody’s own', async () => {
  const { fay, max, zoe, chats } = await setup();
  await chats(zoe.id, 1);
  await chats(max.id, 10_000);
  const first = await fay.client.listChats({ owner: max.id });
  const last = { id: 'cht_0', updatedAt: '2026-01-02T00:00:00.000Z' };
  for (const before of [undefined, first.at(-1), last]) {
    const times = [];
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      expect(await fay.client.listChats({ owner: max.id, before })).toHaveLength(50);
      times.push(performance.now() - t);
    }
    expect(times.sort((a, b) => a - b)[2]).toBeLessThan(200);
  }
  expect((await zoe.client.listChats()).filter((c) => c.ownerId === zoe.id)).toHaveLength(1);
});
