import type { ConnectedApp } from '@ycs/protocol';

export const APP_NAME: Record<ConnectedApp, string> = {
  chatgpt: 'ChatGPT',
  claude: 'Claude',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  cursor: 'Cursor',
  grok: 'Grok',
  gemini: 'Gemini',
  other: 'Another app',
};

export interface Guide {
  app: ConnectedApp;
  /** Runs in the provider's cloud, so it needs a server that is reachable from the internet. */
  web: boolean;
  steps: string[];
  code?: string;
}

const NAME = 'agentycs';

/** How to add the server in each app. Each ends on our approval page. */
export const guides = (url: string): Guide[] => [
  {
    app: 'claude-code',
    web: false,
    steps: ['Run this in a terminal.', 'In Claude Code, type /mcp and choose agentycs to sign in.'],
    code: `claude mcp add --transport http ${NAME} ${url}`,
  },
  {
    app: 'codex',
    web: false,
    steps: ['Run both commands. The second one opens your browser.'],
    code: `codex mcp add ${NAME} --url ${url}\ncodex mcp login ${NAME}`,
  },
  {
    app: 'cursor',
    web: false,
    steps: [
      'Add this to ~/.cursor/mcp.json, next to any servers already there.',
      'In Cursor, open the MCP settings and sign in to agentycs.',
    ],
    code: JSON.stringify({ mcpServers: { [NAME]: { url } } }, null, 2),
  },
  {
    app: 'gemini',
    web: false,
    steps: [
      'Run this in a terminal.',
      `In Gemini CLI, type /mcp auth ${NAME} to sign in in your browser.`,
    ],
    code: `gemini mcp add --scope user --transport http ${NAME} ${url}`,
  },
  {
    app: 'chatgpt',
    web: true,
    steps: [
      'Open chatgpt.com/plugins, select the plus button, then “Add custom MCP server”.',
      'Paste the address above, choose OAuth, and approve on our page.',
      'Your ChatGPT workspace may not allow custom servers. Ask its admin if the option is missing.',
    ],
  },
  {
    app: 'claude',
    web: true,
    steps: [
      'Open claude.ai/customize/connectors, then “Add” and “Add custom connector”.',
      'Paste the address above, choose OAuth, then “Connect” and approve on our page.',
      'In a Team or Enterprise plan, an owner has to add it first.',
    ],
  },
  {
    app: 'grok',
    web: true,
    steps: [
      'Open the connectors settings on grok.com and add a custom connector.',
      'Paste the address above and approve on our page.',
    ],
  },
  {
    app: 'other',
    web: false,
    steps: [
      'Any app that supports remote MCP servers with OAuth works. Add the address above as an HTTP server.',
    ],
  },
];

/** True when only programs on this computer can reach the address. */
export const isLocalOnly = (url: string) =>
  ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);
