'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePathname } from 'next/navigation';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';
import { type Tone, type UsageRow, ringOf, shownAi, toneOf, usageRows } from '@/lib/usage';
import { useAttention } from './attention';
import { Pop } from './pop';

const STROKE: Record<Tone, string> = { calm: 'stroke-fg', near: 'stroke-warn', full: 'stroke-bad' };
const FILL: Record<Tone, string> = { calm: 'bg-fg', near: 'bg-warn', full: 'bg-bad' };

/** How full the fullest limit is, as a ring. Empty while nothing is known. */
function Ring({ percent }: { percent: number | null }) {
  const r = 6;
  const round = 2 * Math.PI * r;
  return (
    <svg aria-hidden viewBox="0 0 16 16" className="size-4 -rotate-90">
      <circle cx="8" cy="8" r={r} fill="none" strokeWidth="2" className="stroke-line-strong" />
      {percent !== null && (
        <circle
          cx="8"
          cy="8"
          r={r}
          fill="none"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={round}
          strokeDashoffset={round * (1 - Math.min(100, Math.max(3, percent)) / 100)}
          className={STROKE[toneOf(percent)]}
        />
      )}
    </svg>
  );
}

/** Each limit in its service's own words: how full, when it resets, and when it is used up at this pace. */
export function Limits({ rows }: { rows: UsageRow[] }) {
  return (
    <ul className="space-y-3">
      {rows.map((r) => (
        <li key={r.label}>
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="truncate" title={r.label}>
              {r.label}
            </span>
            <span className="shrink-0 text-muted tabular-nums">
              {r.percent === null ? '' : `${r.percent}% used`}
            </span>
          </div>
          <div
            role="progressbar"
            aria-label={r.label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={r.percent ?? 100}
            className="mt-1 h-1 overflow-hidden rounded-full bg-raised"
          >
            <div
              className={cx('h-full rounded-full', FILL[r.tone])}
              style={{ width: `${r.percent ?? 100}%` }}
            />
          </div>
          {r.resets && <p className="mt-1 text-2xs text-muted">{r.resets}</p>}
          {r.pace && <p className="mt-0.5 text-2xs text-muted">{r.pace}</p>}
          {r.left && <p className="mt-0.5 text-2xs text-muted">{r.left}</p>}
        </li>
      ))}
    </ul>
  );
}

/** As wide as it gets, and how far it keeps from every edge. */
const WIDE = 272;
const EDGE = 8;

/**
 * Beside the person's name, as in Claude's own app: a ring, and behind it every limit of the AI in use
 * in that AI's own words. Nothing while no AI is connected.
 */
export function Usage() {
  const { me } = useIdentity();
  const { chats } = useAttention();
  const path = usePathname();
  const options = useResource(me ? `chat-options:${me.id}` : null, () =>
    api.chatOptions(`human:${me!.id}`),
  );
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const ring = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement | null>(null);
  /** Where it stands in what holds it: the page, or the drawer a phone has the sidebar in. */
  const [place, setPlace] = useState<{
    host: HTMLElement;
    left: number;
    bottom: number;
    width: number;
  } | null>(null);
  useLayoutEffect(() => {
    if (!open || !ring.current) return;
    const put = () => {
      const host = ring.current!.closest('dialog') ?? document.body;
      const at = ring.current!.getBoundingClientRect();
      const box =
        host === document.body
          ? { left: 0, bottom: window.innerHeight, width: window.innerWidth }
          : host.getBoundingClientRect();
      const width = Math.min(WIDE, box.width - 2 * EDGE);
      const left = Math.min(Math.max(at.left - box.left - 12, EDGE), box.width - width - EDGE);
      setPlace({ host, left, bottom: box.bottom - at.top + EDGE, width });
    };
    put();
    window.addEventListener('resize', put);
    return () => window.removeEventListener('resize', put);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const inside = (t: EventTarget | null) =>
      !!ring.current?.contains(t as Node) || !!pop.current?.contains(t as Node);
    const away = (e: PointerEvent) => !inside(e.target) && setOpen(false);
    const left = (e: FocusEvent) => e.relatedTarget && !inside(e.relatedTarget) && setOpen(false);
    // Before the drawer hears of it: Escape closes this, and nothing around it.
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      ring.current?.focus();
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('focusout', left);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('focusout', left);
      document.removeEventListener('keydown', key, true);
    };
  }, [open]);
  // The keyboard goes along: to the AI that is shown, or to the panel where there is one AI.
  const placed = !!place;
  useEffect(() => {
    if (!open || !placed) return;
    (pop.current?.querySelector<HTMLElement>('[aria-checked=true]') ?? pop.current)?.focus();
  }, [open, placed]);

  const ais = options.data?.ais ?? [];
  if (!ais.length) return null;
  const chatId = /^\/chats\/([^/]+)/.exec(path)?.[1];
  const inChat = chats.data?.find((c) => c.id === chatId)?.agentId;
  const current = shownAi(ais, inChat);
  const ai = ais.find((a) => a.id === chosen) ?? current!;
  const rows = usageRows(ai);
  const step = (e: React.KeyboardEvent) => {
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!by) return;
    e.preventDefault();
    const next = ais[(ais.indexOf(ai) + by + ais.length) % ais.length]!;
    setChosen(next.id);
    requestAnimationFrame(() =>
      pop.current?.querySelector<HTMLElement>('[aria-checked=true]')?.focus(),
    );
  };
  return (
    <>
      <button
        ref={ring}
        type="button"
        aria-label="Usage"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setChosen(null);
          setOpen(!open);
        }}
        className="flex size-7 shrink-0 items-center justify-center rounded-lg hover:bg-raised"
      >
        <Ring percent={ringOf(current!.usage)} />
      </button>
      {place &&
        createPortal(
          <Pop
            open={open}
            from="bottom left"
            role="dialog"
            aria-label="Usage"
            tabIndex={-1}
            ref={pop as React.Ref<never>}
            style={{ left: place.left, bottom: place.bottom, width: place.width }}
            className={cx(
              place.host === document.body ? 'fixed' : 'absolute',
              'z-50 rounded-xl border border-line bg-panel p-3 text-ui font-normal text-fg shadow-lg outline-none',
            )}
          >
            {ais.length > 1 ? (
              <div
                role="radiogroup"
                aria-label="AI"
                onKeyDown={step}
                className="-mx-1 mb-3 flex gap-1 overflow-x-auto px-1"
              >
                {ais.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    role="radio"
                    aria-checked={a === ai}
                    tabIndex={a === ai ? 0 : -1}
                    title={a.name}
                    onClick={() => setChosen(a.id)}
                    className={cx(
                      'max-w-28 shrink-0 truncate rounded-lg px-2 py-1 text-xs',
                      a === ai ? 'bg-raised font-medium text-fg' : 'text-muted hover:text-fg',
                    )}
                  >
                    {a.name}
                  </button>
                ))}
              </div>
            ) : (
              <p className="mb-3 truncate text-xs font-medium">{ai.name}</p>
            )}
            {rows.length ? (
              <Limits rows={rows} />
            ) : (
              <p className="text-xs text-muted">No reading yet</p>
            )}
          </Pop>,
          place.host,
        )}
    </>
  );
}
