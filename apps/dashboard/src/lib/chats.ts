import type { AgentUsage, ChatEntry, ChatStatus } from '@ycs/protocol';

/** "6:00 PM" today, "Mon 6:00 PM" within a week, else the date. */
export function when(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return time;
  if (Math.abs(d.getTime() - now.getTime()) < 6 * 24 * 3_600_000)
    return `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** What is left, in a few words. Nothing when nobody has reported it. */
export function usageNote(u: AgentUsage | null): string {
  if (!u) return '';
  if (u.state === 'limited') return u.resetsAt ? `back ${when(u.resetsAt)}` : 'at its limit';
  return u.usedPercent === null ? '' : `${Math.round(100 - u.usedPercent)}% left`;
}

/** What is happening now, in one sentence. Null when the answer is there. */
export function stateLine(s: ChatStatus): string | null {
  const name = s.agentName ?? 'The AI';
  switch (s.state) {
    case 'queued':
      return `Waiting for ${name}`;
    case 'working':
      return `${name} is working`;
    case 'limited':
      return `${name} reached its limit. It continues ${s.until ? `at ${when(s.until)}` : 'when the limit resets'}.`;
    case 'unavailable':
      return `${name} could not start. Check that it is installed and signed in on your computer.`;
    case 'failed':
      return `${name} could not answer.`;
    case 'stopped':
      return 'Stopped';
    case 'done':
      return null;
  }
}

export const isBusy = (s: ChatStatus) => s.state === 'queued' || s.state === 'working';

/** The teammates' chats that this message told the AI about and no earlier one did. */
export function newTeammates(entries: ChatEntry[], index: number) {
  const e = entries[index];
  if (e?.type !== 'message') return [];
  const before = new Set(
    entries
      .slice(0, index)
      .flatMap((x) => (x.type === 'message' ? x.teammates.map((t) => t.chatId) : [])),
  );
  return e.teammates.filter((t) => !before.has(t.chatId));
}

/** Who can read a chat, in one line. On a shared server the founder reads every project. */
export const readers = (project: string, shared: boolean) =>
  `Everyone in ${project}${shared ? ' and the founder' : ''} can read this chat.`;
