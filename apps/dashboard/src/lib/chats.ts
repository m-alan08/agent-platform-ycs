import type { AgentUsage, AnswerStep, Chat, ChatAi, ChatEntry, ChatStatus } from '@ycs/protocol';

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
      if (s.outdated) return 'Update Agentycs on your computer to use files.';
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

/** Who answers next. Null: Auto. `extraCostOk`: they agreed that this model costs extra. */
export type Pick = {
  agentId: string;
  model?: string | undefined;
  effort?: string | undefined;
  extraCostOk?: boolean | undefined;
} | null;

/** Drops what is no longer on offer: a removed AI, a retired model, a level it does not accept. */
export function validPick(pick: Pick, ais: ChatAi[]): Pick {
  const ai = ais.find((a) => a.id === pick?.agentId);
  if (!pick || !ai) return null;
  const m = ai.models?.find((x) => x.id === pick.model);
  if (!m || (m.extraCost && !pick.extraCostOk)) return { agentId: ai.id };
  return {
    agentId: ai.id,
    model: m.id,
    ...(pick.effort && m.efforts.includes(pick.effort) ? { effort: pick.effort } : {}),
    ...(m.extraCost ? { extraCostOk: true } : {}),
  };
}

/** What a chat goes on with. An AI at its limit leaves the choice to the server. */
export function pickOf(chat: Chat, ais: ChatAi[]): Pick {
  const ai = ais.find((a) => a.id === chat.agentId);
  return !ai || ai.usage?.state === 'limited'
    ? null
    : validPick({ agentId: ai.id, ...chat.picks?.[ai.id] }, ais);
}

const words = (id: string) => id[0]!.toUpperCase() + id.slice(1);
/** The provider's own names for its levels, readable. */
export const effortName = (id: string) => (id === 'xhigh' ? 'Extra high' : words(id));

/** On the button: the model, or the AI when it is its usual one. */
export function pickName(pick: Pick, ais: ChatAi[]): string {
  const ai = ais.find((a) => a.id === pick?.agentId);
  if (!pick || !ai) return 'Auto';
  const m = ai.models?.find((x) => x.id === pick.model);
  const name = m && !m.isDefault ? m.name : ai.name;
  return pick.effort ? `${name} ${effortName(pick.effort)}` : name;
}

/** "12s", "2m 5s". */
export const seconds = (n: number) => (n < 60 ? `${n}s` : `${Math.floor(n / 60)}m ${n % 60}s`);

/** One thing an AI did, as a sentence without its end. */
export function stepText({ kind, text }: AnswerStep): string {
  switch (kind) {
    case 'search':
      return `Searched the web for “${text}”`;
    case 'page':
      return `Opened ${text.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}`;
    case 'code':
      return `Ran code: ${text}`;
    case 'file':
      return `Wrote ${text}`;
  }
}

/** Which of a person's AIs makes a picture now, or why none does. */
export function drawer(ais: ChatAi[]): ChatAi | string {
  const able = ais.filter((a) => a.draws);
  const ready = able.find((a) => a.usage?.state !== 'limited');
  if (ready) return ready;
  return able[0]
    ? `Pictures need ${able[0].name}, ${usageNote(able[0].usage)}.`
    : 'Pictures need ChatGPT.';
}
