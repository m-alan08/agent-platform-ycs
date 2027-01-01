'use client';

import type { ScheduleRepeat } from '@ycs/protocol';
import { useEffect, useRef, useState } from 'react';
import { REPEATS, momentOf, ownTimeZone, tomorrowMorning } from '@/lib/schedules';
import { Pop } from './pop';
import { Button } from './ui';

export interface Later {
  at: string;
  repeat: ScheduleRepeat;
  timeZone: string;
}

/** Beside "Send": the same message, at a time the person chooses. It uses their plan then. */
export function SendLater({
  disabled,
  onSchedule,
}: {
  disabled?: boolean;
  onSchedule: (when: Later) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [repeat, setRepeat] = useState<ScheduleRepeat>('once');
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const at = momentOf(value, new Date());
  return (
    <div
      ref={root}
      className="relative"
      onKeyDown={(e) => {
        if (open && e.key === 'Escape') {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        aria-label="Send later"
        title="Send later"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          if (!open) setValue((v) => v || tomorrowMorning(new Date()));
          setOpen(!open);
        }}
        className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-raised hover:text-fg disabled:opacity-25 aria-expanded:bg-raised aria-expanded:text-fg"
      >
        <svg viewBox="0 0 24 24" aria-hidden className="size-4 fill-none stroke-current">
          <circle cx="12" cy="12" r="8.5" strokeWidth="1.8" />
          <path d="M12 7.5V12l3 2" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <Pop
        open={open}
        from="bottom right"
        role="dialog"
        aria-label="Send later"
        className="absolute right-0 bottom-11 z-20 w-64 space-y-2 rounded-xl border border-line-strong bg-panel p-3 shadow-lg"
      >
        <input
          type="datetime-local"
          aria-label="When"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="h-8 w-full rounded-lg border border-line-strong bg-panel px-2 text-ui"
        />
        <select
          aria-label="Repeat"
          value={repeat}
          onChange={(e) => setRepeat(e.target.value as ScheduleRepeat)}
          className="h-8 w-full rounded-lg border border-line-strong bg-panel px-2 text-ui"
        >
          {REPEATS.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </select>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted">Uses your plan then.</span>
          <Button
            size="sm"
            variant="primary"
            disabled={!at || busy}
            onClick={() => {
              setBusy(true);
              void onSchedule({ at: at!, repeat, timeZone: ownTimeZone() })
                .then(() => setOpen(false))
                .finally(() => setBusy(false));
            }}
          >
            Schedule
          </Button>
        </div>
      </Pop>
    </div>
  );
}
