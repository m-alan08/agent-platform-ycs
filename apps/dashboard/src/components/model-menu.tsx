'use client';

import type { Chat, ChatAi } from '@ycs/protocol';
import Link from 'next/link';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  type Pick,
  effortName,
  familiesOf,
  pickName,
  sameModel,
  usageNote,
  when,
} from '@/lib/chats';
import { cx } from '@/lib/format';

type Model = NonNullable<ChatAi['models']>[number];

/**
 * Who answers: Auto, or an AI, its kind of model and the version. One level is open at a time. The
 * names are the provider's own.
 */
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
  /** The AI and the family that are unfolded. */
  const [at, setAt] = useState<{ ai?: string | undefined; family?: string | undefined }>({});
  const [asking, setAsking] = useState<{ ai: ChatAi; model: Model } | null>(null);
  const [place, setPlace] = useState({ below: false, height: 400 });
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  const close = (focus = true) => {
    setOpen(false);
    setAsking(null);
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
    root.current
      ?.querySelector<HTMLElement>(asking ? '[data-cancel]' : '[aria-checked=true]')
      ?.focus();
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
    const items = [...root.current!.querySelectorAll<HTMLElement>('[role=dialog] button')];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const unfolded = items[i]?.getAttribute('aria-expanded');
    if (e.key === 'ArrowRight' && unfolded === 'false') return items[i]!.click();
    // The row this one is under.
    const head = items[i]?.closest('[role=group]')?.previousElementSibling as
      HTMLElement | null | undefined;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!head) return close();
      head.click();
      return head.focus();
    }
    if (e.key === 'ArrowLeft' && unfolded !== 'true' && head) return head.focus();
    if (e.key === 'ArrowLeft' && unfolded === 'true') return items[i]!.click();
    const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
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
          const box = button.current!.getBoundingClientRect();
          const page = document.getElementById('main')?.getBoundingClientRect();
          const above = box.top - (page?.top ?? 0) - 16;
          const below = (page?.bottom ?? window.innerHeight) - box.bottom - 28;
          setPlace({ below: below > above, height: Math.max(above, below) });
          const first = ai ?? (ais.length === 1 ? ais[0] : undefined);
          setAt({
            ai: first?.id,
            family:
              ai && model
                ? familiesOf(ai.models!).find((f) => f.models.some((m) => sameModel(m, model)))
                    ?.name
                : undefined,
          });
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
                  const here = at.ai === a.id;
                  const row = (m: Model) => (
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
                      checked={a === ai && !!model && sameModel(m, model)}
                      onClick={() => pick(a, m)}
                    />
                  );
                  return (
                    <Unfold
                      key={a.id}
                      name={a.name}
                      note={note}
                      open={here}
                      onToggle={() => setAt(here ? {} : { ai: a.id })}
                    >
                      {familiesOf(a.models).map((f) =>
                        f.models.length === 1 ? (
                          row(f.models[0]!)
                        ) : (
                          <Unfold
                            key={f.name}
                            name={f.name}
                            open={at.family === f.name}
                            onToggle={() =>
                              setAt({ ai: a.id, family: at.family === f.name ? undefined : f.name })
                            }
                          >
                            {f.models.map(row)}
                          </Unfold>
                        ),
                      )}
                    </Unfold>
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

function Unfold({
  name,
  note,
  open,
  onToggle,
  children,
}: {
  name: string;
  note?: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-center gap-3 rounded-lg px-2.5 py-1.5 text-left hover:bg-raised focus-visible:outline-2 focus-visible:outline-fg"
      >
        <span className="min-w-0 truncate">{name}</span>
        {note && <span className="ml-auto shrink-0 text-xs text-muted">{note}</span>}
        <svg
          viewBox="0 0 24 24"
          aria-hidden
          className={cx(
            'size-4 shrink-0 fill-none stroke-current text-muted',
            !note && 'ml-auto',
            open && 'rotate-180',
          )}
        >
          <path d="M6 9l6 6 6-6" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div role="group" aria-label={name} className="ml-2.5 border-l border-line pl-1.5">
          {children}
        </div>
      )}
    </>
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
