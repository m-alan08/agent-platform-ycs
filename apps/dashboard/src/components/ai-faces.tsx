'use client';

import { useEffect, useRef } from 'react';
import { type AiFaceOf, type FaceKind, type FaceState, sayFaces } from '@/lib/ai-faces';
import { cx } from '@/lib/format';
import { enliven, hop } from '@/lib/lively';
import { dotsOf } from '@/lib/worlds';

/**
 * The three dots of our icon as two eyes and a mouth. Each kind of AI has its own, so that it is known
 * without its colour. On a square of 32.
 */
const DRAWN: Record<FaceKind, { eye: React.ReactNode; mouth: React.ReactNode; apart?: number }> = {
  claude: { eye: <circle r="3.1" />, mouth: <circle cx="16" cy="22.3" r="2.3" /> },
  codex: {
    eye: <rect x="-2.1" y="-4.6" width="4.2" height="9.2" rx="2.1" />,
    mouth: <rect x="11.5" y="21" width="9" height="2.8" rx="1.4" />,
  },
  gemini: {
    eye: <rect x="-3.8" y="-1.7" width="7.6" height="3.6" rx="1.8" />,
    mouth: <path d="M11.2 19.8h9.6a4.8 4.8 0 0 1-9.6 0Z" />,
  },
  grok: {
    eye: <rect x="-2.6" y="-2.6" width="5.2" height="5.2" rx="1.2" />,
    mouth: <rect x="17" y="21" width="6" height="2.8" rx="1.4" />,
    apart: 6.5,
  },
  cursor: {
    eye: <path d="M-3.4-1.6h6.8a3.4 3.4 0 0 1-6.8 0Z" />,
    mouth: <rect x="13" y="21.2" width="6" height="2.8" rx="1.4" />,
  },
  other: {
    eye: <circle r="2.4" />,
    mouth: <rect x="13" y="20.8" width="6" height="2.4" rx="1.2" />,
  },
};

/** One face. It says nothing by itself: whoever uses it names the AI and how it stands. */
export function AiPortrait({
  kind,
  state = 'awake',
  lively,
  className,
}: {
  kind: FaceKind;
  state?: FaceState;
  /** It answers the person (`lib/lively.ts`). Not in a log: there it stands for who wrote. */
  lively?: boolean;
  className?: string;
}) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => (lively && ref.current ? enliven(ref.current) : undefined), [lively]);
  // It has answered, or is there again: both as the server says.
  const was = useRef(state);
  useEffect(() => {
    if (lively && state === 'awake' && was.current !== 'awake' && ref.current) hop(ref.current);
    was.current = state;
  }, [state, lively]);
  const { eye, mouth, apart = 5.6 } = DRAWN[kind];
  return (
    <svg
      ref={ref}
      viewBox="0 0 32 32"
      aria-hidden
      data-face={kind}
      data-state={state}
      className={cx('face shrink-0', className)}
    >
      <rect width="32" height="32" rx="9" className="face-skin" />
      <g className="face-look">
        {[-apart, apart].map((dx, i) => (
          <g key={dx} transform={`translate(${16 + dx} 13)`}>
            <g className="face-mark" style={{ animationDelay: `${i * 0.16}s` }}>
              <g className="face-eye">{eye}</g>
            </g>
          </g>
        ))}
        <g className="face-mark" style={{ animationDelay: '0.32s' }}>
          {mouth}
        </g>
      </g>
    </svg>
  );
}

/** The person's AIs, above the start page's question. Their place is kept free until they are known. */
export function AiPortraits({ faces, sent }: { faces: AiFaceOf[]; sent: boolean }) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (sent)
      for (const el of row.current?.querySelectorAll('.face:not([data-state=asleep])') ?? [])
        hop(el);
  }, [sent]);
  const said = sayFaces(faces);
  return (
    <div className="mb-3.5 flex h-10 justify-center [@media(height<30rem)]:hidden">
      {faces.length > 0 && (
        <div ref={row} role="img" aria-label={said} title={said} className="flex gap-1.5">
          {faces.map((f) => (
            <AiPortrait key={f.kind} kind={f.kind} state={f.state} lively className="size-10" />
          ))}
        </div>
      )}
    </div>
  );
}

const COLOURS = ['--art-claude', '--art-codex', '--art-gemini'];

/** A picture and nothing else. It rests, and makes room where the window is low. */
export function Worlds({ gone }: { gone: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const g = canvas?.getContext('2d');
    if (!canvas || !g) return;
    const draw = () => {
      const [w, h] = [canvas.clientWidth, canvas.clientHeight];
      const sharp = Math.min(window.devicePixelRatio || 1, 3);
      canvas.width = Math.round(w * sharp);
      canvas.height = Math.round(h * sharp);
      g.setTransform(sharp, 0, 0, sharp, 0, 0);
      const css = getComputedStyle(canvas);
      const colours = COLOURS.map((c) => css.getPropertyValue(c));
      for (const d of dotsOf(w, h)) {
        g.fillStyle = colours[d.i]!;
        g.beginPath();
        g.arc(d.x, d.y, d.r, 0, 2 * Math.PI);
        g.fill();
      }
    };
    const seen = new ResizeObserver(draw);
    seen.observe(canvas);
    return () => seen.disconnect();
  }, []);
  return (
    <canvas
      ref={ref}
      aria-hidden
      data-worlds
      className={cx(
        'pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-[18dvh] max-h-44 w-full opacity-90 dark:opacity-75 [@media(height<40rem)]:hidden',
        gone && '!opacity-0 [transition:opacity_0.15s]',
      )}
    />
  );
}
