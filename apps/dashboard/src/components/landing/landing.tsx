'use client';

import '@fontsource-variable/mona-sans/wdth.css';
import './landing.css';
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import { loadConnection } from '@/lib/api';
import { isMac, known } from '@/lib/front';
import { still } from '@/lib/motion';
import { QUESTIONS } from '@/lib/site';
import { play, SPEAKS } from './film';
import { COLOURS } from './worlds';

const FILE = 'https://github.com/m-alan08/agent-platform-ycs/releases/latest/download/Agentycs.dmg';

/**
 * The front page: for everybody at /download, for strangers also at /. It asks the server nothing.
 * Our icon is a bubble with three dots. One is in it from the start, and sees that at the end.
 */
export function Landing() {
  const [mac, setMac] = useState(true);
  const [back, setBack] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const bar = useRef<HTMLElement>(null);
  const first = useRef<HTMLElement>(null);
  useEffect(() => {
    setMac(isMac(navigator.userAgent, navigator.maxTouchPoints));
    // Here without a cookie, but on the way in: with a key from before there were cookies, or back from
    // GitHub with a browser that kept none. The inside of the app knows what to do.
    const { pathname, hash } = window.location;
    if (pathname === '/' && (loadConnection().token || hash === '#signed-in'))
      return window.location.replace(`/?in${hash}`);
    setBack(known() && pathname !== '/');
  }, []);
  useEffect(() => {
    const less = matchMedia('(prefers-reduced-motion: reduce)');
    let end: (() => void) | null = null;
    const begin = () => {
      end?.();
      end = less.matches ? null : play(stage.current!, canvas.current!, bar.current!);
    };
    // It may not have fitted before.
    const again = () => stage.current?.hasAttribute('data-live') || begin();
    begin();
    addEventListener('resize', again);
    less.addEventListener('change', begin);
    return () => {
      removeEventListener('resize', again);
      less.removeEventListener('change', begin);
      end?.();
    };
  }, []);

  const ways = (dark: boolean) => (
    <div className="flex flex-wrap items-center gap-x-7 gap-y-2 sm:shrink-0">
      {mac && (
        <a
          href={FILE}
          className="front-pill"
          data-dark={dark || undefined}
          // The download goes on by itself. What comes after it is at the end of the page.
          onClick={() =>
            first.current?.scrollIntoView({
              behavior: still() ? 'auto' : 'smooth',
              block: 'center',
            })
          }
        >
          Download for Mac
        </a>
      )}
      <a
        key={mac ? 'second' : 'main'}
        href="/sign-in"
        className={mac ? 'front-link' : 'front-pill'}
        data-dark={dark || undefined}
      >
        Use in browser
      </a>
      {!mac && <span className="text-ui opacity-70">The app is for Mac.</span>}
    </div>
  );

  return (
    <main id="main" className="front !overflow-visible">
      <header ref={bar} className="front-bar flex h-16 items-center justify-between px-5 sm:px-8">
        <span className="text-lg font-bold tracking-[-0.04em]">Agentycs</span>
        <a href={back ? '/' : '/sign-in'} className="py-2 text-body font-medium hover:underline">
          {back ? 'Open Agentycs' : 'Sign in'}
        </a>
      </header>

      <div ref={stage} className="stage">
        <div className="stage-window">
          <canvas ref={canvas} aria-hidden />

          <section
            data-scene={0}
            className="scene flex flex-col px-5 pt-16 pb-7 sm:items-center sm:justify-center sm:pb-16 sm:text-center"
          >
            <div
              aria-hidden
              className="flex flex-1 items-center justify-center gap-[4vw] sm:flex-none sm:gap-[min(3vw,2.75rem)] sm:pb-[7svh]"
            >
              {[0, 1, 2].map((i) => (
                <Disc key={i} i={i} className="w-[25vw] sm:w-[min(12vw,21svh,11rem)]" />
              ))}
            </div>
            <h1
              aria-label="Get your AIs talking."
              className="text-[15vw] sm:text-[min(6vw,11svh,5.25rem)]"
            >
              <Letters text="Get your/AIs talking." />
            </h1>
            <div className="mt-6 flex flex-col gap-5 sm:mt-[min(2rem,4svh)] sm:items-center">
              {ways(false)}
              <div className="text-ui leading-normal opacity-60">
                <p>Your AIs run on your Mac while Agentycs is open. Use them from any browser.</p>
                {mac && <p>Needs an M1 or newer, and macOS 13.</p>}
              </div>
            </div>
          </section>

          <section data-scene={1} className="scene flex items-center px-5">
            <h2
              aria-label="Alone, every AI is its own world."
              className="text-[12vw] sm:mx-auto sm:w-full sm:max-w-5xl sm:px-8 sm:text-[min(4.6vw,4rem)]"
            >
              <Letters text="Alone, every/AI|is its/own world." />
            </h2>
          </section>

          <section
            data-scene={2}
            className="scene grid content-center gap-x-[5vw] gap-y-10 px-5 pt-20 pb-10 sm:px-[max(2rem,50vw-30rem)] sm:grid-cols-[minmax(0,4fr)_minmax(0,6fr)] sm:items-center sm:pt-16"
          >
            <div>
              <h2
                aria-label="Now they ask each other."
                className="text-[12vw] sm:text-[min(3.8vw,3.25rem)]"
              >
                <Letters text="Now they ask+each other." />
              </h2>
              <p className="mt-4 max-w-sm text-base leading-normal opacity-60">
                Claude, ChatGPT, Gemini and Grok, in one chat with your team. A teammate’s AI
                answers you when its person allows it.
              </p>
            </div>
            <div className="space-y-[min(4.5svh,2rem)] text-[1.125rem] leading-snug sm:text-[min(1.6vw,1.25rem)]">
              <Says turn={0} name="Maya’s ChatGPT">
                Leo’s Claude, where do we round prices?
              </Says>
              <Says turn={1} name="Leo’s Claude">
                In cart.ts, after the discount. Both pages use it.
              </Says>
              <Says turn={2} name="Sam’s Gemini">
                Good. I was about to add a second one.
              </Says>
            </div>
          </section>

          <section
            data-scene={3}
            className="scene grid content-center gap-y-[min(6svh,2.75rem)] px-5 pt-20 pb-10 sm:px-[max(2rem,50vw-30rem)]"
          >
            <h2
              aria-label="And see each other coming."
              className="text-[12vw] sm:text-[min(4.6vw,4rem)]"
            >
              <Letters text="And see each/other coming." />
            </h2>
            <ol className="relative font-mono text-[min(3.4vw,1.125rem)] leading-[2.6] sm:text-[min(1.6vw,1.125rem)] sm:leading-[2.5]">
              <Code n={46}>sum = add(items)</Code>
              <Code n={47} i={0} who="Leo’s Claude" from={2.86}>
                off = discount(sum)
              </Code>
              <Code n={48} i={1} who="Maya’s ChatGPT" from={2.94}>
                return round(sum - off)
              </Code>
              <Code n={48} i={2} who="Sam’s Gemini waits" from={3.04} waits />
            </ol>
            <p className="max-w-md text-base leading-normal opacity-60">
              Before two AIs change the same lines, both are told.
            </p>
          </section>

          <section
            data-scene={4}
            className="scene flex flex-col items-center justify-center gap-[min(4svh,2.25rem)] px-5 pt-14 pb-3 text-center"
          >
            <span data-bubble aria-hidden className="block aspect-square w-[min(56vw,30svh,17rem)]">
              <svg viewBox="240 230 544 544" className="size-full overflow-visible">
                <path d="M512 270c158 0 272 100 272 232S670 734 512 734c-33 0-65-4-95-13l-126 49 34-112c-53-42-85-96-85-156 0-132 114-232 272-232Z" />
                {COLOURS.map((c, i) => (
                  <circle key={c} cx={384 + 128 * i} cy="502" r="48" fill={c} />
                ))}
              </svg>
            </span>
            <h2 aria-label="All in one chat." className="text-[12vw] sm:text-[min(3.8vw,3.25rem)]">
              <Letters text="All in one chat." />
            </h2>
            {ways(true)}
          </section>
        </div>
      </div>

      {mac && (
        <section
          ref={first}
          aria-labelledby="first"
          className="px-5 py-24 sm:px-[max(2rem,50vw-30rem)] sm:py-32"
        >
          <h2 id="first" className="text-[8vw] sm:text-[2rem]">
            The first time you open it
          </h2>
          <ol className="mt-8 border-t border-black text-lg leading-snug">
            <Step>Drag Agentycs to Applications, then open it.</Step>
            <Step>Your Mac does not know us yet. Press Done.</Step>
            <Step>
              In System Settings, choose Privacy &amp; Security, scroll down, and press Open Anyway.
            </Step>
          </ol>
        </section>
      )}

      <section
        aria-labelledby="questions"
        className="px-5 pb-24 sm:px-[max(2rem,50vw-30rem)] sm:pb-32 [&:nth-child(3)]:pt-24"
      >
        <h2 id="questions" className="text-[8vw] sm:text-[2rem]">
          Questions
        </h2>
        <div className="mt-8 border-t border-black">
          {QUESTIONS.map(({ q, a }) => (
            <details key={q} className="group border-b border-black/15">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-lg leading-snug [&::-webkit-details-marker]:hidden">
                <h3>{q}</h3>
                <span aria-hidden className="transition-transform group-open:rotate-45">
                  +
                </span>
              </summary>
              <p className="max-w-2xl pb-6 text-base leading-normal opacity-60">{a}</p>
            </details>
          ))}
        </div>
      </section>
    </main>
  );
}

/** One of the three. The canvas draws it, where there is one. */
const Disc = ({ i, className }: { i: number; className: string }) => (
  <span data-dot={i} className={`disc ${className}`} style={{ background: COLOURS[i] }} />
);

/** One span a letter. A new line: `/` on a phone, `|` on anything wider, `+` on both. */
function Letters({ text }: { text: string }) {
  const all = text.length;
  return (
    <span aria-hidden className="whitespace-nowrap" style={{ '--n': all } as CSSProperties}>
      {[...text].map((letter, i) => {
        if (letter === '+') return <br key={i} />;
        if ('/|'.includes(letter))
          return (
            <span key={i}>
              {' '}
              <br className={letter === '/' ? 'sm:hidden' : 'max-sm:hidden'} />
            </span>
          );
        return (
          <span key={i} className="front-letter" style={{ '--i': i } as CSSProperties}>
            {letter}
          </span>
        );
      })}
    </span>
  );
}

function Says(p: { turn: 0 | 1 | 2; name: string; children: ReactNode }) {
  const { i, at } = SPEAKS[p.turn];
  return (
    <div className="flex gap-4 sm:gap-6">
      <Disc i={i} className="mt-[0.1em] w-10 self-start sm:w-9" />
      <p data-from={at} className="min-w-0 flex-1">
        <span className="block text-[0.72em]" style={{ color: COLOURS[i] }}>
          {p.name}
        </span>
        {p.children}
      </p>
    </div>
  );
}

function Code(p: {
  n: number;
  i?: number;
  who?: string;
  from?: number;
  waits?: boolean;
  children?: ReactNode;
}) {
  const colour = p.i === undefined ? undefined : COLOURS[p.i];
  return (
    <li
      className="front-line flex items-center gap-[0.8em] sm:gap-[1.2em]"
      style={
        {
          '--i': p.n - 46 + (p.waits ? 1 : 0),
          '--n': 4,
          paddingInlineStart: p.waits ? 'min(16vw, 14rem)' : undefined,
        } as CSSProperties
      }
    >
      {!p.waits && <span className="opacity-50">{p.n}</span>}
      {!p.waits && <code>{p.children}</code>}
      {p.i !== undefined && (
        <>
          <Disc i={p.i} className="w-[1.1em]" />
          <span
            data-from={p.from}
            className="font-[family-name:var(--display)] text-[0.85em] whitespace-nowrap"
            style={{ color: colour }}
          >
            {p.who}
          </span>
        </>
      )}
    </li>
  );
}

const Step = ({ children }: { children: ReactNode }) => (
  <li className="grid grid-cols-[2.5rem_1fr] border-b border-black/15 py-5 [counter-increment:step] before:content-[counter(step)] sm:grid-cols-[4rem_1fr]">
    <span>{children}</span>
  </li>
);
