import {
  type AskAnswer,
  type AskQuestion,
  type ChatPart,
  type ChatParts,
  type ChatPartsEvent,
  type PartOf,
  changePart,
} from '@ycs/protocol';

/** What is there after this event. Null: something before it is missing, so all is to be read anew. */
export function applyParts(before: ChatParts, e: ChatPartsEvent): ChatParts | null {
  const run = before.runs[e.runId] ?? { rev: 0, parts: [] };
  if (e.rev <= run.rev) return before;
  if (e.rev !== run.rev + 1) return null;
  const parts = [...run.parts];
  for (const c of e.changes) {
    const id = 'set' in c ? c.set.id : c.append.id;
    // What changes is nearly always at the end.
    const i = parts.findLastIndex((p) => p.id === id);
    const next = changePart(parts[i], c);
    if (!next) return null;
    if (i < 0) parts.push(next);
    else parts[i] = next;
  }
  return { runs: { ...before.runs, [e.runId]: { rev: e.rev, parts } } };
}

/** What stands by itself, and by tool what its helper did. What belongs to nothing here stands too. */
export function nested(parts: ChatPart[]) {
  const ids = new Set(parts.map((p) => p.id));
  const under = new Map<string, ChatPart[]>();
  const top: ChatPart[] = [];
  for (const p of parts)
    if (p.parent && p.parent !== p.id && ids.has(p.parent))
      under.set(p.parent, [...(under.get(p.parent) ?? []), p]);
    else top.push(p);
  return { top, under };
}

const VERBS: Record<PartOf<'tool'>['act'], [now: string, then: string]> = {
  read: ['Reading', 'Read'],
  search: ['Searching', 'Searched'],
  page: ['Opening', 'Opened'],
  code: ['Running', 'Ran'],
  file: ['Changing', 'Changed'],
  helper: ['Helper', 'Helper'],
  other: ['Using', 'Used'],
};
export const verbOf = (p: PartOf<'tool'>) =>
  p.state === 'denied'
    ? 'Not allowed'
    : p.state === 'failed'
      ? 'Failed'
      : p.state === 'stopped'
        ? 'Stopped'
        : VERBS[p.act][p.state === 'running' ? 0 : 1];

/** Nothing is missing in what was chosen and typed, so it can be sent. */
export const complete = (questions: AskQuestion[] | undefined, answers: AskAnswer['answers']) =>
  (questions ?? []).every((q) => q.optional || answers?.[q.id]?.some((a) => a.trim()));

/** What was answered, in words. */
export function answerText(p: PartOf<'ask'>): string | null {
  if (p.state === 'open') return null;
  if (!p.answer) return 'Not answered';
  const { option, answers, note } = p.answer;
  const given = (p.questions ?? []).flatMap((q) =>
    (answers?.[q.id] ?? []).map((a) => q.choices?.find((c) => c.id === a)?.label ?? a),
  );
  const chosen = p.options?.find((o) => o.id === option)?.label;
  return [given.length ? given.join(', ') : chosen, note].filter(Boolean).join(': ') || 'Answered';
}
