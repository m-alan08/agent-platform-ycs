'use client';

import { useState } from 'react';
import type { FaceKind } from '@/lib/ai-faces';
import { type AiLook, HUES, ICONS, type FaceIcon, setLook, useLooks } from '@/lib/ai-looks';
import { AiPortrait } from './ai-faces';
import { Button } from './ui';

const KINDS: Array<{ kind: FaceKind; name: string }> = [
  { kind: 'claude', name: 'Claude' },
  { kind: 'codex', name: 'ChatGPT' },
  { kind: 'gemini', name: 'Gemini' },
  { kind: 'grok', name: 'Grok' },
];
const said = (hue: string) => (hue === 'ink' ? 'Black' : hue[0]!.toUpperCase() + hue.slice(1));

/** How somebody sees each AI. Nobody else does. */
export function AiLookRows() {
  const looks = useLooks();
  const [open, setOpen] = useState<FaceKind | null>(null);
  return KINDS.map(({ kind, name }) => {
    const look = looks[kind];
    const row = (part: string, all: Array<{ label: string; look: AiLook; on: boolean }>) => (
      <div role="group" aria-label={`${part}: ${name}`} className="flex flex-wrap gap-1.5">
        {all.map((o) => (
          <button
            key={o.label}
            type="button"
            aria-label={o.label}
            aria-pressed={o.on}
            title={o.label}
            onClick={() => setLook(kind, o.look)}
            className="rounded-lg border-2 border-transparent p-1.5 hover:bg-raised aria-pressed:border-fg"
          >
            <AiPortrait kind={kind} look={o.look} className="size-7" />
          </button>
        ))}
      </div>
    );
    return (
      <li key={kind} className="px-4 py-3">
        <div className="flex items-center gap-3">
          <AiPortrait kind={kind} lively className="size-7" />
          <span className="min-w-0 flex-1 font-medium">{name}</span>
          <Button
            size="sm"
            aria-label={`Change look: ${name}`}
            aria-expanded={open === kind}
            onClick={() => setOpen(open === kind ? null : kind)}
          >
            {open === kind ? 'Done' : 'Change'}
          </Button>
        </div>
        {open === kind && (
          <div className="mt-3 space-y-2">
            {row(
              'Color',
              HUES.map((hue) => ({
                label: said(hue),
                look: { ...look, hue },
                on: look.hue === hue,
              })),
            )}
            {row(
              'Icon',
              (Object.keys(ICONS) as FaceIcon[]).map((icon) => ({
                label: ICONS[icon],
                look: { ...look, icon },
                on: look.icon === icon,
              })),
            )}
          </div>
        )}
      </li>
    );
  });
}
