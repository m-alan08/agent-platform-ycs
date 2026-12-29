'use client';

import type { AskAnswer, AskQuestion, ChatPart, PartFile, PartOf } from '@ycs/protocol';
import { memo, useId, useState } from 'react';
import { api } from '@/lib/api';
import { seconds } from '@/lib/chats';
import { useEverything } from '@/lib/everything';
import { cx } from '@/lib/format';
import { answerText, complete, nested, verbOf } from '@/lib/parts';
import { type Stretch, stretches } from '@/lib/steps';
import { Prose } from './prose';
import { Line, Steps } from './steps';
import { Button, Check, Dot, Input, usePending } from './ui';

interface Where {
  chatId: string;
  runId: string;
  /** More is coming. */
  live: boolean;
  /** Set for the person whose chat it is: only they answer. */
  me: string | undefined;
  /** The same person, also when the answer is over. */
  mine?: string | undefined;
  /** Whose chat it is. */
  owner: string;
}

/** An answer as the AI's own program gave it: everything that it said, did and asked, in order. */
export function Parts({ parts, ...w }: { parts: ChatPart[] } & Where) {
  const { top, under } = nested(parts);
  const everything = useEverything();
  const of = (p: ChatPart) => `${w.runId}:${p.id}`;
  const part = (p: ChatPart) => (
    <Part key={p.id} p={p} under={under} last={p === top.at(-1)} {...w} />
  );
  const all = everything ? top.map((p) => ({ part: p })) : stretches(top);
  return (
    <div className="space-y-3">
      {all.map((x, i) => {
        if ('part' in x) return part(x.part);
        const id = `steps:${x.steps[0]!.id}`;
        return x.steps.length === 1 ? (
          part(x.steps[0]!)
        ) : (
          <Steps
            key={id}
            steps={x.steps}
            id={`${w.runId}:${id}`}
            of={of}
            // Until it says or asks something. A list or a notice below does not end it.
            now={w.live && !all.slice(i + 1).some((y) => isSaid(y))}
          >
            {() => x.steps.map(part)}
          </Steps>
        );
      })}
    </div>
  );
}
const isSaid = (x: Stretch) => 'part' in x && ['text', 'ask', 'said'].includes(x.part.kind);

type PartProps = { p: ChatPart; under: Map<string, ChatPart[]>; last: boolean } & Where;

const Part = memo(
  function Part({ p, under, last, ...w }: PartProps) {
    switch (p.kind) {
      case 'text':
        return (
          <Prose
            text={p.text}
            live={w.live && last}
            {...(p.refs ? { refs: p.refs } : {})}
            place={{ chatId: w.chatId, runId: w.runId, partId: p.id, me: w.mine ?? w.me }}
          />
        );
      case 'thinking':
        return <Thought p={p} runId={w.runId} now={w.live && last} />;
      case 'tool':
        return <Tool p={p} under={under} {...w} />;
      case 'todo':
        return <Todo p={p} live={w.live} />;
      case 'ask':
        return <Ask p={p} {...w} />;
      case 'said':
        return (
          <p className="my-5 ms-auto w-fit max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 break-words whitespace-pre-wrap">
            <span className="sr-only">{w.mine ? 'You' : w.owner}: </span>
            {p.text}
          </p>
        );
      case 'notice':
        return p.level === 'detail' ? (
          <Detail p={p} runId={w.runId} />
        ) : (
          <p
            className={cx('text-ui break-words', p.level === 'error' ? 'text-warn' : 'text-muted')}
          >
            {p.text}
          </p>
        );
    }
  },
  // The nested ones are made anew with every change; only a tool can have any.
  (a, b) =>
    a.p === b.p &&
    a.last === b.last &&
    a.live === b.live &&
    a.me === b.me &&
    a.mine === b.mine &&
    a.runId === b.runId &&
    !a.under.has(a.p.id) &&
    !b.under.has(b.p.id),
);

/** What the program says about itself: only for who wants to see everything. */
function Detail({ p, runId }: { p: PartOf<'notice'>; runId: string }) {
  if (!useEverything()) return null;
  if (!p.data) return <p className="text-ui break-words text-muted">{p.text}</p>;
  return (
    <Line id={`${runId}:${p.id}`} inside={() => <Block text={p.data!} label="What it said" />}>
      <span className="min-w-0 truncate">{p.text}</span>
    </Line>
  );
}

function Thought({ p, runId, now }: { p: PartOf<'thinking'>; runId: string; now: boolean }) {
  if (!p.text.trim()) return null;
  return (
    <Line
      id={`${runId}:${p.id}`}
      inside={() => (
        <div className="border-s-2 border-line ps-4 leading-relaxed">
          <Prose text={p.text} live={now} />
        </div>
      )}
    >
      <span className={cx('min-w-0 truncate', now && 'live-pulse')}>
        {now ? 'Thinking' : p.seconds ? `Thought for ${seconds(p.seconds)}` : 'Thought'}
      </span>
    </Line>
  );
}

const Block = ({ text, label }: { text: string; label: string }) => (
  <pre
    tabIndex={0}
    dir="ltr"
    aria-label={label}
    className="max-h-80 overflow-auto rounded-xl bg-raised/70 px-4 py-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-fg [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-accent"
  >
    {text}
  </pre>
);

function Diff({ file: f }: { file: PartFile }) {
  return (
    <pre
      tabIndex={0}
      dir="ltr"
      aria-label={`Changes in ${f.path}`}
      className="max-h-96 overflow-auto rounded-xl bg-raised/70 py-3 font-mono text-xs leading-relaxed text-fg focus-visible:outline-2 focus-visible:outline-accent"
    >
      {f.diff.split('\n').map((l, i) => (
        <span
          key={i}
          className={cx(
            'block min-w-fit px-4',
            l.startsWith('+') ? 'text-ok' : l.startsWith('-') ? 'text-bad' : 'text-muted',
          )}
        >
          {l || ' '}
        </span>
      ))}
    </pre>
  );
}

function Tool({ p, under, ...w }: { p: PartOf<'tool'>; under: Map<string, ChatPart[]> } & Where) {
  const [whole, setWhole] = useState<PartOf<'tool'>>();
  // A list has only the end of a long output.
  const load = () => {
    if (!p.cut || whole || w.live) return;
    api.chatPart(w.chatId, w.runId, p.id).then(
      (x) => x.kind === 'tool' && setWhole(x),
      () => {}, // the end of it is there
    );
  };
  const inside = under.get(p.id);
  const added = p.files?.reduce((n, f) => n + f.added, 0) ?? 0;
  const removed = p.files?.reduce((n, f) => n + f.removed, 0) ?? 0;
  const output = (whole ?? p).output;
  return (
    <Line
      id={`${w.runId}:${p.id}`}
      onOpen={load}
      inside={() => (
        <>
          {p.input && p.input !== p.title && <Block text={p.input} label="What went in" />}
          {p.files?.map((f) => (
            <Diff key={f.path} file={f} />
          ))}
          {inside && (
            <div className="border-s-2 border-line ps-4">
              <Parts parts={inside} {...w} />
            </div>
          )}
          {output && !inside && <Block text={output} label="What came out" />}
          {!p.input && !p.files && !output && !inside && <p>{p.title || p.name}</p>}
        </>
      )}
    >
      <span className="flex w-3.5 shrink-0 justify-center">
        {p.state === 'running' ? <Dot tone="faint" pulse /> : p.state === 'done' && <Check />}
      </span>
      <span
        className={cx('shrink-0', (p.state === 'failed' || p.state === 'denied') && 'text-warn')}
      >
        {verbOf(p)}
      </span>
      <span className="min-w-0 truncate text-fg">{p.title || p.name}</span>
      {added + removed > 0 && (
        <span className="shrink-0 tabular-nums">
          <span className="text-ok">+{added}</span> <span className="text-bad">−{removed}</span>
        </span>
      )}
    </Line>
  );
}

const TODO = { open: 'to do', now: 'now', done: 'done' };
const Todo = ({ p, live }: { p: PartOf<'todo'>; live: boolean }) => (
  <ul className="space-y-1 text-ui">
    {p.items.map((t, i) => (
      <li key={i} className={cx('flex items-start gap-2', t.state === 'done' && 'text-muted')}>
        <span className="flex h-5 w-3.5 shrink-0 items-center justify-center">
          {t.state === 'done' ? (
            <Check />
          ) : t.state === 'now' ? (
            <Dot tone="faint" pulse={live} />
          ) : (
            <span aria-hidden className="size-2 rounded-full border border-faint" />
          )}
        </span>
        <span className="min-w-0 break-words">{t.text}</span>
        <span className="sr-only">, {TODO[t.state]}</span>
      </li>
    ))}
  </ul>
);

// --- questions

function Ask({ p, me, owner, chatId, runId }: { p: PartOf<'ask'> } & Where) {
  const id = useId();
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [note, setNote] = useState('');
  const [pressed, setPressed] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [state, run] = usePending();
  const said = answerText(p);
  if (said !== null)
    return (
      <p className="text-ui break-words text-muted">
        {p.title} <span className="text-fg">{said}</span>
      </p>
    );
  const send = (key: string, a: AskAnswer) => {
    setPressed(key);
    setError(null);
    void run(
      () => api.answerAsk(chatId, p.id, { as: { kind: 'human', id: me! }, runId, ...a }),
      (e) => setError(e.message),
    );
  };
  const ready = complete(p.questions, answers);
  const given = p.questions?.length ? { answers } : {};
  // Instead of a plain no: what to do.
  const no = p.options?.find((o) => o.kind === 'no');
  const notes = !!no && (p.about === 'tool' || p.about === 'plan');
  const button = (key: string, label: string, a: AskAnswer, main: boolean, off = false) => (
    <Button
      key={key}
      size="sm"
      variant={main ? 'primary' : 'outline'}
      className="h-auto min-h-8 max-w-full py-1 text-left whitespace-normal [overflow-wrap:anywhere]"
      state={pressed === key ? state : 'idle'}
      pendingLabel="Sending…"
      disabled={off || (state !== 'idle' && pressed !== key)}
      onClick={() => send(key, a)}
    >
      {label}
    </Button>
  );
  return (
    <section
      aria-labelledby={id}
      className="space-y-3 rounded-xl border border-line-strong px-4 py-3.5 text-ui"
    >
      <h2 id={id} className="font-medium break-words">
        {p.title}
      </h2>
      {p.detail &&
        (p.about === 'tool' ? (
          <Block text={p.detail} label="Details" />
        ) : (
          <Prose text={p.detail} />
        ))}
      {!me ? (
        <p className="text-muted">Waits for {owner}</p>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (notes && note.trim()) send('note', { option: no.id, note: note.trim() });
          }}
        >
          {p.questions?.map((q) => (
            <Question
              key={q.id}
              q={q}
              alone={p.questions!.length === 1 && q.text === p.title}
              value={answers[q.id] ?? []}
              onChange={(v) => setAnswers((a) => ({ ...a, [q.id]: v }))}
            />
          ))}
          <div className="flex flex-wrap gap-2">
            {p.options?.length
              ? p.options.map((o, i) =>
                  button(
                    o.id,
                    o.label,
                    { option: o.id, ...(o.kind === 'no' ? {} : given) },
                    i === 0,
                    o.kind !== 'no' && !ready,
                  ),
                )
              : button('send', 'Send', given, true, !ready)}
          </div>
          {notes && (
            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={4000}
              aria-label="Say what to do instead"
              placeholder="Or say what to do instead"
            />
          )}
        </form>
      )}
      {error && (
        <p role="alert" className="break-words text-bad">
          {error}
        </p>
      )}
    </section>
  );
}

function Question({
  q,
  alone,
  value,
  onChange,
}: {
  q: AskQuestion;
  /** Its text stands above already. */
  alone: boolean;
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const id = useId();
  const choices = q.type === 'yes_no' ? YES_NO : q.choices;
  const known = new Set(choices?.map((c) => c.id));
  const own = value.find((v) => !known.has(v)) ?? '';
  const type = (text: string) =>
    onChange([...(q.many ? value.filter((v) => known.has(v)) : []), ...(text ? [text] : [])]);
  const box = (label: string) => (
    <Input
      value={own}
      inputMode={q.type === 'number' ? 'decimal' : undefined}
      onChange={(e) => type(e.target.value)}
      maxLength={4000}
      aria-label={label}
      placeholder={choices ? 'Something else' : undefined}
    />
  );
  return (
    <fieldset className="space-y-2">
      <legend className={cx('mb-2 break-words', alone && 'sr-only')}>{q.text}</legend>
      {choices?.map((c) => (
        <label
          key={c.id}
          className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-line px-3 py-2 has-checked:border-fg has-focus-visible:outline-2 has-focus-visible:outline-accent"
        >
          <input
            type={q.many ? 'checkbox' : 'radio'}
            name={id}
            checked={value.includes(c.id)}
            onChange={(e) =>
              onChange(
                !q.many
                  ? [c.id]
                  : e.target.checked
                    ? [...value, c.id]
                    : value.filter((v) => v !== c.id),
              )
            }
            className="mt-0.5 accent-fg"
          />
          <span className="min-w-0 break-words">
            {c.label}
            {c.hint && <span className="block text-muted">{c.hint}</span>}
          </span>
        </label>
      ))}
      {(!choices || q.other) && box(choices ? `${q.text} Something else` : q.text)}
    </fieldset>
  );
}
const YES_NO: Array<{ id: string; label: string; hint?: string }> = [
  { id: 'yes', label: 'Yes' },
  { id: 'no', label: 'No' },
];
