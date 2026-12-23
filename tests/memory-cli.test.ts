/** Evidence-grounded memory through the CLI, in a real (temporary) git repository. */
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { startServer } from '../packages/backend/test/helpers';

const run = promisify(execFile);
const CLI = join(__dirname, '..', 'packages', 'client', 'bin', 'ycs.mjs');
let s: Awaited<ReturnType<typeof startServer>>;
let dir = '';
afterEach(async () => {
  await s?.close().catch(() => {});
  s?.cleanup();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('evidence-grounded memory (CLI)', () => {
  it('links observed commits to decisions and handoffs and packs task context', async () => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-mem-'));
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, 'packages', 'collector'), { recursive: true });
    const g = (...a: string[]) =>
      execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' }).trim();
    g('init', '-q');
    writeFileSync(join(repo, 'packages', 'collector', 'hook.mjs'), 'export {}\n');
    g('add', '.');
    g(
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      'commit',
      '-qm',
      'Add direct hook entry point',
    );
    const sha = g('rev-parse', 'HEAD');

    s = await startServer();
    const as =
      (who: string) =>
      async (...args: string[]) => {
        const r = await run('node', [CLI, ...args], {
          cwd: repo,
          env: {
            ...process.env,
            HOME: join(dir, who),
            YCS_SESSION_FILE: join(dir, who, 's.json'),
            YCS_API_URL: s.url,
            YCS_TOKEN: '',
          },
        }).catch((e: { stdout: string; stderr: string }) => e);
        return r.stdout + r.stderr;
      };
    const lead = as('lead');
    const dev = as('dev');
    await lead('project', 'create', '--slug', 'mem', '--name', 'Mem');
    await lead(
      'register',
      '--project',
      'mem',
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
      'mem',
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
    const dep = JSON.parse(
      await lead('task', 'create', '--title', 'Trusted server config', '--json'),
    ) as { id: string };
    const task = JSON.parse(
      await lead(
        'task',
        'create',
        '--title',
        'Wire collector hook entry',
        '--assign',
        't:dev',
        '--depends',
        dep.id,
        '--json',
      ),
    ) as { id: string };

    const ev = await dev('evidence', 'commit', 'HEAD', '--task', task.id);
    expect(ev).toMatch(
      new RegExp(
        `commit ${sha.slice(0, 10)}, observed from git\\): Add direct hook entry point \\(1 file: packages/collector/hook.mjs\\)`,
      ),
    );
    expect(await dev('evidence', 'commit', 'deadbeef')).toMatch(/not a commit in this repository/);

    await dev(
      'decide',
      '--kind',
      'rejected_approach',
      '--title',
      'pnpm filter hook command',
      '--body',
      'Fails outside the YCS repo: corepack picks pnpm from cwd.',
      '--task',
      task.id,
      '--commit',
      'HEAD',
    );
    await dev(
      'decide',
      '--kind',
      'architecture',
      '--title',
      'Collector hook entry runs node directly',
      '--body',
      'No package manager in the hook path.',
    );
    const h = await dev(
      'handoff',
      task.id,
      '--progress',
      'Entry point added; docs pending',
      '--next',
      'Update adapter READMEs',
      '--done',
      'bin entry;live check',
      '--remaining',
      'README;Codex example',
      '--failed',
      'pnpm --filter hook (corepack version mismatch)',
      '--to',
      't:lead',
    );
    expect(h).toMatch(/task reassigned and recipient notified/);

    const pack = await lead('context', '--task', task.id);
    expect(pack).toContain(`Task ${task.id} [assigned] Wire collector hook entry`);
    expect(pack).toContain('declared scope: none (ycs task claim)');
    expect(pack).toMatch(new RegExp(`… ${dep.id} \\[unassigned\\] Trusted server config`));
    expect(pack).toMatch(
      /Latest handoff \(Dev \(test_client\) → Lead \(test_client\), .*, no evidence\):/,
    );
    expect(pack).toContain('next: Update adapter READMEs');
    expect(pack).toContain('remaining: Codex example');
    expect(pack).toContain('tried and rejected: pnpm --filter hook (corepack version mismatch)');
    expect(pack).toMatch(new RegExp(`at: .* @ ${sha.slice(0, 10)}`));
    expect(pack).toMatch(new RegExp(`\\[observed\\] commit ${sha.slice(0, 10)}`));
    expect(pack).toContain('[rejected_approach] pnpm filter hook command (verified)');
    expect(pack).toContain('[architecture] Collector hook entry runs node directly (no evidence)');
    expect(pack).toContain('independent review: none');
  });
});
