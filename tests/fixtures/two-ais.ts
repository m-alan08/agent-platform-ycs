/**
 * One person with two AIs of their own and a teammate with one, in a project with a repository, on a
 * server whose clock the test moves. Against the real backend and the real worker, with the simulated
 * provider.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { YcsClient } from '../../packages/client/src';
import {
  SimulatedExecutor,
  allowRepository,
  runWorker,
  setRepoAllowlistFile,
} from '../../packages/client/src/runtime';
import { startServer } from '../../packages/backend/test/helpers';

export const REPO = 'shop-web';
export const START = Date.parse('2026-12-23T09:00:00Z');
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

export async function twoAis() {
  let t = START;
  const s = await startServer(undefined, () => new Date((t += 1000)));
  const work = mkdtempSync(join(tmpdir(), 'ycs-two-ais-'));
  const client = new YcsClient({ baseUrl: s.url });
  await client.createProject({ slug: 'shop', name: 'Shop', repositories: [{ name: REPO }] });
  const ai = async (key: string, handle: string) =>
    (
      await client.register({
        agent: {
          agentKey: key,
          provider: 'other',
          displayName: key,
          origin: 'test_client',
          capabilities: ['managed_runs'],
        },
        developer: { handle, displayName: handle },
        session: { project: 'shop', repository: REPO, providerSessionRef: key },
      })
    ).agent;
  const claude = await ai('Claude', 'adam');
  const codex = await ai('Codex', 'adam');
  const mayaBot = await ai('MayaBot', 'maya');
  const adam = { kind: 'human' as const, id: claude.developerId };
  const maya = { kind: 'human' as const, id: mayaBot.developerId };

  const repo = join(work, 'repo');
  mkdirSync(repo);
  g(repo, 'init', '-q', '-b', 'main');
  g(repo, 'config', 'user.name', 'Test Owner');
  g(repo, 'config', 'user.email', 'owner@example.test');
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'initial');
  setRepoAllowlistFile(join(work, 'repositories.json'));
  await allowRepository(REPO, repo, { baseBranch: 'main', tests: {} });

  /** The AI's worker does one answer. What it was given, or null: nothing to do. */
  const answer = async (
    agentId: string,
    ...steps: ConstructorParameters<typeof SimulatedExecutor>[0] & object
  ) => {
    const executor = new SimulatedExecutor(steps.length ? steps : undefined);
    await runWorker({
      ...{ client, agentId, workerId: 'w', executor },
      ...{ workRoot: join(work, 'runs'), worktreeRoot: join(work, 'trees') },
      ...{ leaseSeconds: 10, exitWhenIdle: true, maxRuns: 1 },
    });
    return executor.calls.at(-1)?.prompt ?? null;
  };
  return {
    ...{ s, client, claude, codex, mayaBot, adam, maya, answer, repo },
    start: (text: string, more: object = {}) =>
      client.startChat({ as: adam, project: 'shop', repository: REPO, text, ...more }),
    say: (chatId: string, text: string, more: object = {}) =>
      client.sendToChat(chatId, { as: adam, text, ...more }),
    runs: () => client.listRuns({ project: 'shop' }),
    advance: (ms: number) => void (t += ms),
    /** A time, so long after the start. */
    at: (ms: number) => new Date(START + ms).toISOString(),
    /** The five-hour window of an AI reads so, and resets so long after the start. */
    reads: (agentId: string, usedPercent: number, resetsIn = 3 * HOUR) =>
      client.reportUsage(agentId, {
        windows: [
          { kind: 'five_hour', usedPercent, resetsAt: new Date(START + resetsIn).toISOString() },
        ],
        source: 'observed',
      }),
    async close() {
      setRepoAllowlistFile(null);
      await s.close();
      s.cleanup();
      rmSync(work, { recursive: true, force: true });
    },
  };
}
export type TwoAis = Awaited<ReturnType<typeof twoAis>>;
