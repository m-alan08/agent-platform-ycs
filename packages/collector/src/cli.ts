import { execFileSync } from 'node:child_process';
import { loadCollector, readStdin } from './config';
import { failureLabel, type HookStage } from './diagnostic';
import { handleHook, type HookInput } from './hook';
import { hookOutput } from './output';

let stage: HookStage = 'input';

async function main(): Promise<void> {
  const input: HookInput = JSON.parse(await readStdin());
  const { config, client } = loadCollector(process.env, (s) => (stage = s));
  stage = 'git';
  const root = execFileSync('git', ['-C', config.worktree, 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  stage = 'backend';
  const result = await handleHook(input, config, root, client);
  if (result.additionalContext)
    console.log(JSON.stringify(hookOutput(input.hook_event_name, result.additionalContext)));
}

main().catch((error: unknown) => {
  // Hook failures never block the coding agent. Do not echo input or API details.
  console.error(`YCS hook unavailable: ${failureLabel(error, stage)}`);
});
