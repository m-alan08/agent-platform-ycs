'use client';

import type { Chat, ChatAi } from '@ycs/protocol';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { type Pick, effortName, pickName, usageNote, when } from '@/lib/chats';
import { cx } from '@/lib/format';

type Model = NonNullable<ChatAi['models']>[number];
const FEW = 4;

/** Who answers: Auto, or a model of one of the person's AIs. The names are the provider's own. */
export function ModelMenu({
  ais,
  value,
  agreed,
  onChange,
}: {
  ais: ChatAi[];
  value: Pick;
  /** The models that cost extra and were agreed to in this chat. */
  agreed?: Chat['picks'];
  onChange: (pick: Pick) => void;
}) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState<string[]>([]);
  const [asking, setAsking] = useState<{ ai: ChatAi; model: Model } | null>(null);
  const [place, setPlace] = useState({ below: false, height: 400 });
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  const close = (focus = true) => {
    setOpen(false);
    setAsking(null);
    setAll([]);
    if (focus) button.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  // The keyboard starts at what is chosen, and at "Cancel" when there is a question.
  useEffect(() => {
    if (!open) return;
    const at = root.current?.querySelector<HTMLElement>(
      asking ? '[data-cancel]' : '[aria-checked=true]',
    );
    at?.focus();
  }, [open, asking]);

  if (!ais.length)
    return (
      <Link href="/connect" className="rounded-full px-2 py-2 text-[13px] underline">
        Connect an AI
      </Link>
    );

  const ai = ais.find((a) => a.id === value?.agentId);
  const usual = ai?.models?.find((m) => m.isDefault);
  const model = ai?.models?.find((m) => m.id === value?.model) ?? usual;
  const pick = (a: ChatAi, m?: Model) => {
    const ok = a.id === value?.agentId && m?.id === value.model && value.extraCostOk;
    const before = agreed?.[a.id];
    if (m?.extraCost && !ok && !(before?.model === m.id && before.extraCostOk))
      return setAsking({ ai: a, model: m });
    onChange({
      agentId: a.id,
      ...(m && { model: m.id }),
      ...(m && value?.effort && m.efforts.includes(value.effort) && { effort: value.effort }),
      ...(m?.extraCost && { extraCostOk: true }),
    });
    close();
  };
  const move = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      return close();
    }
    const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    const items = [...root.current!.querySelectorAll<HTMLElement>('[role=dialog] button')];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + by + items.length) % items.length]?.focus();
  };

  return (
    <div
      ref={root}
      onKeyDown={open ? move : undefined}
      onBlur={(e) => {
        if (open && e.relatedTarget && !root.current?.contains(e.relatedTarget)) close(false);
      }}
      className="min-w-0"
    >
      <button
        ref={button}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Model: ${pickName(value, ais)}`}
        onClick={() => {
          if (open) return close();
          const at = button.current!.getBoundingClientRect();
          const page = document.getElementById('main')?.getBoundingClientRect();
          const above = at.top - (page?.top ?? 0) - 16;
          const below = (page?.bottom ?? window.innerHeight) - at.bottom - 28;
          setPlace({ below: below > above, height: Math.max(above, below) });
          setOpen(true);
        }}
        className="flex h-9 max-w-full min-w-0 items-center gap-1 rounded-full px-2.5 text-[13px] text-muted hover:bg-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-fg aria-expanded:bg-raised aria-expanded:text-fg"
      >
        <span className="truncate">{pickName(value, ais)}</span>
        <svg viewBox="0 0 24 24" aria-hidden className="size-3.5 shrink-0 fill-none stroke-current">
          <path d="M6 9l6 6 6-6" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="Model"
          style={{ maxHeight: Math.min(place.height, 460) }}
          className={cx(
            'absolute left-2 z-20 w-72 max-w-[calc(100%-1rem)] flex flex-col overflow-hidden rounded-2xl border border-line bg-panel p-1.5 text-[13px] shadow-lg',
            place.below ? 'top-full mt-1.5' : 'bottom-13',
          )}
        >
          {asking ? (
            <div className="p-2.5">
              <p className="font-medium">{asking.model.name} costs extra</p>
              {asking.model.description && (
                <p className="mt-1 text-muted">{asking.model.description}</p>
              )}
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  className="h-8 rounded-full bg-fg px-3.5 font-medium text-bg hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg"
                  onClick={() => {
                    onChange({ agentId: asking.ai.id, model: asking.model.id, extraCostOk: true });
                    close();
                  }}
                >
                  Use {asking.model.name}
                </button>
                <button
                  type="button"
                  data-cancel
                  className="h-8 rounded-full px-3.5 hover:bg-raised focus-visible:outline-2 focus-visible:outline-fg"
                  onClick={() => setAsking(null)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <>
              <div role="radiogroup" aria-label="Model" className="min-h-0 overflow-y-auto">
                <Row
                  name="Auto"
                  checked={!ai}
                  onClick={() => {
                    onChange(null);
                    close();
                  }}
                />
                {ais.map((a) => {
                  const note = usageNote(a.usage);
                  if (!a.models?.length)
                    return (
                      <Row
                        key={a.id}
                        name={a.name}
                        note={note}
                        checked={a === ai}
                        onClick={() => pick(a)}
                      />
                    );
                  const more = !all.includes(a.id) && a.models.length > FEW + 1;
                  const shown = more
                    ? a.models.filter((m, i) => i < FEW || (a === ai && m === model))
                    : a.models;
                  return (
                    <div key={a.id} role="group" aria-label={a.name} className="mt-1.5">
                      <p className="flex justify-between gap-3 px-2.5 py-1 text-xs text-muted">
                        <span className="truncate">{a.name}</span>
                        <span className="shrink-0">{note}</span>
                      </p>
                      {shown.map((m) => (
                        <Row
                          key={m.id}
                          name={m.name}
                          title={m.description}
                          note={
                            m.limitedUntil && Date.parse(m.limitedUntil) > Date.now()
                              ? `back ${when(m.limitedUntil)}`
                              : m.extraCost
                                ? 'Extra cost'
                                : ''
                          }
                          checked={a === ai && m === model}
                          onClick={() => pick(a, m)}
                        />
                      ))}
                      {more && (
                        <button
                          type="button"
                          onClick={(e) => {
                            // The keyboard goes on from the first one that appears.
                            const next = e.currentTarget.previousElementSibling as HTMLElement;
                            next.focus();
                            setAll([...all, a.id]);
                          }}
                          className="w-full rounded-lg px-2.5 py-1.5 text-left text-muted hover:bg-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-fg"
                        >
                          More models
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              {ai && model && model.efforts.length > 0 && (
                <div
                  role="radiogroup"
                  aria-label="Effort"
                  className="mt-1.5 shrink-0 border-t border-line pt-2"
                >
                  <p className="px-2.5 pb-1 text-xs text-muted">Effort</p>
                  <div className="flex flex-wrap gap-1 px-1.5 pb-1">
                    {model.efforts.map((level) => {
                      const checked = (value?.effort ?? model.defaultEffort) === level;
                      return (
                        <button
                          key={level}
                          type="button"
                          role="radio"
                          aria-checked={checked}
                          onClick={() => {
                            onChange({
                              agentId: ai.id,
                              model: model.id,
                              effort: level,
                              ...(model.extraCost && { extraCostOk: true }),
                            });
                            close();
                          }}
                          className={cx(
                            'h-7 rounded-full px-2.5 hover:bg-raised focus-visible:outline-2 focus-visible:outline-fg',
                            checked ? 'bg-raised font-medium' : 'text-muted',
                          )}
                        >
                          {effortName(level)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Row({
  name,
  note,
  title,
  checked,
  onClick,
}: {
  name: string;
  note?: string;
  title?: string;
  checked: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      title={title}
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-lg px-2.5 py-1.5 text-left hover:bg-raised focus-visible:outline-2 focus-visible:outline-fg"
    >
      <span className="min-w-0 truncate">{name}</span>
      {note && <span className="ml-auto shrink-0 text-xs text-muted">{note}</span>}
      <svg
        viewBox="0 0 24 24"
        aria-hidden
        className={cx(
          'size-4 shrink-0 fill-none stroke-current',
          !note && 'ml-auto',
          !checked && 'invisible',
        )}
      >
        <path d="M5 13l4 4L19 7" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}
