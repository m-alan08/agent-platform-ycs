import type { AgentSetup } from '@ycs/protocol';

const KEY = 'ycs.chat.modes';

/** As in Claude's own apps: the next chat starts as the last one, but never planning or without asking. */
const LASTING = new Set(['default', 'acceptEdits', 'auto']);
const isClaude = (modes: AgentSetup['modes']) => modes.some((m) => m.id === 'acceptEdits');

function all(): Record<string, string> {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? 'null') as Record<string, string>) ?? {};
  } catch {
    return {};
  }
}

export function rememberMode(agentId: string, modes: AgentSetup['modes'], mode: string): void {
  if (!isClaude(modes) || !LASTING.has(mode)) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...all(), [agentId]: mode }));
  } catch {
    // Only this page knows it then.
  }
}

/** The one that was chosen last for this AI, if it is still there. */
export function lastMode(agentId: string, modes: AgentSetup['modes']): string | undefined {
  const mode = all()[agentId];
  return isClaude(modes) && mode && LASTING.has(mode) && modes.some((m) => m.id === mode)
    ? mode
    : undefined;
}

/**
 * Its own name. Google's program does not ask about changed files in "Default", though its terminal
 * app does (docs/limitations.md): that is said here until it asks.
 */
export const modeName = (m: AgentSetup['modes'][number], modes: AgentSetup['modes']): string =>
  m.id === 'default' && modes.some((x) => x.id === 'accept-edits')
    ? `${m.name} (changes files without asking)`
    : m.name;
