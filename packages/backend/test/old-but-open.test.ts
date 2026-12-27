/** Lists are bounded, but what still needs someone must not fall off the end of them. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { EvidenceRef, ReviewDetail, ReviewRequest, Run, Task } from '@ycs/protocol';
import { bootstrap, ref, startServer } from './helpers';

const project = 'agent-platform-ycs';
let s: Awaited<ReturnType<typeof startServer>>;
let who: Awaited<ReturnType<typeof bootstrap>>;
let clock: number;
beforeEach(async () => {
  clock = Date.parse('2026-12-01T12:00:00.000Z');
  s = await startServer(undefined, () => new Date((clock += 1000)));
  who = await bootstrap(s);
});
afterEach(async () => {
  await s.close();
  s.cleanup();
});
const post = async <T>(path: string, body: unknown) => {
  const r = await s.call<T>('POST', path, body);
  expect(r.error).toBeUndefined();
  return r.data;
};
const newTask = (title: string) =>
  post<Task>('/tasks', { project, as: ref(who.human), title, assignee: ref(who.claude) });
const newReview = (taskId: string) =>
  post<ReviewRequest>('/reviews', {
    ...{ project, as: ref(who.claude), reviewer: ref(who.codex), taskId, requirements: 'r' },
  });
/** `n` later copies of a stored row, each with its own id, changed by `set` (SQL expressions). */
const copies = (table: string, id: string, n: number, set: Record<string, string>) => {
  const cols = s.app.db.all<{ name: string }>(`PRAGMA table_info(${table})`).map((c) => c.name);
  // Another letter than its own there, so that no copy can come out with its id.
  const stem = id.slice(0, -5) + (id.at(-5) === 'A' ? 'B' : 'A');
  for (let i = 0; i < n; i++) {
    const copy = `'${stem}${String(i).padStart(4, '0')}'`;
    const all: Record<string, string> = { ...set, id: copy };
    all.doc = `json_set(${set.doc ?? 'doc'}, '$.id', ${copy})`;
    s.app.db.run(
      `INSERT INTO ${table} (${cols.join(', ')}) SELECT ${cols.map((c) => all[c] ?? c).join(', ')} FROM ${table} WHERE id = ?`,
      id,
    );
  }
};
const LATER = "'2026-12-20T00:00:00.000Z'";

it('keeps an open review listed behind 200 newer finished ones', async () => {
  const open = await newReview((await newTask('T')).id);
  copies('reviews', open.id, 205, {
    status: "'completed'",
    created_at: LATER,
    doc: "json_set(doc, '$.status', 'completed')",
  });
  const listed = (await s.call<ReviewDetail[]>('GET', `/reviews?project=${project}`)).data;
  expect(listed.map((r) => r.id)).toContain(open.id);
  expect(listed.length).toBeLessThanOrEqual(201);
});

it('keeps a run that awaits approval listed behind 200 newer finished ones', async () => {
  const open = await post<Run>('/runs', {
    as: ref(who.human),
    taskId: (await newTask('T')).id,
    agent: ref(who.claude),
  });
  copies('runs', open.id, 205, {
    status: "'succeeded'",
    created_at: LATER,
    idempotency_key: 'NULL',
    doc: "json_set(doc, '$.status', 'succeeded')",
  });
  const listed = (await s.call<Run[]>('GET', `/runs?project=${project}`)).data;
  expect(listed.map((r) => r.id)).toContain(open.id);
  expect(listed.length).toBeLessThanOrEqual(201);
});

it('keeps the evidence that a decision cites listed behind 200 newer items', async () => {
  const e = await post<EvidenceRef>('/evidence', {
    ...{ project, as: ref(who.claude), kind: 'note', ref: 'old', summary: 'why we decided' },
  });
  const unrelated = await post<EvidenceRef>('/evidence', {
    ...{ project, as: ref(who.claude), kind: 'note', ref: 'other', summary: 'x' },
  });
  await post('/decisions', {
    ...{ project, as: ref(who.claude), kind: 'architecture', title: 'D', body: 'b' },
    evidenceIds: [e.id],
  });
  copies('evidence', unrelated.id, 205, { recorded_at: LATER });
  const listed = (await s.call<EvidenceRef[]>('GET', `/evidence?project=${project}`)).data;
  expect(listed.map((x) => x.id)).toContain(e.id);
  expect(listed.map((x) => x.id)).not.toContain(unrelated.id);
});

it('refuses an approval that names a task and the review of another one', async () => {
  const [a, b] = [await newTask('A'), await newTask('B')];
  const review = await newReview(b.id);
  const r = await s.call('POST', '/approvals', {
    ...{ as: ref(who.human), taskId: a.id, reviewRequestId: review.id },
  });
  expect(r.status).toBe(400);
  expect((await s.call<ReviewDetail>('GET', `/reviews/${review.id}`)).data.approvals).toEqual([]);
});
