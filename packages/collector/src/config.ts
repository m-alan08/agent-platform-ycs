import { join } from 'node:path';
import { DEFAULT_API_URL, YcsClient, type ClientOptions } from '@ycs/client';
import { agentCredential } from '@ycs/client/node';
import type { HookStage } from './diagnostic';
import type { HookConfig } from './hook';

export async function readStdin(): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let value = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => {
      value += chunk;
      if (value.length > 1024 * 1024) reject(new Error('hook input too large'));
    });
    process.stdin.on('end', () => resolve(value));
    process.stdin.on('error', reject);
  });
}

/** Identity and connection of this worktree's agent, from the environment and its session file. */
export function loadCollector(
  env: NodeJS.ProcessEnv,
  onStage: (stage: HookStage) => void,
  options: Pick<ClientOptions, 'retries'> = {},
): { config: HookConfig; client: YcsClient; agentId?: string } {
  onStage('credential');
  const apiUrl = env.YCS_API_URL ?? DEFAULT_API_URL;
  if (!env.YCS_WORKTREE) throw new Error('YCS_WORKTREE is required');
  // Loopback, or an https server a human trusted on this machine; agent credentials only.
  const cred = agentCredential({
    apiUrl,
    sessionFile: env.YCS_SESSION_FILE ?? join(env.YCS_WORKTREE, '.ycs', 'session.json'),
  });
  const session: { agentKey?: string; agentId?: string; token?: string } = cred.session ?? {};
  const token = cred.token;
  onStage('config');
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
  return {
    config,
    client: new YcsClient({ baseUrl: apiUrl, token, ...options }),
    ...(session.agentId && config.agentKey === session.agentKey
      ? { agentId: session.agentId }
      : {}),
  };
}
