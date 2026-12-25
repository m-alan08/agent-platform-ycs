/**
 * One AI of this computer, started by the app with the Node that comes with it. It stops when the app
 * does. What it prints goes to the app's log, but for the lines that say whether it is at work.
 */
import { readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { YcsApiError, YcsClient } from '@ycs/client';
import {
  AcpExecutor,
  ClaudeHeadlessExecutor,
  CodexExecExecutor,
  type Executor,
  hasConsent,
  makeRoom,
  runWorker,
} from '@ycs/client/runtime';
import { AT_WORK, IDLE, KEY_ENDED, UP, type AppAiFile, keepStateIn } from './places';

const [file, state, work] = process.argv.slice(2) as [string, string, string];
keepStateIn(state);
const mine = JSON.parse(readFileSync(file, 'utf8')) as AppAiFile;
// Whoever starts it by hand has not asked its person.
if (!hasConsent(mine.ai)) process.exit(KEY_ENDED);

const executor: Executor =
  mine.ai === 'claude'
    ? new ClaudeHeadlessExecutor()
    : mine.ai === 'codex'
      ? new CodexExecExecutor()
      : new AcpExecutor(mine.ai);
const execute = executor.execute.bind(executor);
let answering = 0;
executor.execute = async (input) => {
  if (!answering++) console.log(AT_WORK);
  try {
    return await execute(input);
  } finally {
    if (!--answering) console.log(IDLE);
  }
};

const ac = new AbortController();
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => ac.abort());
// The app is gone without having said so.
process.stdin.on('end', () => ac.abort()).resume();

setTimeout(() => console.log(UP), 10_000).unref();
const client = new YcsClient({ baseUrl: mine.apiUrl, token: mine.token });
const worktreeRoot = join(work, 'worktrees');
try {
  await makeRoom(client, worktreeRoot).catch(() => []);
  const stats = await runWorker({
    client,
    agentId: mine.agentId,
    workerId: `${hostname()}:${process.pid}`,
    executor,
    workRoot: join(work, 'runs'),
    worktreeRoot,
    // Never in the person's own folders.
    cloneRoot: join(work, 'repositories'),
    signal: ac.signal,
    log: (l) => console.log(l),
  });
  process.exit(stats.revoked ? KEY_ENDED : 0);
} catch (e) {
  console.log(`stopped: ${(e as Error).message}`);
  process.exit(e instanceof YcsApiError && e.status === 401 ? KEY_ENDED : 1);
}
