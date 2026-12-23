import { loadCollector, readStdin } from './config';
import { failureLabel, type HookStage } from './diagnostic';
import { handleStatusLine } from './usage';

let stage: HookStage = 'input';

async function main(): Promise<void> {
  const input: unknown = JSON.parse(await readStdin());
  // No retries: the next answer reports again.
  const { config, client, agentId } = loadCollector(process.env, (s) => (stage = s), {
    retries: 0,
  });
  stage = 'backend';
  console.log(await handleStatusLine(input, config, client, agentId));
}

main().catch((error: unknown) => {
  // The status line stays usable; do not echo input or API details.
  console.log('YCS unavailable');
  console.error(`YCS status line unavailable: ${failureLabel(error, stage)}`);
});
