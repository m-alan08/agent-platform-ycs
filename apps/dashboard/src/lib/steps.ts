import type { ChatPart, PartOf } from '@ycs/protocol';
import { verbOf } from './parts';

/** One thing in an answer: something said or asked, or everything done between two of those. */
export type Stretch = { steps: ChatPart[] } | { part: ChatPart };

/** The person let a tool do what it asked for: that belongs to the step. A no is their word. */
const allowed = (p: PartOf<'ask'>) =>
  p.about === 'tool' &&
  p.state === 'answered' &&
  !p.answer?.note &&
  p.options?.find((o) => o.id === p.answer?.option)?.kind !== 'no';

/** Folds what was done. A list or a notice that comes in between stands below it. */
export function stretches(parts: ChatPart[]): Stretch[] {
  const out: Stretch[] = [];
  let steps: ChatPart[] | undefined;
  for (const p of parts) {
    if ((p.kind === 'text' || p.kind === 'thinking') && !p.text.trim()) continue;
    if (p.kind === 'notice' && p.level === 'detail') continue;
    if (p.kind === 'tool' || p.kind === 'thinking' || (p.kind === 'ask' && allowed(p))) {
      if (!steps) out.push({ steps: (steps = []) });
      steps.push(p);
      continue;
    }
    if (p.kind === 'text' || p.kind === 'ask' || p.kind === 'said') steps = undefined;
    out.push({ part: p });
  }
  return out;
}

const tools = (steps: ChatPart[]) => steps.filter((p): p is PartOf<'tool'> => p.kind === 'tool');

/** What it does now, or did last. Null: it thinks. */
export function stepOf(steps: ChatPart[]): PartOf<'tool'> | null {
  const all = tools(steps);
  const running = all.findLast((p) => p.state === 'running');
  if (running || steps.findLast((p) => p.kind !== 'ask')?.kind === 'thinking')
    return running ?? null;
  return all.at(-1) ?? null;
}
export const isRunning = (steps: ChatPart[]) => tools(steps).some((p) => p.state === 'running');
export const stepWords = (p: PartOf<'tool'>) => `${verbOf(p)} ${p.title || p.name}`;

/** Thinking takes this long, all together. */
export const thoughtFor = (steps: ChatPart[]) =>
  steps.reduce((n, p) => n + (p.kind === 'thinking' ? (p.seconds ?? 0) : 0), 0);

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** "Ran 5 commands, changed 1 file, 1 failed". Empty: it used no tool. */
export function doneLine(steps: ChatPart[]): string {
  const all = tools(steps);
  if (!all.length) return '';
  const count = (state: string) => all.filter((p) => p.state === state).length;
  const of = (act: string) =>
    all.filter(
      (p) =>
        p.act === act &&
        p.state !== 'denied' &&
        // A command that failed was run. What else failed did not happen.
        (p.state !== 'failed' || act === 'code'),
    );
  const different = (act: string) =>
    new Set(of(act).flatMap((p) => p.files?.map((f) => f.path) ?? [p.title || p.id])).size;
  const said = [
    of('code').length && `ran ${many(of('code').length, 'command')}`,
    different('file') && `changed ${many(different('file'), 'file')}`,
    different('read') && `read ${many(different('read'), 'file')}`,
    of('search').length &&
      (of('search').length === 1 ? 'searched the web' : `searched ${of('search').length} times`),
    of('page').length && `opened ${many(of('page').length, 'page')}`,
    of('helper').length && `used ${many(of('helper').length, 'helper')}`,
    of('other').length && `used ${many(of('other').length, 'tool')}`,
  ].filter((x): x is string => !!x);
  const step = said.length ? '' : ` ${all.length === 1 ? 'step' : 'steps'}`;
  const line = [
    ...said,
    count('failed') && `${count('failed')}${step} failed`,
    count('denied') && `${count('denied')}${step} not allowed`,
    count('stopped') && `${count('stopped')} stopped`,
  ]
    .filter(Boolean)
    .join(', ');
  return line[0]!.toUpperCase() + line.slice(1);
}
