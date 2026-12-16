/** Why open runs are not moving (1.9.2, client-side): derived from runs alone. */
import { describe, expect, it } from 'vitest';
import type { Run } from '../packages/protocol/src';
import { stalledRuns } from '../packages/client/src/stalls';

const NOW = new Date('2026-12-16T12:00:00Z');
const ago = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();
const run = (o: Partial<Run> & { id: string; status: Run['status'] }, enteredMinutesAgo = 0): Run =>
  ({
    schemaVersion: 1,
    taskId: 'tsk_1',
    agent: { kind: 'agent', id: 'agt_codex' },
    mode: 'review',
    attempts: 0,
    maxAttempts: 3,
    runAt: ago(enteredMinutesAgo),
    history: [{ at: ago(enteredMinutesAgo), from: 'awaiting_approval', to: o.status, attempt: 0 }],
    createdAt: ago(60),
    updatedAt: ago(enteredMinutesAgo),
    ...o,
  }) as Run;
const names = { name: (id: string) => (id === 'agt_codex' ? 'Codex' : id) };

describe('stalledRuns', () => {
  it('a claimable run nobody claims for a while: no worker for that agent', () => {
    const st = stalledRuns([run({ id: 'run_a', status: 'queued' }, 12)], NOW, names);
    expect(st).toMatchObject([{ runId: 'run_a', kind: 'unclaimed', minutes: 12 }]);
    expect(st[0]!.why).toContain('is a worker running for Codex?');
  });

  it('a short wait is normal (workers poll with backoff)', () => {
    expect(stalledRuns([run({ id: 'run_a', status: 'queued' }, 2)], NOW)).toEqual([]);
  });

  it('a run waiting for its next attempt is retrying, not unclaimed', () => {
    const r = run(
      {
        id: 'run_a',
        status: 'queued',
        runAt: new Date(NOW.getTime() + 60_000).toISOString(),
        lastError: { kind: 'error', message: 'boom', at: ago(1) },
      },
      30,
    );
    expect(stalledRuns([r], NOW)).toMatchObject([{ kind: 'retrying' }]);
  });

  it('a running run whose lease lapsed: its worker stopped', () => {
    const r = run(
      { id: 'run_b', status: 'running', lease: { workerId: 'w-1', expiresAt: ago(7) } },
      20,
    );
    expect(stalledRuns([r], NOW, names)).toMatchObject([{ kind: 'lease_lapsed', minutes: 7 }]);
  });

  it('a running run with a live lease is working, not stalled', () => {
    const r = run(
      {
        id: 'run_b',
        status: 'running',
        lease: { workerId: 'w-1', expiresAt: new Date(NOW.getTime() + 30_000).toISOString() },
      },
      20,
    );
    expect(stalledRuns([r], NOW)).toEqual([]);
  });

  it('approval and auth pauses need a person; usage pauses resume by themselves', () => {
    const st = stalledRuns(
      [
        run({ id: 'run_c', status: 'awaiting_approval' }, 3),
        run({ id: 'run_d', status: 'paused', pause: { kind: 'auth', reason: 'not logged in' } }, 4),
        run(
          {
            id: 'run_e',
            status: 'paused',
            pause: { kind: 'usage_limit', reason: 'limit', until: ago(-30) },
          },
          5,
        ),
      ],
      NOW,
    );
    expect(Object.fromEntries(st.map((x) => [x.runId, x.kind]))).toEqual({
      run_c: 'needs_owner',
      run_d: 'needs_owner',
      run_e: 'paused',
    });
    expect(st.find((x) => x.runId === 'run_d')!.why).toContain('ycs run resume run_d');
  });

  it('finished runs are never reported, and the oldest stall comes first', () => {
    const st = stalledRuns(
      [
        run({ id: 'run_ok', status: 'succeeded' }, 90),
        run({ id: 'run_new', status: 'queued' }, 10),
        run({ id: 'run_old', status: 'queued' }, 40),
      ],
      NOW,
    );
    expect(st.map((x) => x.runId)).toEqual(['run_old', 'run_new']);
  });
});
