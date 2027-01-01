'use client';

import type { ChatIssue } from '@ycs/protocol';
import { useEffect, useId, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { useResource } from '@/lib/live';
import { Pop } from './pop';

/**
 * An open issue of the repository to start the chat from: by title, number, or its pasted address.
 * Not there at all where the repository has none, or the app may not read them.
 */
export function IssuePick({
  project,
  value,
  onChange,
}: {
  project: string;
  value: ChatIssue | null;
  onChange: (issue: ChatIssue | null) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [at, setAt] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  // No list is no trouble: a chat starts without one.
  const none = { issues: [] };
  const all = useResource(`issues:${project}:`, () => api.issues(project).catch(() => none));
  const q = typed.trim();
  const found = useResource(open && q ? `issues:${project}:${q}` : null, () =>
    api.issues(project, q).catch(() => none),
  );
  const list = (q ? found.data : all.data)?.issues ?? [];
  const chosen = list[Math.min(at, list.length - 1)];
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  const take = (issue: ChatIssue) => {
    onChange(issue);
    setOpen(false);
    setTyped('');
    button.current?.focus();
  };
  const chip =
    'h-9 shrink-0 cursor-pointer rounded-lg px-2 text-ui text-muted hover:bg-raised hover:text-fg';
  if (value)
    return (
      <button
        type="button"
        title={value.title}
        aria-label={`Issue #${value.number}: ${value.title}. Remove`}
        onClick={() => onChange(null)}
        className={cx(chip, 'text-fg')}
      >
        #{value.number} <span aria-hidden>×</span>
      </button>
    );
  if (!all.data?.issues.length) return null;
  return (
    <div ref={root} className="relative shrink-0">
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={chip}
      >
        Issue
      </button>
      <Pop
        open={open}
        from="bottom left"
        className="absolute bottom-full left-0 z-20 mb-2 w-80 max-w-[80vw] rounded-xl border border-line bg-panel p-1 text-ui shadow-lg"
      >
        <input
          autoFocus
          aria-label="Find an issue"
          placeholder="Title, number or link"
          role="combobox"
          aria-expanded
          aria-controls={`${id}-list`}
          aria-activedescendant={chosen ? `${id}-${chosen.number}` : undefined}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            setAt(0);
          }}
          onKeyDown={(e) => {
            const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
            if (step && list.length) {
              e.preventDefault();
              return setAt((list.indexOf(chosen!) + step + list.length) % list.length);
            }
            if (e.key === 'Escape') {
              e.stopPropagation();
              setOpen(false);
              return button.current?.focus();
            }
            if (e.key !== 'Enter') return;
            // Never the message around it.
            e.preventDefault();
            if (chosen) take(chosen);
          }}
          className="mb-1 h-9 w-full rounded-lg bg-transparent px-3 placeholder:text-muted focus:outline-none"
        />
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-label="Issues"
          className="max-h-64 overflow-y-auto"
        >
          {list.map((i) => (
            <li
              key={i.number}
              id={`${id}-${i.number}`}
              role="option"
              aria-selected={i === chosen}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => take(i)}
              className={cx(
                'flex min-h-9 cursor-pointer items-center gap-3 rounded-lg px-3 hover:bg-raised',
                i === chosen && 'bg-raised',
              )}
            >
              <span className="shrink-0 text-muted">#{i.number}</span>
              <span className="min-w-0 truncate">{i.title}</span>
            </li>
          ))}
          {!list.length && q && found.data && <li className="px-3 py-2 text-muted">None</li>}
        </ul>
      </Pop>
    </div>
  );
}
