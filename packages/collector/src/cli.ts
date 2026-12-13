import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_API_URL, YcsClient } from '@ycs/client';
import { handleHook, type HookConfig, type HookInput } from './hook';
import { hookOutput } from './output';

interface AgentSessionFile {
  apiUrl?: string;
  agentKey?: string;
  project?: string;
  provider?: string;
  token?: string;
}

function readAgentSession(worktree: string, apiUrl: string): AgentSessionFile {
  const file = process.env.YCS_SESSION_FILE ?? join(worktree, '.ycs', 'session.json');
  if (!existsSync(file)) return {};
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!parsed || typeof parsed !== 'object') return {};
  const session = parsed as AgentSessionFile;
  if (session.apiUrl?.replace(/\/$/, '') !== apiUrl.replace(/\/$/, '')) return {};
  if (session.token && statSync(file).mode & 0o077)
    throw new Error('agent session file permissions must be 0600');
  return session;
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
  const env = process.env;
  const apiUrl = env.YCS_API_URL ?? DEFAULT_API_URL;
  const url = new URL(apiUrl);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    throw new Error('remote collector credentials require an approved trusted server');
  if (!env.YCS_WORKTREE) throw new Error('YCS_WORKTREE is required');
  const session = readAgentSession(env.YCS_WORKTREE, apiUrl);
  const token = env.YCS_TOKEN ?? session.token;
  if (token && !token.startsWith('ycs_a_'))
    throw new Error('collector requires an agent credential; run ycs register first');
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
  const root = execFileSync('git', ['-C', config.worktree, 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  const result = await handleHook(input, config, root, new YcsClient({ baseUrl: apiUrl, token }));
  if (result.additionalContext)
    console.log(JSON.stringify(hookOutput(input.hook_event_name, result.additionalContext)));
}

main().catch((error: unknown) => {
  // Hook failures never block the coding agent. Do not echo input or API details.
  console.error(`YCS hook unavailable: ${error instanceof Error ? error.name : 'error'}`);
});
