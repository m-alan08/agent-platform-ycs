import type { AgentProvider, ConnectedApp, FollowedApp } from '@ycs/protocol';

export const APP_NAME: Record<ConnectedApp, string> = {
  chatgpt: 'ChatGPT app',
  claude: 'Claude app',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  grok: 'Grok',
  gemini: 'Gemini',
  other: 'Another app',
};

/** Built, but offered to nobody until its maker has said yes. Who has it already still sees it. */
export const NOT_OFFERED: ConnectedApp[] = ['cursor'];

/** The AIs that answer in chats from a person's own computer, and `ycs add` for each. */
export const OWN_AIS: Array<{
  name: string;
  add: string;
  provider: AgentProvider;
  app?: ConnectedApp;
}> = [
  { name: 'Claude', add: 'claude', provider: 'claude-code' },
  { name: 'ChatGPT', add: 'codex', provider: 'codex' },
  { name: 'Gemini', add: 'gemini', provider: 'other', app: 'gemini' },
  { name: 'Grok', add: 'grok', provider: 'other', app: 'grok' },
  { name: 'Cursor', add: 'cursor', provider: 'other', app: 'cursor' },
];

/** The name of an AI whose own app a chat is in. */
export const appName = (app: FollowedApp) => OWN_AIS.find((x) => x.add === app)!.name;

/** How to add the server in each app. Each ends on our approval page. */
export interface Guide {
  app: ConnectedApp;
  /** Runs in the provider's cloud, so it needs a server that is reachable from the internet. */
  web: boolean;
  /** What to copy: a command, a setting, or the address. */
  copy: string;
  /** One sentence. Everything else belongs in docs/connect-ai.md. */
  then: string;
  href?: string;
}

const NAME = 'agentycs';

export const guides = (url: string): Guide[] => [
  {
    app: 'chatgpt',
    web: true,
    copy: url,
    then: 'In ChatGPT, press +, choose “Add custom MCP server” and paste this.',
    href: 'https://chatgpt.com/plugins',
  },
  {
    app: 'claude',
    web: true,
    copy: url,
    then: 'In Claude, choose “Add custom connector” and paste this.',
    href: 'https://claude.ai/customize/connectors',
  },
  {
    app: 'claude-code',
    web: false,
    copy: `claude mcp add --transport http ${NAME} ${url}`,
    then: 'Run this in a terminal, then type /mcp in Claude Code.',
  },
  {
    app: 'codex',
    web: false,
    copy: `codex mcp add ${NAME} --url ${url}\ncodex mcp login ${NAME}`,
    then: 'Run this in a terminal.',
  },
  {
    app: 'cursor',
    web: false,
    copy: JSON.stringify({ mcpServers: { [NAME]: { url } } }, null, 2),
    then: 'Add this to ~/.cursor/mcp.json, then sign in from the MCP settings.',
  },
  {
    app: 'gemini',
    web: false,
    copy: `gemini mcp add --scope user --transport http ${NAME} ${url}`,
    then: `Run this in a terminal, then type /mcp auth ${NAME} in Gemini CLI.`,
  },
  {
    app: 'grok',
    web: true,
    copy: url,
    then: 'In Grok, add a custom connector and paste this.',
    href: 'https://grok.com',
  },
  { app: 'other', web: false, copy: url, then: 'Add this address as an MCP server.' },
];

/** True when only programs on this computer can reach the address. */
export const isLocalOnly = (url: string) =>
  ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);
