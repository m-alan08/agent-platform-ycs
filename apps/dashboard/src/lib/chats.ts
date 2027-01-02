import { MAX_CONTINUES, stepText } from '@ycs/protocol';
import type {
  AgentQuestion,
  AnswerStep,
  AgentUsage,
  Chat,
  ChatAi,
  ChatBrief,
  ChatChanges,
  ChatEntry,
  ChatOverlap,
  ChatReview,
  ChatReviewer,
  ChatStatus,
  ReviewFinding,
} from '@ycs/protocol';
import { STANDING_LABEL, type Standing, standingOf } from './states';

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
  if (u.usedPercent === null) return '';
  const week = u.windows?.some((w) => w.kind === 'week' && w.usedPercent === u.usedPercent);
  return `${left(u.usedPercent)}% left${week ? ' this week' : ''}`;
}

const left = (used: number) => Math.round(100 - used);

/** Each limit of the plan on its own, where there is room for it. */
export function usageNotes(u: AgentUsage | null): string {
  const of = (kind: string) => u?.windows?.find((w) => w.kind === kind);
  const [now, week] = [of('five_hour'), of('week')];
  if (!u || u.state === 'limited' || !now || !week) return usageNote(u);
  return `${left(now.usedPercent)}% left, ${left(week.usedPercent)}% this week`;
}

/** What is happening now, in one sentence. Null when the answer is there. */
export function stateLine(s: ChatStatus, now = new Date()): string | null {
  const name = s.agentName ?? 'The AI';
  if (s.computer === 'signed_out') return `Sign in to ${name} again`;
  switch (s.state) {
    case 'queued':
      if (s.paused) return `${name} waits for an answer`;
      if (s.computer === 'starting') return 'Your computer is starting';
      if (s.computer === 'failed') return 'Your computer did not start';
      if (s.offline) return `Turn on your computer to go on with ${name}`;
      if (s.until) return `${name} gets too many requests now. It tries again at ${when(s.until)}.`;
      return `Waiting for ${name} to start`;
    case 'working':
      if (s.asks) return `${name} asks you something`;
      return s.elsewhere ? `${name} is working in its own app` : `${name} is working`;
    case 'limited':
      // Every AI of theirs is at its limit: who is back first. Without a known time none is named.
      if (s.continues?.at)
        return Date.parse(s.continues.at) > now.getTime()
          ? `Continues with ${s.continues.agentName} at ${when(s.continues.at, now)}`
          : `Continues with ${s.continues.agentName}`;
      if (s.continues) return 'Waits for room';
      return `${name} reached its limit. It continues ${s.until ? `at ${when(s.until)}` : 'when the limit resets'}.`;
    case 'unavailable':
      if (s.outdated) return 'Update Agentycs on your computer to use files.';
      return `${name} could not start. Check that it is installed and signed in on your computer.`;
    case 'failed':
      return `${name} could not answer.`;
    case 'stopped':
      return s.gaveUp ? `Stopped after ${MAX_CONTINUES} tries at the limit` : 'Stopped';
    case 'done':
      return null;
  }
}

export const isBusy = (s: ChatStatus) => s.state === 'queued' || s.state === 'working';

/**
 * The mark of a chat in a list, and what a screen reader hears for it. Null: nothing to tell.
 * `stale`: the server cannot be reached, so what was at work is not said to be at work now.
 */
export function markOf(
  s: ChatStatus,
  o: { mine: boolean; owner: string; stale?: boolean },
): { standing: Standing; label: string } | null {
  const standing = standingOf(s);
  if (!standing) return null;
  if (standing === 'working' && o.stale) return { standing: 'waiting', label: 'Was working' };
  if (standing !== 'needs') return { standing, label: STANDING_LABEL[standing] };
  const who = o.mine ? 'you' : o.owner;
  if (s.paused) return { standing, label: 'Waits for an answer' };
  return { standing, label: s.asks ? `Asks ${who} something` : `Needs ${who}` };
}

/** Whether the seconds since the last thing count on the screen: only while nobody has to act. */
export function counts(s: ChatStatus): boolean {
  const standing = standingOf(s);
  return isBusy(s) && (standing === 'working' || standing === 'waiting');
}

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

/** Whose work meets this chat's, before the name of theirs. */
export function meets({ ownerName, files, clashes, working, issue }: ChatOverlap): string {
  if (clashes?.length) return `${ownerName}’s AI changed the same lines of ${someOf(clashes)}`;
  if (!files.length && issue) return `${ownerName} started a chat on issue #${issue} too`;
  if (!files.length) return `${ownerName} may be working on the same thing`;
  return `${ownerName}’s AI ${working ? 'is changing' : 'changed'} ${someOf(files)} too`;
}

export const someOf = (files: string[]) =>
  files.length > 2 ? `${files[0]} and ${files.length - 1} more` : files.join(' and ');

const isOwn = (q: AgentQuestion) => q.fromOwner.id === q.toOwner?.id;

/** A person asked it themselves, in a channel or of "who knows" a path: the name is theirs, not an AI's. */
const askedByPerson = (q: AgentQuestion) => !!q.post || q.fromName === q.fromOwner.name;

export const asks = (q: AgentQuestion, received: boolean) =>
  askedByPerson(q)
    ? `${q.fromOwner.name} asks${received ? '' : ` ${q.toOwner?.name ?? 'a teammate'}`}`
    : isOwn(q)
      ? `${q.fromName} asks ${received ? 'from ' : ''}another chat`
      : received
        ? `${q.fromOwner.name}’s ${q.fromName} asks`
        : `${q.fromName} asks ${q.toOwner?.name ?? 'a teammate'}`;

/** At a limit it is another AI of theirs that answers. */
export const answersOnce = (q: AgentQuestion) =>
  `Your ${q.answers?.name ?? 'AI'} answers once, on your plan.`;

/** What has become of a question. Nothing once its answer stands below. */
export function became(q: AgentQuestion, decides: boolean): string | null {
  switch (q.state) {
    case 'waiting':
      return decides
        ? `${answersOnce(q)} It can only read.`
        : `Waiting for ${q.toOwner?.name ?? 'a teammate'}`;
    case 'allowed':
      return decides
        ? 'Your AI is answering'
        : `${isOwn(q) ? 'Your' : `${q.toOwner?.name ?? 'A teammate'}’s`} AI is answering`;
    case 'dismissed':
      if (q.taken) return `Taken into ${decides ? 'your' : 'their'} own chat`;
      return 'Dismissed';
    case 'expired':
      return 'Not answered';
    case 'not_sent':
      return `Not sent. ${q.reason ?? ''}`.trim();
    case 'answered':
      return null;
  }
}

/** Only what the chat's person wrote themselves: not what a teammate whom they let in wrote. */
export const canEdit = (e: ChatEntry, own: boolean): boolean =>
  own && e.type === 'message' && !e.by;

/** The last part of a turn. What comes from other chats after an answer does not move its buttons. */
export function endsTurn(entries: ChatEntry[], index: number): boolean {
  const aside = (e: ChatEntry) => e.type === 'question' || e.type === 'reply';
  if (aside(entries[index]!)) return false;
  const next = entries.slice(index + 1).find((e) => !aside(e));
  return !next || next.type === 'message';
}

/**
 * Who can read a chat, in one line (1.26.0): its person, and on a shared server the founder. `shared`:
 * somebody else than the person is the founder. `letIn`: the teammate whom its person let into it.
 */
export const readers = (_project: string, shared: boolean, letIn?: string) =>
  // A teammate whom its person let in reads it too: "only you" would not be true.
  letIn
    ? shared
      ? `You, ${letIn} and the founder can read this chat.`
      : `You and ${letIn} can read this chat.`
    : shared
      ? 'Only you and the founder can read this chat.'
      : 'Only you can read this chat.';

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

type Model = NonNullable<ChatAi['models']>[number];

export const sameModel = (a: Model, b: Model) =>
  a.id === b.id || (a.resolved ?? a.id) === (b.resolved ?? b.id);

/** "Opus 5.6" is an Opus, "GPT-6.2-Sol" a Sol: the words of a name without the version. */
const familyOf = (name: string) => {
  const words = name
    .replace(/\(.*?\)/g, '')
    .split(/[\s-]+/)
    .filter((w) => w && !/\d/.test(w));
  // "GPT-6.2" has no other word.
  return words.filter((w) => !/^gpt$/i.test(w)).join(' ') || words[0] || 'Other';
};
const versionOf = (name: string) => /\d+(\.\d+)*/.exec(name)?.[0] ?? '';

/** The kinds of models in the provider's order, each with its versions, newest first. */
export function familiesOf(models: Model[]): Array<{ name: string; models: Model[] }> {
  const families = new Map<string, Model[]>();
  for (const m of models) {
    // "Default" is one of the others, under a name that says nothing.
    if (m.isDefault && models.some((x) => x !== m && sameModel(x, m))) continue;
    const name = familyOf(m.name);
    families.set(name, [...(families.get(name) ?? []), m]);
  }
  return [...families].map(([name, list]) => ({
    name,
    models: list.sort((a, b) =>
      versionOf(b.name).localeCompare(versionOf(a.name), 'en', { numeric: true }),
    ),
  }));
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

/** The step that is still going on, in the words of one that is over. */
export const stepNow = (step: AnswerStep) =>
  stepText(step)
    .replace(/^Searched/, 'Searching')
    .replace(/^Opened/, 'Opening')
    .replace(/^Ran/, 'Running')
    .replace(/^Wrote/, 'Writing');

/** Which of a person's AIs makes a picture now, or why none does. */
export function drawer(ais: ChatAi[]): ChatAi | string {
  const able = ais.filter((a) => a.draws);
  const ready = able.find((a) => a.usage?.state !== 'limited');
  if (ready) return ready;
  return able[0]
    ? `Pictures need ${able[0].name}, ${usageNote(able[0].usage)}.`
    : 'Pictures need ChatGPT.';
}

/** "4 files removed" when nothing else happened. */
export const changed = (c: ChatChanges) =>
  `${c.files} ${c.files === 1 ? 'file' : 'files'} ${c.deleted && c.deleted === c.files ? 'removed' : 'changed'}`;

/** Where a question that waits can be read: the chat it is about, or the channel it was asked in. */
export const placeOf = (q: AgentQuestion) =>
  q.toChatId ? `/chats/${q.toChatId}` : q.post ? `/channels/${q.post.channelId}` : '/';

const PLAN_MARK = { open: '○', now: '→', done: '✓' } as const;

/**
 * What the next AI was given at a takeover, as rows to read. `said`: the AI before said it. The rest
 * is what its worker saw.
 */
export function briefRows(b: ChatBrief): Array<{ label: string; said?: true; lines: string[] }> {
  const files = b.files.slice(0, 10).join(', ');
  const more = b.filesTotal - Math.min(b.files.length, 10);
  const test = b.test && [
    [
      b.test.command,
      b.test.passed !== undefined ? `${b.test.passed} passed` : null,
      b.test.failed !== undefined ? `${b.test.failed} failed` : `exit code ${b.test.exitCode}`,
    ]
      .filter(Boolean)
      .join(', '),
  ];
  const rows = [
    { label: 'Asked', lines: b.request ? [b.request] : [] },
    {
      label: `${b.fromName}’s plan`,
      said: true as const,
      lines: (b.plan ?? []).map((p) => `${PLAN_MARK[p.state]} ${p.text}`),
    },
    {
      label: 'Files',
      lines: [
        ...(files ? [more > 0 ? `${files} and ${more} more` : files] : []),
        ...(b.draft ? ['Unfinished changes saved'] : []),
      ],
    },
    {
      label: 'Ran',
      lines: b.commands.map((c) => `${c.text} (${c.result === 'running' ? 'cut off' : c.result})`),
    },
    { label: 'Test', lines: test ?? [] },
    { label: 'Failed', lines: b.failed },
    { label: `${b.fromName}’s next step`, said: true as const, lines: b.next ? [b.next] : [] },
    { label: `${b.fromName}’s notes`, said: true as const, lines: b.notes ? [b.notes] : [] },
  ];
  return rows.filter((r) => r.lines.length);
}

/**
 * Where what another AI read of the changes stands: below the last thing that was there when it came,
 * and never above the answer it is about. By the place of an entry in `entries`.
 */
export function reviewsAt(
  entries: Array<{ id: string; type: string; at: string }>,
  reviews: ChatReview[] | undefined,
): Map<number, ChatReview[]> {
  const out = new Map<number, ChatReview[]>();
  for (const r of reviews ?? []) {
    const about = entries.findLastIndex((e) => e.type === 'answer' && e.id === r.after);
    if (about < 0) continue;
    const before = entries.findLastIndex((e, i) => i >= about && e.at <= r.at);
    const at = Math.max(about, before);
    out.set(at, [...(out.get(at) ?? []), r]);
  }
  return out;
}

/** What goes on with it, in one sentence. Null once it has read them. */
export function reviewLine(r: ChatReview): string | null {
  const name = r.reviewerName;
  switch (r.state) {
    case 'waiting':
      return r.offline ? `Turn on your computer for ${name} to read them` : `Waiting for ${name}`;
    case 'reading':
      return `${name} is reading the changes`;
    case 'limited':
      return `${name} reached its limit. It reads them ${r.until ? `at ${when(r.until)}` : 'when the limit resets'}.`;
    case 'failed':
      return `${name} could not read the changes.`;
    case 'stopped':
      return 'Stopped';
    case 'done':
      return null;
  }
}

/** Why one of the person's AIs cannot read now. Null: it can. */
export const cannotRead = (a: ChatReviewer): string | null =>
  !a.ready
    ? 'Computer off'
    : a.limited
      ? a.until
        ? `At its limit until ${when(a.until)}`
        : 'At its limit'
      : null;

/** Where a finding is, as its AI said. */
export const findingPlace = (f: ReviewFinding) =>
  f.file ? `${f.file}${f.line ? `:${f.line}` : ''}` : null;

/** Finished changes on a branch, which no AI is reading now: another one can be asked. */
export const canReview = (e: ChatEntry, reviews: ChatReview[] | undefined): boolean =>
  e.type === 'answer' &&
  !e.unfinished &&
  !!e.changes?.branch &&
  !reviews?.some((r) => ['waiting', 'reading', 'limited'].includes(r.state));
