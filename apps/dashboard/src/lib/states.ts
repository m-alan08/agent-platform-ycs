import type { AgentProvider, ChatStatus, ConnectedApp } from '@ycs/protocol';

/**
 * How a piece of work stands, for the whole dashboard. Each is read off what the server says and
 * never guessed: nothing here knows of a percentage or of a time that is left.
 */
export type Standing =
  /** An AI is at it now. */
  | 'working'
  /** Nobody has to do anything: it begins or goes on by itself. */
  | 'waiting'
  /** It does not go on until a person does something. */
  | 'needs'
  | 'failed';

/** Null when there is nothing to tell: answered, or stopped by its person. */
export function standingOf(s: ChatStatus): Standing | null {
  if (s.state === 'failed' || s.computer === 'failed') return 'failed';
  if (s.asks || s.paused || s.computer === 'signed_out' || s.state === 'unavailable')
    return 'needs';
  if (s.state === 'working') return 'working';
  if (s.state === 'queued') return s.offline && !s.computer ? 'needs' : 'waiting';
  return s.state === 'limited' ? 'waiting' : null;
}

export const STANDING_LABEL: Record<Standing, string> = {
  working: 'Working',
  waiting: 'Waiting',
  needs: 'Needs you',
  failed: 'Failed',
};

/** The colour of an AI: its text class. */
export function inkOf(a: { provider?: AgentProvider; app?: ConnectedApp } | undefined): string {
  if (a?.provider === 'claude-code') return 'text-claude';
  if (a?.provider === 'codex') return 'text-codex';
  if (a?.app === 'grok') return 'text-grok';
  return a?.app === 'gemini' ? 'text-gemini' : 'text-fg';
}
