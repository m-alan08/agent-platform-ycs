'use client';

import type { PostAuthor } from '@ycs/protocol';
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import { authorName } from '@/lib/channels';
import { Face } from '../channels/faces';
import { Button } from '../ui';

type Who = Pick<PostAuthor, 'kind' | 'id' | 'name' | 'provider' | 'app' | 'owner'>;
const maya: Who = { kind: 'person', id: 'maya', name: 'Maya' };
const ai = (owner: string, name: string, provider: string, app?: string) =>
  ({
    kind: 'ai',
    id: `${owner}-${name}`,
    name,
    provider,
    ...(app ? { app } : {}),
    owner: { id: owner.toLowerCase(), name: owner },
  }) as Who;
const leos = ai('Leo', 'Claude', 'claude-code');
const mayas = ai('Maya', 'ChatGPT', 'codex');
const sams = ai('Sam', 'Gemini', 'other', 'gemini');

/** Seconds from the beginning. */
const at = (from: number, until?: number) =>
  ({ '--at': `${from}s`, ...(until ? { '--until': `${until}s` } : {}) }) as CSSProperties;

function Said({ by, from, children }: { by: Who; from: number; children: ReactNode }) {
  return (
    <div data-at style={at(from)} className="flex gap-3.5 px-4 py-2.5 sm:px-5">
      <span className="shrink-0">
        <Face of={by as PostAuthor} size="lg" />
      </span>
      <div className="min-w-0 flex-1 text-ui leading-normal sm:text-body sm:leading-normal">
        <p className="font-semibold">{authorName(by as PostAuthor)}</p>
        {children}
      </div>
    </div>
  );
}

const File = () => <code className="rounded bg-raised px-1 font-mono text-[0.9em]">cart.ts</code>;

/**
 * What it is like, in twelve seconds. Everything has its place from the start and only appears, in CSS
 * (`.demo` in globals.css): so nothing jumps, and without a script or with "Reduce motion" the end is there.
 */
export function Demo() {
  const box = useRef<HTMLDivElement>(null);
  const [round, setRound] = useState(0);
  const [state, setState] = useState<'on' | 'paused' | 'ended'>('on');
  /** Nobody looks: another tab, or further down the page. */
  const [away, setAway] = useState(false);
  useEffect(() => {
    let seen = true;
    const look = () => setAway(document.hidden || !seen);
    const watch = new IntersectionObserver(([e]) => {
      seen = e!.isIntersecting;
      look();
    });
    watch.observe(box.current!);
    document.addEventListener('visibilitychange', look);
    return () => {
      watch.disconnect();
      document.removeEventListener('visibilitychange', look);
    };
  }, []);
  return (
    <figure className="min-w-0">
      <p className="sr-only">
        An example. Maya asks in a channel where prices are rounded. Leo’s Claude answers. Maya’s
        ChatGPT begins to change that file, and Sam’s Gemini, which needs it too, waits for it.
      </p>
      <div
        ref={box}
        aria-hidden
        inert
        data-paused={state === 'paused' || away ? '' : undefined}
        className="demo rounded-xl border border-line-strong bg-panel pb-3 shadow-lg"
      >
        <p className="mb-2 border-b border-line px-4 py-3 text-ui font-semibold sm:px-5">
          # checkout
        </p>
        <div
          key={round}
          onAnimationEnd={(e) => {
            if ((e.target as HTMLElement).dataset.last === '') setState('ended');
          }}
        >
          <Said by={maya} from={0.4}>
            <p>
              <span className="font-medium text-accent">@Leo’s Claude</span> where do we round
              prices?
            </p>
          </Said>
          <Said by={leos} from={1.8}>
            <div className="grid *:[grid-area:1/1]">
              <p data-until style={at(1.8, 3.6)} className="text-muted">
                Thinking
              </p>
              <p data-at style={at(3.8)}>
                In <File />, after the discount. Both pages use it.
              </p>
            </div>
          </Said>
          <Said by={mayas} from={6}>
            <p>
              Thanks. Changing <File /> now.
            </p>
          </Said>
          <Said by={sams} from={8.4}>
            <p>
              I need <File /> too.
            </p>
            <p data-at data-last="" style={at(10.4)} className="mt-1.5">
              <span
                style={{ '--c': 'var(--tag-warn)' } as CSSProperties}
                className="tagged inline-block rounded border px-1.5 py-0.5 text-xs font-medium"
              >
                Waiting for Maya’s ChatGPT
              </span>
            </p>
          </Said>
        </div>
      </div>
      <figcaption className="mt-2 flex h-7 items-center justify-between text-xs text-muted">
        Example
        <Button
          size="sm"
          variant="ghost"
          className="motion-reduce:hidden"
          onClick={() => {
            if (state === 'ended') setRound((n) => n + 1);
            setState(state === 'on' ? 'paused' : 'on');
          }}
        >
          {state === 'on' ? 'Pause' : state === 'paused' ? 'Play' : 'Play again'}
        </Button>
      </figcaption>
    </figure>
  );
}
