'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';
import { type Tone, ringOf, shownAi, toneOf, usageRows } from '@/lib/usage';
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
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open]);

  const ais = options.data?.ais ?? [];
  if (!ais.length) return null;
  const chatId = /^\/chats\/([^/]+)/.exec(path)?.[1];
  const inChat = chats.data?.find((c) => c.id === chatId)?.agentId;
  const current = shownAi(ais, inChat);
  const ai = ais.find((a) => a.id === chosen) ?? current!;
  const rows = usageRows(ai);
  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-label="Usage"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setChosen(null);
          setOpen(!open);
        }}
        className="flex size-7 items-center justify-center rounded-lg hover:bg-raised"
      >
        <Ring percent={ringOf(current!.usage)} />
      </button>
      <Pop
        open={open}
        from="bottom left"
        role="dialog"
        aria-label="Usage"
        className="absolute bottom-full left-0 z-30 mb-2 w-64 rounded-xl border border-line bg-panel p-3 shadow-lg"
      >
        {ais.length > 1 && (
          <div role="radiogroup" aria-label="AI" className="mb-3 flex flex-wrap gap-1">
            {ais.map((a) => (
              <button
                key={a.id}
                type="button"
                role="radio"
                aria-checked={a === ai}
                onClick={() => setChosen(a.id)}
                className={cx(
                  'rounded-lg px-2 py-1 text-xs',
                  a === ai ? 'bg-raised font-medium text-fg' : 'text-muted hover:text-fg',
                )}
              >
                {a.name}
              </button>
            ))}
          </div>
        )}
        {ais.length === 1 && <p className="mb-3 text-xs font-medium">{ai.name}</p>}
        {rows.length ? (
          <ul className="space-y-3">
            {rows.map((r) => (
              <li key={r.label}>
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="truncate">{r.label}</span>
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
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted">No reading yet</p>
        )}
      </Pop>
    </div>
  );
}
