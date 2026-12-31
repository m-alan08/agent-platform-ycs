/**
 * A worker in a process of its own whose provider is a real program, for tests that kill it. The
 * program is the node script in YCS_TEST_PROVIDER. No model is called.
 */
import { YcsClient } from '../../packages/client/src';
import { type Executor, runProcess, runWorker } from '../../packages/client/src/runtime';

const { YCS_API_URL, YCS_TEST_AGENT, YCS_TEST_WORK, YCS_TEST_PROVIDER } = process.env;
const executor: Executor = {
  name: 'stand-in',
  execute: async (input) => {
    await runProcess(process.execPath, ['-e', YCS_TEST_PROVIDER!], {
      cwd: input.workdir,
      signal: input.signal,
      timeoutMs: 120_000,
    });
    return {
      provider: 'stand-in',
      output: {
        acknowledged: true,
        outcome: 'completed',
        summary: 'A stand-in program ran (no model was called).',
      },
    };
  },
};
const stats = await runWorker({
  client: new YcsClient({ baseUrl: YCS_API_URL! }),
  agentId: YCS_TEST_AGENT!,
  workerId: `test:${process.pid}`,
  executor,
  workRoot: YCS_TEST_WORK!,
  leaseSeconds: 10,
  exitWhenIdle: true,
  maxRuns: 1,
  log: (l) => console.log(l),
});
console.log(JSON.stringify(stats));
