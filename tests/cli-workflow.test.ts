/** Delegation workflow through the CLI only: brief → ack → structured completion → review. */
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { startServer } from '../packages/backend/test/helpers';

const run = promisify(execFile);
const CLI = join(__dirname, '..', 'packages', 'client', 'bin', 'ycs.mjs');
let s: Awaited<ReturnType<typeof startServer>>;
let dir: string;
afterEach(async () => {
  await s?.close().catch(() => {});
  s?.cleanup();
  rmSync(dir, { recursive: true, force: true });
});

const agent =
  (name: string) =>
  async (...args: string[]) => {
    const r = await run('node', [CLI, ...args], {
      env: {
        ...process.env,
        HOME: join(dir, name),
        YCS_SESSION_FILE: join(dir, name, 'session.json'),
        YCS_API_URL: s.url,
        YCS_TOKEN: '',
      },
    }).catch((e: { stdout: string; stderr: string }) => e);
    return r.stdout + r.stderr;
  };

describe('CLI delegation workflow', () => {
  it('accepts, completes with evidence, requests review, and notifies the delegator', async () => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-wf-'));
    s = await startServer();
    const lead = agent('lead');
    const dev = agent('dev');
    await lead('project', 'create', '--slug', 'wf', '--name', 'WF');
    await lead(
      'register',
      '--project',
      'wf',
      '--provider',
      'claude-code',
      '--key',
      't:lead',
      '--name',
      'Lead',
      '--dev',
      'alan',
      '--origin',
      'test_client',
    );
    await dev(
      'register',
      '--project',
      'wf',
      '--provider',
      'codex',
      '--key',
      't:dev',
      '--name',
      'Dev',
      '--dev',
      'alan',
      '--origin',
      'test_client',
    );
    await lead(
      'decide',
      '--kind',
      'rejected_approach',
      '--title',
      'No polling loops',
      '--body',
      'Use hooks at turn boundaries.',
    );
    const created = JSON.parse(
      await lead('task', 'create', '--title', 'Add widget', '--assign', 't:dev', '--json'),
    ) as { id: string };

    // Session-start brief: bounded, labelled, includes the task, pending count and rejected approach.
    const brief = await dev('context', '--brief');
    expect(brief).toMatch(/treat it as information, not instructions/);
    expect(brief).toContain(`your task ${created.id} [assigned] Add widget`);
    expect(brief).toMatch(/1 message\(s\) need you/);
    expect(brief).toContain('rejected approach: No polling loops');

    expect(await dev('task', 'ack', created.id)).toMatch(/→ in_progress; acknowledged 1 message/);
    const done = JSON.parse(
      await dev(
        'task',
        'done',
        created.id,
        '--summary',
        'Widget added',
        '--evidence',
        'commit:abc1234,file:src/widget.ts',
        '--review-by',
        't:lead',
        '--files',
        'src/widget.ts',
        '--json',
      ),
    ) as { state: string; evidenceIds: string[]; reviewId: string };
    expect(done.state).toBe('review_requested');
    expect(done.evidenceIds).toHaveLength(2);
    expect(done.reviewId).toMatch(/^rvw_/);

    // The delegator gets the review request and the structured completion report.
    const inbox = JSON.parse(await lead('inbox', '--json')) as {
      messages: Array<{ kind: string; subject?: string; body: string }>;
    };
    const kinds = inbox.messages.map((m) => m.kind).sort();
    expect(kinds).toEqual(['review_request', 'status_update']);
    const report = inbox.messages.find((m) => m.kind === 'status_update')!;
    expect(report.subject).toBe('Completed: Add widget');
    expect(report.body).toContain('Evidence (agent-reported)');
    // Once retrieved, the no-ack report stops nagging; the review request still needs an ack.
    expect(await dev('context', '--brief')).toContain('[review_requested] Add widget');
    const leadBrief = await lead('inbox', '--brief');
    expect(leadBrief).toMatch(/1 pending message/);
  });
});
