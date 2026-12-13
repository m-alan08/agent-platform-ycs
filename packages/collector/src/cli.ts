import { execFileSync } from 'node:child_process';
import { YcsClient } from '@ycs/client';
import { handleHook, type HookConfig, type HookInput } from './hook';

async function main(): Promise<void> {
  const text = await new Promise<string>((resolve, reject) => {
    let value = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => {
      value += chunk;
      if (value.length > 1024 * 1024) reject(new Error('hook input too large'));
    });
    process.stdin.on('end', () => resolve(value));
    process.stdin.on('error', reject);
  });
  const input: HookInput = JSON.parse(text);
  const env = process.env;
  const required = [
    'YCS_PROJECT',
    'YCS_REPOSITORY',
    'YCS_WORKTREE',
    'YCS_AGENT_KEY',
    'YCS_AGENT_NAME',
    'YCS_DEVELOPER_HANDLE',
    'YCS_PROVIDER',
  ] as const;
  if (required.some((key) => !env[key])) throw new Error('YCS hook configuration incomplete');
  const provider = env.YCS_PROVIDER;
  if (provider !== 'claude-code' && provider !== 'codex') throw new Error('invalid YCS_PROVIDER');
  const config: HookConfig = {
    provider,
    project: env.YCS_PROJECT!,
    repository: env.YCS_REPOSITORY!,
    worktree: env.YCS_WORKTREE!,
    agentKey: env.YCS_AGENT_KEY!,
    agentName: env.YCS_AGENT_NAME!,
    developerHandle: env.YCS_DEVELOPER_HANDLE!,
    origin: env.YCS_ORIGIN === 'test_client' ? 'test_client' : 'live',
  };
  const root = execFileSync('git', ['-C', config.worktree, 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  const result = await handleHook(input, config, root, new YcsClient({ baseUrl: env.YCS_API_URL }));
  if (result.additionalContext)
    console.log(JSON.stringify({ additionalContext: result.additionalContext }));
}

main().catch((error: unknown) => {
  // Hook failures never block the coding agent. Do not echo input or API details.
  console.error(`YCS hook unavailable: ${error instanceof Error ? error.name : 'error'}`);
});
