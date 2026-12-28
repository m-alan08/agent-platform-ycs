/**
 * What somebody with no part in a task can still send about it, and what that must not do: hold up
 * its loop, keep its person's own request from starting, or stand in for its tests. Alan's task and
 * AIs, and Maya, an ordinary member of the same project. See loop-world.ts.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Message, ReviewRequest, Run } from '@ycs/protocol';
import { type LoopWorld, REPO, loopWorld, sha } from './loop-world';

let w: LoopWorld;
afterEach(async () => {
  await w?.close();
});
type Person = LoopWorld['alan'];
type Bot = LoopWorld['impl'];
type Caller = Person | Bot;

/** Alan's ordinary task, assigned to his implementer, whose loop his policy covers. */
async function ordinary() {
  w = await loopWorld();
  const made = await w.alan.call('POST', '/tasks', {
    ...{ as: w.alan.ref, project: 'core', title: 'Pay page', assignee: w.impl.ref },
  });
  expect(made.status).toBe(201);
  return made.data.id;
}
const workspace = { repository: REPO, scope: ['src/'], test: 'unit' };
const ask = (who: Caller, taskId: string, more: object = {}) =>
  who.call<Run>('POST', '/runs', { as: who.ref, taskId, agent: w.impl.ref, ...more });
const start = (taskId: string) => ask(w.impl, taskId, { mode: 'implement', workspace });
const delegate = (who: Person, taskId: string) =>
  who.call('POST', '/messages', {
    ...{ as: who.ref, project: 'core', to: w.impl.ref, kind: 'delegation', taskId },
    ...{ subject: 'Do it', body: 'Please do it.' },
  });
const cancel = (who: Caller, id: string) =>
  who.call<Run>('POST', `/runs/${id}/cancel`, { as: who.ref });
const outcome = (passed: number, failed: number, exitCode: number, more: object = {}) => ({
  ...{ command: 'pnpm test', passed, failed, exitCode, ...more },
});
const PASS = outcome(9, 0, 0);
const FAIL = outcome(8, 1, 1);
const evidence = (who: Caller, taskId: string, test: object, more: object = {}) =>
  who.call('POST', '/evidence', {
    ...{ as: who.ref, project: 'core', taskId, kind: 'test_run', ref: 'unit', summary: 'tests' },
    ...{ source: 'observed', test, ...more },
  });
const seen = async (taskId: string) => (await w.task(taskId)).task.verification.latestObservedTest;

describe('a run that somebody with no part in the task asks for', () => {
  it('waits, and stops no loop when it is withdrawn or declined', async () => {
    const id = await ordinary();
    for (const [asks, ends] of [
      [w.maya, w.maya],
      [w.mimpl, w.mimpl],
      [w.maya, w.alan],
      [w.mimpl, w.impl],
    ] as const) {
      const asked = await ask(asks, id, { mode: 'implement', workspace });
      expect(asked.data.status).toBe('awaiting_approval');
      expect((await cancel(ends, asked.data.id)).data.status).toBe('cancelled');
    }
    expect((await start(id)).data.status).toBe('queued');
    await cancel(w.maya, (await ask(w.maya, id)).data.id);
    await w.implement('src/pay.ts', sha('a'));
    expect(await w.open()).toEqual(['Pay page:review:queued']);
  });

  it("leaves Alan's delegation to start its own, and adds no second one of theirs", async () => {
    const id = await ordinary();
    for (const who of [w.maya, w.maya]) expect((await delegate(who, id)).status).toBe(201);
    expect(await w.open()).toEqual(['Pay page:implement:awaiting_approval']);
    for (const who of [w.alan, w.alan, w.maya]) expect((await delegate(who, id)).status).toBe(201);
    expect((await w.open()).sort()).toEqual([
      'Pay page:implement:awaiting_approval',
      'Pay page:implement:queued',
    ]);
  });

  it('does not keep the task with an AI of his that has reached its limit', async () => {
    w = await loopWorld();
    const made = await w.alan.call('POST', '/tasks', {
      ...{ as: w.alan.ref, project: 'core', title: 'Moves on', assignee: w.rev.ref },
    });
    const { id } = made.data;
    const asked = await ask(w.maya, id, { agent: w.rev.ref, mode: 'implement', workspace });
    expect(asked.data.status).toBe('awaiting_approval');
    const limit = { limited: true, note: 'limit', source: 'observed' };
    await w.rev.call('POST', `/agents/${w.rev.ref.id}/usage`, limit);
    expect((await w.task(id)).task.assignee).toEqual(w.impl.ref);
    expect(await w.open()).toEqual(['Moves on:implement:queued']);
  });

  it('is work like any other once Alan has approved it: who stops that stops the loop', async () => {
    const id = await ordinary();
    const asked = await ask(w.maya, id, { mode: 'implement', workspace });
    const approved = await w.alan.call<Run>('POST', `/runs/${asked.data.id}/approve`, {
      as: w.alan.ref,
    });
    expect(approved.data.status).toBe('queued');
    await cancel(w.alan, asked.data.id);
    expect((await start(id)).data.status).toBe('awaiting_approval');
  });

  it('still waits for the approval of the owner of the AI when their own task needs it', async () => {
    w = await loopWorld();
    const made = await w.maya.call('POST', '/tasks', {
      ...{ as: w.maya.ref, project: 'core', title: 'For Alan', assignee: w.impl.ref },
    });
    expect((await ask(w.maya, made.data.id)).data.status).toBe('awaiting_approval');
  });

  it('starts at once when Alan begins it himself, and goes back to no approval', async () => {
    w = await loopWorld();
    const made = await w.maya.call('POST', '/tasks', {
      ...{ as: w.maya.ref, project: 'core', title: 'For Alan', assignee: w.impl.ref },
    });
    expect((await ask(w.alan, made.data.id)).data.status).toBe('queued');
    expect((await w.claim(w.impl))?.status).toBe('running');
  });

  it('once approved, does not begin anew with what its person wrote since', async () => {
    w = await loopWorld();
    const made = await w.maya.call('POST', '/tasks', {
      ...{ as: w.maya.ref, project: 'core', title: 'For Alan', assignee: w.impl.ref },
    });
    const { id } = made.data;
    const asked = await ask(w.maya, id, { mode: 'implement', workspace });
    await w.alan.call('POST', `/runs/${asked.data.id}/approve`, { as: w.alan.ref });
    const run = (await w.claim(w.impl))!;
    await w.complete(w.impl, run, { error: { kind: 'other', message: 'broke' } }, 'failed');
    await w.maya.call('PATCH', `/tasks/${id}`, { as: w.maya.ref, description: 'Something else' });
    const again = await ask(w.rev, id, { mode: 'implement', workspace });
    expect(again.data.status).toBe('awaiting_approval');
  });

  it('still stops the loop when Alan or an AI of his cancels it', async () => {
    for (const who of ['alan', 'rev'] as const) {
      const id = await ordinary();
      const asked = await ask(w[who], id);
      expect((await cancel(w[who], asked.data.id)).data.status).toBe('cancelled');
      expect((await start(id)).data.status).toBe('awaiting_approval');
      await w.close();
    }
  });
});

describe("a review that Alan asks of Maya's AI", () => {
  const asked = async () => {
    const id = await ordinary();
    await start(id);
    await w.implement('src/pay.ts', sha('a'));
    const r = await w.alan.call<ReviewRequest>('POST', '/reviews', {
      ...{ as: w.alan.ref, project: 'core', taskId: id, reviewer: w.mrev.ref },
      ...{ repository: REPO, commit: sha('a'), requirements: 'Look at it.' },
    });
    expect(r.status).toBe(201);
    const run = (await w.runs()).find((x) => x.agent.id === w.mrev.ref.id)!;
    expect(run.status).toBe('awaiting_approval');
    return { id, review: r.data, run };
  };

  it('can be declined by Maya without stopping the loop', async () => {
    const { run } = await asked();
    expect((await cancel(w.maya, run.id)).data.status).toBe('cancelled');
    await w.verdict('request_changes');
    expect(await w.open()).toEqual(['Pay page:implement:queued']);
  });

  it('holds the loop when Alan withdraws it, as any run he stops', async () => {
    const { id, run } = await asked();
    expect((await cancel(w.alan, run.id)).data.status).toBe('cancelled');
    await w.verdict('request_changes');
    expect(await w.open()).toEqual([]);
    expect((await w.task(id)).task.state).toBe('blocked');
    expect((await w.told()).at(-1)!.body).toContain(`run ${run.id} was cancelled`);
  });

  it('lets her side record the tests they ran for it', async () => {
    const { id } = await asked();
    expect((await evidence(w.mrev, id, FAIL)).status).toBe(201);
    expect(await seen(id)).toBe('failed');
  });

  it('lets her AI ask for its own run of it', async () => {
    const { id, review, run } = await asked();
    await cancel(w.maya, run.id);
    const again = await ask(w.mrev, id, {
      ...{ agent: w.mrev.ref, mode: 'review' },
      workspace: { repository: REPO, commit: sha('a'), reviewRequestId: review.id },
    });
    expect(again.data.status).toBe('awaiting_approval');
  });
});

describe('a test of the task', () => {
  it('is not recorded by somebody who has no part in it and reviews nothing', async () => {
    const id = await ordinary();
    expect((await evidence(w.impl, id, FAIL)).status).toBe(201);
    for (const who of [w.maya, w.mimpl])
      for (const more of [{}, { source: 'agent_reported' }, { kind: 'file', test: undefined }])
        expect((await evidence(who, id, PASS, more)).status).toBe(403);
    const event = (who: Bot, eventKey: string) =>
      who.call<{ results: Array<{ status: string }> }>('POST', '/events', {
        events: [
          {
            ...{ sessionId: who.session, eventKey, taskId: id, source: 'observed' },
            ...{ occurredAt: '2026-12-24T09:30:00Z', data: { type: 'test_run', test: PASS } },
          },
        ],
      });
    expect((await event(w.mimpl, 'forged-test-1')).data.results[0]!.status).toBe('rejected');
    expect(await seen(id)).toBe('failed');
    // The same by Alan's own AI is well-formed. Anybody may still leave a note.
    expect((await event(w.impl, 'real-test-1')).data.results[0]!.status).toBe('created');
    expect(await seen(id)).toBe('passed');
    const note = { kind: 'note', source: 'agent_reported', test: undefined };
    expect((await evidence(w.mimpl, id, PASS, note)).status).toBe(201);
  });

  it('is not recorded any more by a member who gave the task back', async () => {
    const id = await ordinary();
    const move = (to: Bot) =>
      w.alan.call('POST', `/tasks/${id}/transfer`, { as: w.alan.ref, to: to.ref, note: 'move' });
    expect((await move(w.mimpl)).status).toBe(200);
    expect((await evidence(w.mimpl, id, FAIL)).status).toBe(201);
    expect((await move(w.impl)).status).toBe(200);
    expect((await evidence(w.mimpl, id, PASS)).status).toBe(403);
    expect(await seen(id)).toBe('failed');
  });
});

describe("a task of Maya's that Alan's AI works on", () => {
  /** Alan approved the run; its commit is under review by his reviewer. */
  const underReview = async (description: string) => {
    w = await loopWorld();
    const made = await w.maya.call('POST', '/tasks', {
      ...{ as: w.maya.ref, project: 'core', title: 'For Alan', assignee: w.impl.ref, description },
    });
    const asked = await ask(w.maya, made.data.id, { mode: 'implement', workspace });
    expect(asked.data.status).toBe('awaiting_approval');
    await w.alan.call('POST', `/runs/${asked.data.id}/approve`, { as: w.alan.ref });
    await w.implement('src/pay.ts', sha('a'));
    return { id: made.data.id, first: asked.data.id };
  };
  const swap = (who: Person, id: string) =>
    who.call('PATCH', `/tasks/${id}`, {
      ...{ as: who.ref, title: 'SWAPPED', description: 'SWAPPED too.' },
      acceptanceCriteria: ['SWAPPED as well'],
    });
  const next = async () => {
    const open = (await w.runs()).filter((r) => r.status === 'queued');
    expect(open).toHaveLength(1);
    return open[0]!.instructions;
  };

  it('goes on in every fix round with the text that Alan approved', async () => {
    const { id } = await underReview('What Alan read.');
    for (const commit of ['b', 'c']) {
      expect((await swap(w.maya, id)).status).toBe(200);
      await w.verdict('request_changes');
      const text = await next();
      expect(text).toMatch(/^Task: For Alan\nWhat Alan read\.\n\nFollow-up round/);
      expect(text).toContain('[major] Wrong.');
      expect(text).not.toContain('SWAPPED');
      await w.implement('src/pay.ts', sha(commit));
    }
  });

  it('gives way to the findings when that text is long, and says where it is', async () => {
    const { first } = await underReview('x'.repeat(19_900));
    await w.verdict('request_changes');
    const text = await next();
    expect(text.length).toBeLessThanOrEqual(20_000);
    expect(text).toContain('[major] Wrong.');
    expect(text).toContain(`[Description shortened. The full text is in run ${first}.]`);
  });

  it('tells Maya, who can approve it, when it is ready, unless she has left', async () => {
    for (const left of [false, true]) {
      const { id } = await underReview('What Alan read.');
      if (left) w.db.run('DELETE FROM project_access WHERE developer_id = ?', w.maya.ref.id);
      await w.verdict('approve');
      const ready = w.db
        .all<{ doc: string }>('SELECT doc FROM messages ORDER BY rowid')
        .map((m) => JSON.parse(m.doc) as Message)
        .filter((m) => m.taskId === id && /^(Ready|Done|Needs)/.test(m.subject ?? ''))
        .map((m) => [m.to!.id, m.subject]);
      expect(ready).toEqual([
        ...(left ? [] : [[w.maya.ref.id, 'Ready for your approval: For Alan']]),
        [w.alan.ref.id, 'Done by your AIs: For Alan'],
      ]);
      await w.close();
    }
  });

  it('waits for Alan when the platform hands it to another AI of his at a usage limit', async () => {
    for (const [whose, status] of [
      ['maya', 'awaiting_approval'],
      ['alan', 'queued'],
    ] as const) {
      w = await loopWorld();
      const made = await w[whose].call('POST', '/tasks', {
        ...{ as: w[whose].ref, project: 'core', title: 'Handed over', assignee: w.rev.ref },
      });
      const limit = { limited: true, note: 'limit', source: 'observed' };
      await w.rev.call('POST', `/agents/${w.rev.ref.id}/usage`, limit);
      expect((await w.task(made.data.id)).task.assignee).toEqual(w.impl.ref);
      expect(await w.open()).toEqual([`Handed over:implement:${status}`]);
      await w.close();
    }
  });

  it("takes the new text of a task of Alan's own", async () => {
    const id = await ordinary();
    await start(id);
    await w.implement('src/pay.ts', sha('a'));
    await swap(w.alan, id);
    await w.verdict('request_changes');
    expect(await next()).toMatch(/^Task: SWAPPED\nSWAPPED too\./);
  });
});

it('a finding is not answered any more by a member who gave the task back', async () => {
  const id = await ordinary();
  const move = (to: Bot) =>
    w.alan.call('POST', `/tasks/${id}/transfer`, { as: w.alan.ref, to: to.ref, note: 'move' });
  await move(w.mimpl);
  const review = await w.mimpl.call<ReviewRequest>('POST', '/reviews', {
    ...{ as: w.mimpl.ref, project: 'core', taskId: id, reviewer: w.rev.ref },
    requirements: 'Look at it.',
  });
  const result = await w.rev.call('POST', `/reviews/${review.data.id}/results`, {
    ...{ as: w.rev.ref, verdict: 'request_changes', summary: 'No.' },
    findings: [{ severity: 'major', summary: 'Wrong total.' }],
  });
  const answer = () =>
    w.mimpl.call('POST', `/reviews/${review.data.id}/findings/resolve`, {
      ...{ as: w.mimpl.ref, resultId: result.data.id, index: 0, status: 'fixed', note: 'Done.' },
    });
  expect((await answer()).status).toBe(200);
  await move(w.impl);
  expect((await answer()).status).toBe(403);
});
