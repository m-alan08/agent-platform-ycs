import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { DEFAULT_API_URL, YcsClient } from '@ycs/client';
import { agentCredential } from '@ycs/client/node';
import { handleHook, type HookConfig, type HookInput } from './hook';
import { hookOutput } from './output';

type Stage = 'input' | 'credential' | 'config' | 'git' | 'backend';
let stage: Stage = 'input';

/** Fixed labels only: hook stderr must not echo credentials, URLs, or provider input. */
function failureLabel(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  const safeCode = typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,30}$/.test(code)
    ? ` code=${code}` : '';
  return `stage=${stage} type=${error instanceof Error ? error.name : 'unknown'}${safeCode}`;
}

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
  stage = 'credential';
  const env = process.env;
  const apiUrl = env.YCS_API_URL ?? DEFAULT_API_URL;
  if (!env.YCS_WORKTREE) throw new Error('YCS_WORKTREE is required');
  // Loopback, or an https server a human trusted on this machine; agent credentials only.
  const cred = agentCredential({
    apiUrl,
    sessionFile: env.YCS_SESSION_FILE ?? join(env.YCS_WORKTREE, '.ycs', 'session.json'),
  });
  const session: { agentKey?: string; token?: string } = cred.session ?? {};
  const token = cred.token;
  stage = 'config';
  const required = [
    'YCS_PROJECT',
    'YCS_REPOSITORY',
    'YCS_WORKTREE',
    'YCS_AGENT_NAME',
    'YCS_DEVELOPER_HANDLE',
    'YCS_PROVIDER',
  ] as const;
  if (required.some((key) => !env[key]) || !(env.YCS_AGENT_KEY ?? session.agentKey))
    throw new Error('YCS hook configuration incomplete');
  if (
    session.token &&
    token === session.token &&
    env.YCS_AGENT_KEY &&
    env.YCS_AGENT_KEY !== session.agentKey
  )
    throw new Error('agent key does not match worktree session credential');
  const provider = env.YCS_PROVIDER;
  if (provider !== 'claude-code' && provider !== 'codex') throw new Error('invalid YCS_PROVIDER');
  const config: HookConfig = {
    provider,
    project: env.YCS_PROJECT!,
    repository: env.YCS_REPOSITORY!,
    worktree: env.YCS_WORKTREE!,
    agentKey: (env.YCS_AGENT_KEY ?? session.agentKey)!,
    agentName: env.YCS_AGENT_NAME!,
    developerHandle: env.YCS_DEVELOPER_HANDLE!,
    origin: env.YCS_ORIGIN === 'test_client' ? 'test_client' : 'live',
  };
  stage = 'git';
  const root = execFileSync('git', ['-C', config.worktree, 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  stage = 'backend';
  const result = await handleHook(input, config, root, new YcsClient({ baseUrl: apiUrl, token }));
  if (result.additionalContext)
    console.log(JSON.stringify(hookOutput(input.hook_event_name, result.additionalContext)));
}

main().catch((error: unknown) => {
  // Hook failures never block the coding agent. Do not echo input or API details.
  console.error(`YCS hook unavailable: ${failureLabel(error)}`);
});
