/**
 * An ordinary task is its creator's too: another member of the same project, their connected AI app
 * (OAuth, /mcp) and their dashboard can read it and write to its people, and decide nothing about it.
 * Every refused call is also made by the owner's side, so that a refusal is never a malformed call.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ReviewRequest, Run, Task, TaskDetail } from '@ycs/protocol';
import { newId } from '@ycs/protocol';
import { issueCredential, removeMember } from '@ycs/storage';
import { type World, CHATGPT_CALLBACK, LOOPBACK_CALLBACK, startWorld } from './connect-world';
import { bootstrap, ref, startServer } from './helpers';

let w: World;
afterEach(async () => {
  await w?.close();
});

const sha = (c: string) => c.repeat(40);
const REFUSED = /belongs to|only the current owner|only the task assignee|only an owner/;
type Ref = { kind: 'human' | 'agent'; id: string };
type Answer = { ok: boolean; text: string; data: unknown };

/** One member: their dashboard, and the AI app they connected through the real approval page. */
async function member(ws: string, id: string) {
  const web = w.dashboard(ws, id);
  const person = async (method: string, path: string, body?: object): Promise<Answer> => {
    const r = await web<unknown>(method, path, {
      as: { kind: 'human', id },
      via: 'dashboard',
      ...body,
    });
    return { ok: r.status < 300, text: `${r.status} ${r.error?.message ?? ''}`, data: r.data };
  };
  const connectApp = async (name: string, callback: string) => {
    const { access_token: token } = await w.connect(id, ws, { name, callback });
    const { agent_id: agentId } = w.db.get<{ agent_id: string }>(
      `SELECT agent_id FROM credentials WHERE developer_id = ? AND source = 'oauth'
         ORDER BY rowid DESC LIMIT 1`,
      id,
    )!;
    const app = async (tool: string, args: object): Promise<Answer> => {
      const res = await w.mcp(token, {
        body: JSON.stringify({
          ...{ jsonrpc: '2.0', id: 1, method: 'tools/call' },
          params: { name: tool, arguments: args },
        }),
      });
      const raw = await res.text();
      const json = raw.startsWith('{') ? raw : /^data: (.*)$/m.exec(raw)![1]!;
      const { result } = JSON.parse(json) as {
        result: { isError?: boolean; content: Array<{ text: string }> };
      };
      const { text } = result.content[0]!;
      return { ok: !result.isError, text, data: result.isError ? null : JSON.parse(text) };
    };
    return { ref: { kind: 'agent', id: agentId } as Ref, app };
  };
  const ai = await connectApp('ChatGPT', CHATGPT_CALLBACK);
  return { ref: { kind: 'human', id } as Ref, web, person, connectApp, ai, app: ai.app };
}
type Member = Awaited<ReturnType<typeof member>>;

async function setup(assignee: 'ann' | 'bob' | 'nobody' = 'ann') {
  w = await startWorld({ managedRuns: 'on' });
  const ids = Object.fromEntries(
    ['olga', 'ann', 'bob', 'cara'].map((h) => [h, w.person(h)]),
  ) as Record<'olga' | 'ann' | 'bob' | 'cara', string>;
  const ws = w.org('acme', ids.olga);
  for (const h of ['ann', 'bob', 'cara'] as const) w.member(ws, ids[h]);
  const project = await w.project(ws, ids.ann, 'site', ids.bob, ids.cara);
  const [ann, bob, cara, olga] = await Promise.all([
    member(ws, ids.ann),
    member(ws, ids.bob),
    member(ws, ids.cara),
    member(ws, ids.olga),
  ]);
  const to = { ann: ann.ai.ref, bob: bob.ai.ref, nobody: undefined }[assignee];
  const made = await ann.person('POST', '/tasks', {
    ...{ project, title: 'Pay the invoice page', description: 'What Ann wants.' },
    ...{ acceptanceCriteria: ['What Ann checks.'], ...(to ? { assignee: to } : {}) },
  });
  expect(made).toMatchObject({ ok: true });
  const id = (made.data as Task).id;
  const detail = async (task = id) => (await ann.web<TaskDetail>('GET', `/tasks/${task}`)).data;
  /** All that anybody could have changed about it. */
  const state = async () => {
    const { task, history, evidence, handoffs, reviews, approvals, events, claim } = await detail();
    return { task, history, evidence, handoffs, reviews, approvals, events, claim };
  };
  return { ws, project, ann, bob, cara, olga, id, detail, state };
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** Work of Ann's app: started, with a commit and a claim. */
async function started(c: Setup, by: Member = c.ann) {
  for (const [tool, args] of [
    ['ycs_update_task', { id: c.id, request: { state: 'in_progress' } }],
    ['ycs_claim', { taskId: c.id, intent: 'Build it', paths: ['src/pay.ts'] }],
    ['ycs_record_evidence', commit(c, 'a')],
  ] as const)
    expect([tool, await by.app(tool, args)]).toMatchObject([tool, { ok: true }]);
}
const commit = (c: Setup, x: string) => ({
  request: { project: c.project, taskId: c.id, kind: 'commit', ref: sha(x), summary: 'work' },
});
const handoff = (c: Setup, to: Ref, reassign: boolean) => ({
  ...{ taskId: c.id, to, reassign, progress: 'half', nextAction: 'finish it' },
});

type Attack = [name: string, tool: string, args: (c: Setup, me: Member) => object];
/** What an AI app can ask of a task through /mcp. */
const THROUGH_MCP: Attack[] = [
  ...(
    [
      ['title', { title: 'What Bob wants' }],
      ['description', { description: 'What Bob wants.' }],
      ['criteria', { acceptanceCriteria: [] }],
      ['priority', { priority: 'high' }],
      ['dependencies', { dependsOn: [] }],
      ['blocked reason', { blockedReason: 'Bob says so' }],
      ['state: blocked', { state: 'blocked' }],
      ['state: completed', { state: 'completed' }],
      ['cancellation', { state: 'cancelled' }],
    ] as const
  ).map(([name, request]): Attack => [name, 'ycs_update_task', (c) => ({ id: c.id, request })]),
  ['assignment', 'ycs_assign_task', (c, me) => ({ id: c.id, request: { assignee: me.ref } })],
  ['handoff', 'ycs_handoff', (c, me) => ({ request: handoff(c, me.ref, false) })],
  ['reassigning handoff', 'ycs_handoff', (c, me) => ({ request: handoff(c, me.ref, true) })],
  ['commit', 'ycs_record_evidence', (c) => commit(c, 'b')],
  [
    'review request',
    'ycs_request_review',
    (c) => ({
      request: {
        ...{ project: c.project, taskId: c.id, reviewer: c.cara.ai.ref, commit: sha('a') },
        ...{ requirements: 'look' },
      },
    }),
  ],
];

type PersonAttack = [
  name: string,
  method: string,
  path: (c: Setup) => string,
  body: (c: Setup, me: Member) => object,
];
/** What a person can ask of a task in the dashboard or with `ycs --as-human`. */
const IN_PERSON: PersonAttack[] = [
  ['text', 'PATCH', (c) => `/tasks/${c.id}`, () => ({ description: 'What Bob wants.' })],
  ['cancellation', 'PATCH', (c) => `/tasks/${c.id}`, () => ({ state: 'cancelled' })],
  ['completion', 'PATCH', (c) => `/tasks/${c.id}`, () => ({ state: 'completed' })],
  ['assignment', 'POST', (c) => `/tasks/${c.id}/assign`, (_, me) => ({ assignee: me.ref })],
  ['transfer', 'POST', (c) => `/tasks/${c.id}/transfer`, (_, me) => ({ to: me.ref, note: 'mine' })],
  ['handoff', 'POST', () => '/handoffs', (c, me) => handoff(c, me.ref, true)],
  ['commit', 'POST', () => '/evidence', (c) => commit(c, 'b').request],
  ['approval', 'POST', () => '/approvals', (c) => ({ taskId: c.id })],
];

describe("another member against a task of Ann's", () => {
  it.each(THROUGH_MCP)('through a connected AI app: %s', async (_name, tool, args) => {
    const c = await setup();
    await started(c);
    const before = await c.state();
    const refused = await c.bob.app(tool, args(c, c.bob));
    expect(refused).toMatchObject({ ok: false, text: expect.stringMatching(REFUSED) });
    expect(await c.state()).toEqual(before);
    // The same call by the owner's own app is well-formed, and goes through.
    expect(await c.ann.app(tool, args(c, c.ann))).toMatchObject({ ok: true });
  });

  it.each(IN_PERSON)('in person: %s', async (_name, method, path, body) => {
    const c = await setup();
    await started(c);
    const before = await c.state();
    const refused = await c.bob.person(method, path(c), body(c, c.bob));
    expect(refused).toMatchObject({ ok: false, text: expect.stringMatching(/^403 /) });
    expect(refused.text).toMatch(REFUSED);
    expect(await c.state()).toEqual(before);
    expect(await c.ann.person(method, path(c), body(c, c.ann))).toMatchObject({ ok: true });
  });

  it('nor does the owner of the organization, while its person is there', async () => {
    const c = await setup();
    await started(c);
    const before = await c.state();
    for (const [name, method, path, body] of IN_PERSON)
      expect([name, await c.olga.person(method, path(c), body(c, c.olga))]).toMatchObject([
        name,
        { ok: false, text: expect.stringMatching(/^403 /) },
      ]);
    expect(await c.state()).toEqual(before);
  });

  it('cannot take it from its assignee before the work begins', async () => {
    const c = await setup();
    const before = await c.state();
    const away = { id: c.id, request: { assignee: null } };
    expect(await c.bob.app('ycs_assign_task', away)).toMatchObject({ ok: false });
    const inPerson = await c.bob.person('POST', `/tasks/${c.id}/assign`, { assignee: null });
    expect(inPerson).toMatchObject({ ok: false, text: expect.stringMatching(/^403 /) });
    expect(await c.state()).toEqual(before);
    expect(await c.ann.app('ycs_assign_task', away)).toMatchObject({ ok: true });
  });

  it('cannot take one that nobody is assigned to; its person gives it to them', async () => {
    const c = await setup('nobody');
    const mine = { id: c.id, request: { assignee: c.bob.ai.ref } };
    expect(await c.bob.app('ycs_assign_task', mine)).toMatchObject({ ok: false });
    const inPerson = () => c.bob.person('POST', `/tasks/${c.id}/assign`, { assignee: c.bob.ref });
    expect(await inPerson()).toMatchObject({ ok: false, text: expect.stringMatching(/^403 /) });
    expect((await c.detail()).task.assignee).toBeUndefined();
    const give = await c.ann.person('POST', `/tasks/${c.id}/assign`, { assignee: c.bob.ai.ref });
    expect(give).toMatchObject({ ok: true });
  });

  it('cannot move its commit with activity events', async () => {
    const c = await setup();
    await started(c);
    const session = w.db.get<{ id: string }>(
      'SELECT id FROM sessions WHERE agent_id = ? AND ended_at IS NULL',
      (await c.bob.app('ycs_coordination', {}), c.bob.ai.ref.id),
    );
    const { token } = issueCredential(w.db, {
      ...{ kind: 'agent', workspaceId: c.ws, developerId: c.bob.ref.id, label: 't' },
      ...{ agentId: c.bob.ai.ref.id, nowIso: new Date().toISOString() },
    });
    const r = await w.api(token)<{ results: Array<{ status: string; error?: string }> }>(
      'POST',
      '/events',
      {
        via: 'collector',
        events: ['commit_created', 'files_changed'].map((type, i) => ({
          ...{
            sessionId: session!.id,
            eventKey: `bob-event-${i}`,
            taskId: c.id,
            source: 'observed',
          },
          occurredAt: new Date().toISOString(),
          data: type === 'commit_created' ? { type, sha: sha('b') } : { type, files: ['x.ts'] },
        })),
      },
    );
    expect(r.error).toBeUndefined();
    expect(r.data.results).toMatchObject([
      { status: 'rejected', error: expect.stringMatching(REFUSED) },
      { status: 'rejected', error: expect.stringMatching(REFUSED) },
    ]);
    expect((await c.detail()).task.verification.latestCommit).toBe(sha('a'));
  });

  it('cannot record in its claim that an overlap was agreed', async () => {
    const c = await setup();
    await started(c);
    const other = await c.cara.person('POST', '/tasks', {
      ...{ project: c.project, title: 'Something else', assignee: c.cara.ref },
    });
    const withTask = (other.data as Task).id;
    const agree = (who: Member) =>
      who.person('POST', `/tasks/${c.id}/claim/coordinate`, { withTask, note: 'agreed' });
    expect(await agree(c.bob)).toMatchObject({ ok: false, text: expect.stringMatching(/^403 /) });
    expect((await c.detail()).claim?.coordinated).toBeUndefined();
    // Either side of the overlap can say so.
    expect(await agree(c.cara)).toMatchObject({ ok: true });
    expect(await agree(c.ann)).toMatchObject({ ok: true });
  });

  it('cannot approve it through a review either, and an old approval of theirs counts no more', async () => {
    const c = await setup();
    await started(c);
    const review = await c.ann.app('ycs_request_review', {
      request: {
        ...{ project: c.project, taskId: c.id, reviewer: c.bob.ai.ref, commit: sha('a') },
        ...{ requirements: 'look' },
      },
    });
    const reviewRequestId = (review.data as ReviewRequest).id;
    // Bob's app was asked, and answers. That is no approval by Bob.
    expect(
      await c.bob.app('ycs_submit_review', {
        id: reviewRequestId,
        request: { verdict: 'approve', summary: 'fine', findings: [] },
      }),
    ).toMatchObject({ ok: true });
    for (const body of [{ taskId: c.id }, { reviewRequestId }, { taskId: c.id, reviewRequestId }])
      expect(await c.bob.person('POST', '/approvals', body)).toMatchObject({ ok: false });
    // One recorded before this rule.
    w.db.run(
      'INSERT INTO approvals (id, project_id, task_id, review_id, created_at, doc) VALUES (?1, ?2, ?3, NULL, ?4, ?5)',
      ...((id: string, at: string) => [
        ...[id, c.project, c.id, at],
        JSON.stringify({
          ...{ schemaVersion: 1, id, projectId: c.project, taskId: c.id },
          ...{ approvedBy: c.bob.ref, commit: sha('a'), createdAt: at },
        }),
      ])(newId('approval'), new Date(Date.now() + 1000).toISOString()),
    );
    expect((await c.detail()).task.verification.humanApproved).toBe(false);
    const complete = { id: c.id, request: { state: 'completed' } };
    expect(await c.ann.app('ycs_update_task', complete)).toMatchObject({ ok: true });
    const verify = { id: c.id, request: { state: 'verified' } };
    expect(await c.ann.app('ycs_update_task', verify)).toMatchObject({ ok: false });
    expect(await c.ann.person('POST', '/approvals', { taskId: c.id })).toMatchObject({ ok: true });
    expect(await c.ann.app('ycs_update_task', verify)).toMatchObject({ ok: true });
  });

  it('is told apart by the person behind the AI that created it', async () => {
    const c = await setup();
    const made = await c.ann.app('ycs_create_task', {
      request: { project: c.project, title: 'By the app', assignee: c.ann.ai.ref },
    });
    const id = (made.data as Task).id;
    const cancel = { id, request: { state: 'cancelled' } };
    expect(await c.bob.app('ycs_update_task', cancel)).toMatchObject({ ok: false });
    expect(await c.bob.person('POST', '/approvals', { taskId: id })).toMatchObject({ ok: false });
    expect(await c.ann.person('POST', '/approvals', { taskId: id })).toMatchObject({ ok: true });
    expect(await c.ann.person('PATCH', `/tasks/${id}`, { state: 'cancelled' })).toMatchObject({
      ok: true,
    });
  });

  it('cannot approve a review without a task that somebody else asked for', async () => {
    const c = await setup();
    const review = await c.ann.app('ycs_request_review', {
      request: { project: c.project, reviewer: c.cara.ai.ref, requirements: 'look' },
    });
    const body = { reviewRequestId: (review.data as ReviewRequest).id };
    expect(await c.bob.person('POST', '/approvals', body)).toMatchObject({
      ok: false,
      text: expect.stringMatching(/^403 /),
    });
    expect(await c.ann.person('POST', '/approvals', body)).toMatchObject({ ok: true });
  });
});

describe("a member whose AI got a task of Ann's", () => {
  it('reports its work: state, commits, claim, review', async () => {
    const c = await setup('bob');
    await started(c, c.bob);
    const review = THROUGH_MCP.find(([name]) => name === 'review request')!;
    expect(await c.bob.app(review[1], review[2](c, c.bob))).toMatchObject({ ok: true });
    const done = { id: c.id, request: { state: 'completed' } };
    expect(await c.bob.app('ycs_update_task', done)).toMatchObject({ ok: true });
  });

  it.each([
    ['rewrite it', { description: 'Something easier.' }],
    ['drop its criteria', { acceptanceCriteria: [] }],
    ['cancel it', { state: 'cancelled' }],
  ])('does not %s', async (_name, request) => {
    const c = await setup('bob');
    await started(c, c.bob);
    const before = await c.state();
    const args = { id: c.id, request };
    expect(await c.bob.app('ycs_update_task', args)).toMatchObject({
      ok: false,
      text: expect.stringMatching(REFUSED),
    });
    const person = await c.bob.person('PATCH', `/tasks/${c.id}`, request);
    expect(person).toMatchObject({ ok: false, text: expect.stringMatching(/^403 /) });
    expect(await c.state()).toEqual(before);
  });

  it('does not approve it, nor take back what Ann approved', async () => {
    const c = await setup('bob');
    await started(c, c.bob);
    const say = (state: string) => c.bob.app('ycs_update_task', { id: c.id, request: { state } });
    expect(await say('completed')).toMatchObject({ ok: true });
    expect(await c.bob.person('POST', '/approvals', { taskId: c.id })).toMatchObject({
      ok: false,
    });
    expect(await c.ann.person('POST', '/approvals', { taskId: c.id })).toMatchObject({ ok: true });
    expect(await c.ann.person('PATCH', `/tasks/${c.id}`, { state: 'verified' })).toMatchObject({
      ok: true,
    });
    expect(await say('in_progress')).toMatchObject({ ok: false });
    expect((await c.detail()).task.state).toBe('verified');
  });

  it('does not bring back what Ann cancelled', async () => {
    const c = await setup('bob');
    const cancel = await c.ann.person('PATCH', `/tasks/${c.id}`, { state: 'cancelled' });
    expect(cancel).toMatchObject({ ok: true });
    const back = { id: c.id, request: { state: 'unassigned' } };
    expect(await c.bob.app('ycs_update_task', back)).toMatchObject({ ok: false });
    expect((await c.detail()).task.state).toBe('cancelled');
  });

  it('moves it among their own AIs or gives it back, but not to somebody else', async () => {
    const c = await setup('bob');
    await started(c, c.bob);
    const second = await c.bob.connectApp('Claude Code', LOOPBACK_CALLBACK);
    const to = (assignee: Ref | null) =>
      c.bob.app('ycs_assign_task', { id: c.id, request: { assignee } });
    expect(await to(c.cara.ai.ref)).toMatchObject({ ok: false });
    expect(await to(c.cara.ref)).toMatchObject({ ok: false });
    const pass = { request: handoff(c, c.cara.ai.ref, true) };
    expect(await c.bob.app('ycs_handoff', pass)).toMatchObject({ ok: false });
    const inPerson = { to: c.cara.ai.ref, note: 'take it' };
    expect(await c.bob.person('POST', `/tasks/${c.id}/transfer`, inPerson)).toMatchObject({
      ok: false,
    });
    expect((await c.detail()).task.assignee).toEqual(c.bob.ai.ref);
    expect((await c.detail()).handoffs).toEqual([]);

    expect(await to(second.ref)).toMatchObject({ ok: true });
    // Their person speaks for the AI that has it now.
    expect(
      await c.bob.person('POST', `/tasks/${c.id}/assign`, { assignee: c.ann.ai.ref }),
    ).toMatchObject({ ok: true });
    // Given back, it is not theirs to decide about any more.
    expect(await c.bob.person('POST', `/tasks/${c.id}/assign`, { assignee: null })).toMatchObject({
      ok: false,
    });
  });
});

describe('when its person has left', () => {
  it("the organization's owner decides in their place, and nobody else", async () => {
    const c = await setup('bob');
    await started(c, c.bob);
    removeMember(w.db, c.ws, c.ann.ref.id, new Date().toISOString());
    const read = async () => (await c.bob.web<TaskDetail>('GET', `/tasks/${c.id}`)).data.task;
    for (const who of [c.bob, c.cara]) {
      const cancel = await who.person('PATCH', `/tasks/${c.id}`, { state: 'cancelled' });
      expect(cancel).toMatchObject({ ok: false, text: expect.stringMatching(/^403 /) });
      expect(await who.person('POST', '/approvals', { taskId: c.id })).toMatchObject({ ok: false });
    }
    expect((await read()).state).toBe('in_progress');
    const say = (state: string) => c.olga.person('PATCH', `/tasks/${c.id}`, { state });
    expect(await say('completed')).toMatchObject({ ok: true });
    expect(await c.olga.person('POST', '/approvals', { taskId: c.id })).toMatchObject({ ok: true });
    expect((await read()).verification.humanApproved).toBe(true);
    expect(await say('verified')).toMatchObject({ ok: true });
  });
});

describe('a run on the AI of somebody else', () => {
  it('is resumed by its owner, not by whoever asked for it', async () => {
    const c = await setup('bob');
    const asked = await c.ann.person('POST', '/runs', { taskId: c.id, agent: c.bob.ai.ref });
    expect(asked).toMatchObject({ ok: true, data: { status: 'awaiting_approval' } });
    const { id } = asked.data as Run;
    expect(await c.ann.person('POST', `/runs/${id}/approve`)).toMatchObject({ ok: false });
    expect(await c.bob.person('POST', `/runs/${id}/approve`)).toMatchObject({ ok: true });
    const row = w.db.get<{ doc: string }>('SELECT doc FROM runs WHERE id = ?', id)!;
    w.db.run(
      "UPDATE runs SET status = 'paused', doc = ? WHERE id = ?",
      JSON.stringify({
        ...(JSON.parse(row.doc) as Run),
        ...{ status: 'paused', pause: { kind: 'unavailable', reason: 'signed out' } },
      }),
      id,
    );
    expect(await c.ann.person('POST', `/runs/${id}/resume`)).toMatchObject({
      ok: false,
      text: expect.stringMatching(/^403 /),
    });
    expect(await c.bob.person('POST', `/runs/${id}/resume`)).toMatchObject({ ok: true });
  });

  it('only waits there when an outsider to the task asks for one', async () => {
    const c = await setup('bob');
    const asked = await c.cara.person('POST', '/runs', { taskId: c.id, agent: c.bob.ai.ref });
    expect(asked).toMatchObject({ ok: true, data: { status: 'awaiting_approval' } });
    const approve = `/runs/${(asked.data as Run).id}/approve`;
    for (const who of [c.cara, c.ann, c.olga])
      expect(await who.person('POST', approve)).toMatchObject({ ok: false });
    expect(await c.bob.person('POST', approve)).toMatchObject({ ok: true });
  });
});

it('holds without sign-in too, where the caller says who they are', async () => {
  const s = await startServer();
  try {
    const { claude, human } = await bootstrap(s);
    const other = await s.call<{ agent: { id: string; developerId: string } }>(
      'POST',
      '/agents/register',
      {
        agent: {
          ...{
            agentKey: 'bob:codex',
            provider: 'codex',
            displayName: 'Bob',
            origin: 'test_client',
          },
        },
        developer: { handle: 'bob', displayName: 'Bob' },
        session: { project: 'agent-platform-ycs', repository: 'agent-platform-ycs' },
      },
    );
    const bot = { kind: 'agent' as const, id: other.data.agent.id };
    const bob = { kind: 'human' as const, id: other.data.agent.developerId };
    const made = await s.call<Task>('POST', '/tasks', {
      ...{ as: ref(claude), project: 'agent-platform-ycs', title: 'T', assignee: ref(claude) },
    });
    const path = `/tasks/${made.data.id}`;
    for (const as of [bot, bob])
      expect((await s.call('PATCH', path, { as, state: 'cancelled' })).status).toBe(403);
    const approve = (as: object) => s.call('POST', '/approvals', { as, taskId: made.data.id });
    expect((await approve(bob)).status).toBe(403);
    expect((await approve(ref(human))).status).toBe(201);
    expect((await s.call('PATCH', path, { as: ref(human), state: 'cancelled' })).status).toBe(200);
  } finally {
    await s.close();
    s.cleanup();
  }
});
