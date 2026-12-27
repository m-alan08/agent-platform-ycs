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
  type OwnQuestion,
  agreedTo,
  earlierChats,
  forgetRight,
  hasConsent,
  makeRoom,
  runWorker,
  untilAgreed,
} from '@ycs/client/runtime';
import {
  ASKS,
  AT_WORK,
  type AppAiFile,
  EARLIER,
  IDLE,
  KEY_ENDED,
  NOT_ODD,
  ODD,
  UP,
  keepStateIn,
} from './places';

const [file, state, work, only] = process.argv.slice(2) as [string, string, string, string?];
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
let answering = 0;
const seen =
  <I, O>(answer: (input: I) => Promise<O>) =>
  async (input: I): Promise<O> => {
    if (!answering++) console.log(AT_WORK);
    try {
      return await answer(input);
    } finally {
      if (!--answering) console.log(IDLE);
    }
  };
executor.execute = seen(executor.execute.bind(executor));
const { own } = executor;
if (own) own.answer = seen(own.answer.bind(own));
const asks = (q: OwnQuestion) => console.log(ASKS + JSON.stringify(q));
if (!only && own && agreedTo(mine.ai, 'setup') === undefined) asks({ right: 'setup' });

const ac = new AbortController();
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => ac.abort());
// The app is gone without having said so.
process.stdin.on('end', () => ac.abort()).resume();

setTimeout(() => console.log(UP), 10_000).unref();
const client = new YcsClient({ baseUrl: mine.apiUrl, token: mine.token });
const worktreeRoot = join(work, 'worktrees');
const o: Parameters<typeof runWorker>[0] = {
  client,
  agentId: mine.agentId,
  workerId: `${hostname()}:${process.pid}`,
  executor,
  workRoot: join(work, 'runs'),
  worktreeRoot,
  // Never in the person's own folders.
  cloneRoot: join(work, 'repositories'),
  own: {
    agreed: (right) => agreedTo(mine.ai, right),
    ask: (q, signal) => {
      // They chose that mode again, so an earlier no is not the last word.
      if (q.right === 'unasked') forgetRight(mine.ai, q.right);
      asks(q);
      return untilAgreed(mine.ai, q.right, signal);
    },
    odd: (yes) => console.log(yes ? ODD : NOT_ODD),
  },
  signal: ac.signal,
  log: (l) => console.log(l),
};
if (only === 'earlier') {
  const all = await earlierChats(o);
  await new Promise<void>((r) =>
    process.stdout.write(`${EARLIER}${JSON.stringify(all)}\n`, () => r()),
  );
  process.exit(0);
}
try {
  await makeRoom(client, worktreeRoot).catch(() => []);
  const stats = await runWorker(o);
  process.exit(stats.revoked ? KEY_ENDED : 0);
} catch (e) {
  console.log(`stopped: ${(e as Error).message}`);
  process.exit(e instanceof YcsApiError && e.status === 401 ? KEY_ENDED : 1);
}
