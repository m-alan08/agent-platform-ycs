/** Which AI app a client is, how sure we are, and where it sends the person back to. */
import type { ConnectedApp } from '@ycs/protocol';

/** Domains only the provider itself can answer on (none hosts pages of its users). */
const PROVIDERS: Array<{ app: ConnectedApp; also?: ConnectedApp; domains: string[] }> = [
  { app: 'chatgpt', also: 'codex', domains: ['chatgpt.com', 'openai.com'] },
  { app: 'claude', also: 'claude-code', domains: ['claude.ai', 'claude.com', 'anthropic.com'] },
  { app: 'cursor', domains: ['cursor.com', 'cursor.sh'] },
  { app: 'grok', domains: ['grok.com', 'x.ai'] },
  { app: 'gemini', domains: ['gemini.google.com'] },
];
const NAMES: Array<[RegExp, ConnectedApp]> = [
  [/claude[\s_-]*code/i, 'claude-code'],
  [/claude/i, 'claude'],
  [/codex/i, 'codex'],
  [/chat\s*gpt|openai/i, 'chatgpt'],
  [/cursor/i, 'cursor'],
  [/grok/i, 'grok'],
  [/gemini/i, 'gemini'],
];
const LABELS: Record<Exclude<ConnectedApp, 'other'>, string> = {
  chatgpt: 'ChatGPT',
  claude: 'Claude',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  grok: 'Grok',
  gemini: 'Gemini',
};

export interface AppIdentity {
  app: ConnectedApp;
  /** What the app calls itself: cleaned and shortened, still to be escaped. */
  name: string;
  /** The app's client document or its callback is on the provider's own domain. */
  verified: boolean;
  /** Where the answer goes; `local`: to a program on the person's own computer. */
  callback: { host: string; local: boolean };
}

/** One line without invisible or direction-changing characters, which could disguise a name. */
const clean = (s: string) => {
  const chars = [...s.replace(/[\p{C}\p{Z}]+/gu, ' ').trim()];
  return chars.length > 60 ? `${chars.slice(0, 59).join('')}…` : chars.join('');
};

export function identifyApp(o: {
  clientId: string;
  clientName: string | undefined;
  redirectUri: string;
}): AppIdentity {
  const to = new URL(o.redirectUri);
  // Only an https address says who is behind it.
  const hosts = [o.clientId, o.redirectUri]
    .filter((u) => u.startsWith('https://') && URL.canParse(u))
    .map((u) => new URL(u).hostname);
  const owner = PROVIDERS.find((p) =>
    p.domains.some((d) => hosts.some((h) => h === d || h.endsWith(`.${d}`))),
  );
  const claimed = NAMES.find(([re]) => re.test(o.clientName ?? ''))?.[1] ?? 'other';
  const app = owner ? (claimed === owner.also ? claimed : owner.app) : claimed;
  return {
    app,
    name: owner && app !== 'other' ? LABELS[app] : clean(o.clientName ?? '') || 'An unnamed app',
    verified: !!owner,
    callback: { host: to.host || to.protocol.slice(0, -1), local: to.protocol !== 'https:' },
  };
}
