'use client';

import { useEffect, useRef } from 'react';
import { type AiFaceOf, type FaceKind, type FaceState, sayFaces } from '@/lib/ai-faces';
import { type AiLook, type FaceIcon, useLooks } from '@/lib/ai-looks';
import { cx } from '@/lib/format';
import { compose, enliven, feel, hop } from '@/lib/lively';
import { still } from '@/lib/motion';
import { type Look, eachDot, worldsOf } from '@/lib/worlds';

/** The three dots of our icon as two eyes and a mouth, on a square of 32. */
const DRAWN: Record<
  FaceIcon,
  {
    eye: React.ReactNode;
    mouth: React.ReactNode;
    apart?: number;
    /** Behind the face, in its colour. */
    behind?: React.ReactNode;
    /** Before it. */
    on?: React.ReactNode;
  }
> = {
  round: { eye: <circle r="3.1" />, mouth: <circle cx="16" cy="22.3" r="2.3" /> },
  tall: {
    eye: <rect x="-2.1" y="-4.6" width="4.2" height="9.2" rx="2.1" />,
    mouth: <rect x="11.5" y="21" width="9" height="2.8" rx="1.4" />,
  },
  sleek: {
    eye: <rect x="-3.8" y="-1.7" width="7.6" height="3.6" rx="1.8" />,
    mouth: <path d="M11.2 19.8h9.6a4.8 4.8 0 0 1-9.6 0Z" />,
  },
  square: {
    eye: <rect x="-2.6" y="-2.6" width="5.2" height="5.2" rx="1.2" />,
    mouth: <rect x="17" y="21" width="6" height="2.8" rx="1.4" />,
    apart: 6.5,
  },
  half: {
    eye: <path d="M-3.4-1.6h6.8a3.4 3.4 0 0 1-6.8 0Z" />,
    mouth: <rect x="13" y="21.2" width="6" height="2.8" rx="1.4" />,
  },
  cat: {
    eye: <ellipse rx="2.2" ry="3.5" />,
    mouth: <path d="M11.4 20.6c.6 3 4 3 4.6.2.6 2.8 4 2.8 4.6-.2" className="arc" />,
    apart: 6.2,
    behind: <path d="M1.5 12 3-3.2Q3.4-5 5-4l8.5 6ZM30.5 12 29-3.2Q28.6-5 27-4l-8.5 6Z" />,
  },
  robot: {
    eye: <rect x="-3" y="-2.2" width="6" height="4.4" rx="1" />,
    mouth: <path d="M10.5 20.6h11v3.4h-11ZM14.2 20.6v3.4M17.8 20.6v3.4" className="arc thin" />,
    apart: 6,
    behind: <path d="M15 4v-6.2a2.6 2.6 0 1 1 2 0V4Z" />,
  },
  glasses: {
    eye: <circle r="2.1" />,
    mouth: <path d="M12.4 22.2c2 1.7 5.2 1.7 7.2 0" className="arc" />,
    apart: 6,
    on: (
      <path
        d="M5.4 13a4.6 4.6 0 1 0 9.2 0 4.6 4.6 0 1 0-9.2 0ZM17.4 13a4.6 4.6 0 1 0 9.2 0 4.6 4.6 0 1 0-9.2 0ZM14.6 12.4q1.4-1 2.8 0"
        className="arc thin"
      />
    ),
  },
};

/** For everybody the same: a smile is a smile. Which one is seen says `data-mood`. */
const MOUTHS = (
  <>
    <path d="M11 20.4c2.5 4 7.5 4 10 0" className="mouth mouth-smile arc" />
    <path d="M10.4 19.4h11.2a5.6 5.6 0 0 1-11.2 0Z" className="mouth mouth-glad" />
    <ellipse cx="16" cy="22.6" rx="2.7" ry="3.4" className="mouth mouth-wow" />
    <path d="M12.6 23l6.4-1.8" className="mouth mouth-curious arc" />
    <path d="M13.4 21.4c1.4 2 3.8 2 5.2 0" className="mouth mouth-shy arc" />
    <ellipse cx="16" cy="22.6" rx="3.1" ry="2.5" className="mouth mouth-drowsy" />
    <path d="M13 22.4h6" className="mouth mouth-focused arc" />
    <path d="M11.8 23.8c2.1-3 6.3-3 8.4 0" className="mouth mouth-sorry arc" />
    <path
      d="M10.6 22.6c1.3-2 2.4-2 3.6 0s2.4 2 3.6 0 2.4-2 3.6 0"
      className="mouth mouth-dizzy arc"
    />
    <circle cx="17.6" cy="22.4" r="1.9" className="mouth mouth-whistle" />
  </>
);

/** Beside the face, on the start page alone: what it dreams, whistles and sneezes. */
const PROPS = (
  <g className="face-props">
    <path data-prop="drool" d="M19.6 23.6c2 3 2 5.6 0 5.6s-2-2.6 0-5.6Z" className="wet" />
    <circle data-prop="bubble" cx="21" cy="18.5" r="5" className="wet" />
    {[0, 1, 2].map((i) => (
      <text key={i} data-prop="z" x={26 + i * 3} y={5 - i * 5} fontSize={6 + i * 2}>
        z
      </text>
    ))}
    <text data-prop="note" x="26" y="16" fontSize="11">
      ♪
    </text>
    {[-1, 0, 1].map((i) => (
      <circle key={i} data-prop="drop" cx={16 + i * 5} cy="26" r="1.5" className="wet" />
    ))}
  </g>
);

/** One face. It says nothing by itself: whoever uses it names the AI and how it stands. */
export function AiPortrait({
  kind,
  state = 'awake',
  lively,
  look,
  className,
}: {
  kind: FaceKind;
  state?: FaceState;
  /** Another one than the person chose: where they choose. */
  look?: AiLook;
  /** It answers the person (`lib/lively.ts`). `hops`: by itself too. Not in a log: there it stands for who wrote. */
  lively?: boolean | 'hops';
  className?: string;
}) {
  const ref = useRef<SVGSVGElement>(null);
  useEffect(
    () => (lively && ref.current ? enliven(ref.current, lively === 'hops') : undefined),
    [lively],
  );
  const was = useRef(state);
  useEffect(() => {
    const el = ref.current;
    if (!lively || !el) return;
    compose(el);
    // It has answered, or is there again: both as the server says.
    if (state === 'awake' && was.current !== 'awake') {
      feel(el, 'glad', 1800);
      hop(el);
    }
    was.current = state;
  }, [state, lively]);
  const all = useLooks();
  const { hue, icon } = look ?? all[kind];
  const { eye, mouth, apart = 5.6, behind, on } = DRAWN[icon];
  return (
    <svg
      ref={ref}
      viewBox="0 0 32 32"
      aria-hidden
      data-face={kind}
      data-hue={hue}
      data-state={state}
      className={cx('face shrink-0', className)}
    >
      {behind && <g className="face-skin">{behind}</g>}
      <rect width="32" height="32" rx="9" className="face-skin" />
      <g className="face-look">
        {[-apart, apart].map((dx, i) => (
          <g key={dx} transform={`translate(${16 + dx} 13)`}>
            {lively && (
              <g transform="translate(0 -7)">
                <rect
                  x="-2.8"
                  y="-0.9"
                  width="5.6"
                  height="1.8"
                  rx="0.9"
                  className={`brow brow-${i}`}
                />
              </g>
            )}
            <g className="face-mark" style={{ animationDelay: `${i * 0.16}s` }}>
              <g className="face-eye">
                <g className={`lid lid-${i}`}>{eye}</g>
                {lively && (
                  <>
                    <path
                      d="M-3.3 1.4C-1.8-2.4 1.8-2.4 3.3 1.4"
                      className={`arc arc-eye arc-${i}`}
                    />
                    <path d="M-2.5-2.5 2.5 2.5M2.5-2.5-2.5 2.5" className="arc cross-eye" />
                    <path
                      d={i ? 'M2.6-2.6-2.2 0 2.6 2.6' : 'M-2.6-2.6 2.2 0-2.6 2.6'}
                      className="arc shut-eye"
                    />
                  </>
                )}
              </g>
            </g>
          </g>
        ))}
        <g className="face-mark" style={{ animationDelay: '0.32s' }}>
          <g className="mouth mouth-own">{mouth}</g>
          {lively && MOUTHS}
        </g>
        {on && <g className="face-mark">{on}</g>}
      </g>
      {lively === 'hops' && PROPS}
    </svg>
  );
}

/** The person's AIs, above the start page's question. Their place is kept free until they are known. */
export function AiPortraits({ faces, sent }: { faces: AiFaceOf[]; sent: boolean }) {
  const row = useRef<HTMLDivElement>(null);
  const known = faces.length > 0;
  const before = useRef(false);
  // One after the other: hello when they are there, off when a message is sent, and sorry if it comes back.
  useEffect(() => {
    if (!known && !sent) return;
    const refused = before.current && !sent;
    before.current = sent;
    const all =
      row.current?.querySelectorAll<SVGSVGElement>('.face:not([data-state=asleep])') ?? [];
    [...all].forEach((el, i) => {
      feel(el, refused ? 'sorry' : 'glad', refused ? 3000 : 1600);
      if (!refused) hop(el, { after: sent ? 0 : i * 110 });
    });
  }, [known, sent]);
  const said = sayFaces(faces);
  return (
    <div className="mb-3.5 flex h-10 justify-center [@media(height<30rem)]:hidden">
      {faces.length > 0 && (
        <div ref={row} role="img" aria-label={said} title={said} className="flex gap-1.5">
          {faces.map((f) => (
            <AiPortrait
              key={f.kind}
              kind={f.kind}
              state={f.state}
              lively="hops"
              className="size-10"
            />
          ))}
        </div>
      )}
    </div>
  );
}

const COLOURS = ['--art-claude', '--art-codex', '--art-gemini'];

/** So many steps from shade to light. Dots of one shade are drawn in one go. */
const SHADES = 5;

/**
 * They turn as the pointer moves, spin when somebody presses beside them, and then rest: no picture is
 * drawn while nothing moves. In a low window they make room.
 */
export function Worlds({ gone }: { gone: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const g = canvas?.getContext('2d');
    if (!canvas || !g) return;
    let worlds: ReturnType<typeof worldsOf> = [];
    let [w, h] = [0, 0];
    // They come round to where they rest.
    const now = { turn: still() ? 0 : -0.7, tilt: 0, at: null as Look['at'] };
    const to = { turn: 0, tilt: 0 };
    let spun = 0;
    let frame = 0;
    const draw = () => {
      g.clearRect(0, 0, w, h);
      const css = getComputedStyle(canvas);
      const paths = COLOURS.map(() => Array.from({ length: SHADES }, () => new Path2D()));
      eachDot(worlds, h, now, (d) => {
        const p = paths[d.i]![Math.min(SHADES - 1, Math.floor(d.light * SHADES))]!;
        p.moveTo(d.x + d.r, d.y);
        p.arc(d.x, d.y, d.r, 0, 2 * Math.PI);
      });
      for (const [i, shades] of paths.entries()) {
        g.fillStyle = css.getPropertyValue(COLOURS[i]!);
        for (const [k, p] of shades.entries()) {
          g.globalAlpha = 0.28 + (0.72 * k) / (SHADES - 1);
          g.fill(p);
        }
      }
    };
    const step = () => {
      frame = 0;
      const [a, b] = [to.turn + spun - now.turn, to.tilt - now.tilt];
      now.turn += a * 0.07;
      now.tilt += b * 0.07;
      draw();
      if (Math.abs(a) + Math.abs(b) > 0.002) frame = requestAnimationFrame(step);
    };
    const wake = () => (frame ||= requestAnimationFrame(step));
    const point = (e: PointerEvent) => {
      if (still() || !w) return;
      const r = canvas.getBoundingClientRect();
      now.at = { x: e.clientX - r.left, y: e.clientY - r.top };
      to.turn = (now.at.x / w - 0.5) * 0.9;
      to.tilt = Math.max(-0.35, Math.min(0.25, now.at.y / 2500));
      wake();
    };
    const press = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      const on = e.target instanceof Element && e.target.closest('a, button, textarea, [role]');
      if (still() || e.clientY < r.top || e.clientX < r.left || (on && on.id !== 'main')) return;
      spun += e.clientX - r.left < w / 2 ? -1.6 : 1.6;
      wake();
    };
    const leave = () => {
      now.at = null;
      to.turn = to.tilt = 0;
      wake();
    };
    const seen = new ResizeObserver(() => {
      [w, h] = [canvas.clientWidth, canvas.clientHeight];
      const sharp = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(w * sharp);
      canvas.height = Math.round(h * sharp);
      g.setTransform(sharp, 0, 0, sharp, 0, 0);
      worlds = worldsOf(w, h);
      draw();
      wake();
    });
    seen.observe(canvas);
    addEventListener('pointermove', point, { passive: true });
    addEventListener('pointerdown', press, { passive: true });
    document.documentElement.addEventListener('pointerleave', leave);
    return () => {
      seen.disconnect();
      cancelAnimationFrame(frame);
      removeEventListener('pointermove', point);
      removeEventListener('pointerdown', press);
      document.documentElement.removeEventListener('pointerleave', leave);
    };
  }, []);
  return (
    <canvas
      ref={ref}
      aria-hidden
      data-worlds
      className={cx(
        'pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-[21dvh] max-h-52 w-full dark:opacity-85 [@media(height<40rem)]:hidden',
        gone && '!opacity-0 [transition:opacity_0.15s]',
      )}
    />
  );
}
