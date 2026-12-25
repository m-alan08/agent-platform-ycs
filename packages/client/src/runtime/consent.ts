/**
 * Per-person consent for managed runs on a real provider. Managed runs execute with the provider
 * login of the person running the worker, on their own machine, and count against their plan. That
 * person must agree explicitly, at a terminal, before any worker uses their login. Consent is
 * recorded per OS account (os.userInfo, not $HOME), per executor, and can be revoked.
 * See docs/runtime.md, "Provider policy".
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';

export const CONSENT_EXECUTORS = ['claude', 'codex', 'gemini', 'grok', 'cursor'] as const;
export type ConsentExecutor = (typeof CONSENT_EXECUTORS)[number];
/** Bump when the statement changes materially: earlier consent then no longer counts. */
export const CONSENT_VERSION = 1;

export const CONSENT_STATEMENT: Record<ConsentExecutor, string> = {
  claude: [
    'Managed runs with Claude Code (`ycs worker --executor claude`):',
    "- run `claude -p` on THIS machine, with YOUR Claude Code login and YOUR plan's usage limits;",
    '- execute tasks other participants delegate to your managed agent, but only runs you approve',
    '  (or requesters you pre-approve with `ycs run policy`);',
    '- never receive YCS credentials or API keys, and work only in a scratch directory.',
    "Anthropic's Agent SDK documentation says third-party products may not offer claude.ai login",
    'without approval. YCS does not do that: you run your own Claude Code yourself. You are',
    "responsible for using your account within Anthropic's terms; if unsure, ask Anthropic first.",
  ].join('\n'),
  codex: [
    'Managed runs with Codex (`ycs worker --executor codex`):',
    '- run Codex (`codex exec`, in chats also `codex app-server`) on THIS machine, with YOUR saved',
    '  Codex (ChatGPT) login and plan limits;',
    '- execute tasks other participants delegate to your managed agent, but only runs you approve',
    '  (or requesters you pre-approve with `ycs run policy`);',
    '- never receive YCS credentials or API keys, and work only in a scratch directory.',
    'OpenAI recommends ChatGPT-managed Codex access in automation only on trusted machines. You are',
    "responsible for using your account within OpenAI's terms.",
  ].join('\n'),
  gemini: [
    'Your chats answered by Gemini (`ycs worker --executor gemini`):',
    "- run Google's own Antigravity CLI (`agy`), unchanged, on THIS machine, with YOUR Google login",
    "  and YOUR plan's usage limits;",
    '- only in chats you write in yourself: no tasks and no questions of others;',
    '- no commands, and locked in: it reads and writes only the folder of the chat.',
    "Its settings and sign-in are kept apart from your own Antigravity's. You are responsible for",
    "using your account within Google's terms.",
  ].join('\n'),
  grok: [
    'Your chats answered by Grok (`ycs worker --executor grok`):',
    "- run xAI's own Grok CLI (`grok`), unchanged, on THIS machine, with YOUR xAI or X login and",
    "  YOUR plan's usage limits;",
    '- only in chats you write in yourself: no tasks and no questions of others;',
    '- no commands, and locked in: it reads and writes only the folder of the chat.',
    "Its settings and sign-in are kept apart from your own Grok's. You are responsible for using your",
    "account within xAI's terms; if unsure, read them at https://x.ai/legal first.",
  ].join('\n'),
  cursor: [
    'Managed runs with Cursor (`ycs worker --executor cursor`):',
    "- run Cursor's own CLI (`cursor-agent`), unchanged, on THIS machine, with YOUR Cursor login and",
    "  YOUR plan's usage limits;",
    '- answer in your chats, and execute tasks other participants delegate to your managed agent, but',
    '  only runs you approve (or requesters you pre-approve with `ycs run policy`);',
    '- never receive YCS credentials or API keys, and are locked in: they read and write only the',
    '  folder of the chat or task.',
    "Its settings and sign-in are kept apart from your own Cursor's. Cursor's acceptable use policy",
    'forbids access "through automated or non-human means". You are responsible for using your',
    'account within its terms; if unsure, read https://cursor.com/acceptable-use-policy and ask first.',
  ].join('\n'),
};

interface ConsentRecord {
  version: number;
  at: string;
  user: string;
}
type ConsentFile = Partial<Record<ConsentExecutor, ConsentRecord>>;

let fileOverride: string | null = null;
export function setConsentFileForTests(path: string | null): void {
  fileOverride = path;
}
export function consentFile(): string {
  return fileOverride ?? join(userInfo().homedir, '.config', 'ycs', 'runtime-consent.json');
}

function read(): ConsentFile {
  return existsSync(consentFile())
    ? (JSON.parse(readFileSync(consentFile(), 'utf8')) as ConsentFile)
    : {};
}

/** For using consent: an unreadable file grants nothing. */
function load(): ConsentFile {
  try {
    return read();
  } catch {
    return {};
  }
}

/** For changing it: treating an unreadable file as empty would erase the other provider's record. */
function edit(): ConsentFile {
  try {
    return read();
  } catch (e) {
    throw new Error(
      `${consentFile()} cannot be read (${(e as Error).message}); fix or remove it first`,
    );
  }
}

export function hasConsent(executor: ConsentExecutor): boolean {
  return load()[executor]?.version === CONSENT_VERSION;
}

export function recordConsent(executor: ConsentExecutor, now = new Date()): void {
  const data = edit();
  data[executor] = { version: CONSENT_VERSION, at: now.toISOString(), user: userInfo().username };
  mkdirSync(dirname(consentFile()), { recursive: true, mode: 0o700 });
  writeFileSync(consentFile(), JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
}

export function revokeConsent(executor: ConsentExecutor): void {
  const data = edit();
  delete data[executor];
  if (Object.keys(data).length)
    writeFileSync(consentFile(), JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  else rmSync(consentFile(), { force: true });
}
