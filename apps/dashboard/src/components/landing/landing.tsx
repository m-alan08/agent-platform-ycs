'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';
import { isMac, known } from '@/lib/front';
import { still } from '@/lib/motion';
import { ButtonLink } from '../ui';
import { Demo } from './demo';

const FILE = 'https://github.com/m-alan08/agent-platform-ycs/releases/latest/download/Agentycs.dmg';

/** The front page: for everybody at /download, for strangers also at /. It asks the server nothing. */
export function Landing() {
  const [mac, setMac] = useState(true);
  const [back, setBack] = useState(false);
  useEffect(() => {
    setMac(isMac(navigator.userAgent, navigator.maxTouchPoints));
    setBack(known());
  }, []);
  const first = useRef<HTMLElement>(null);
  return (
    <main id="main" className="mx-auto min-h-dvh max-w-6xl px-5 pb-20 sm:px-8">
      <header className="flex h-16 items-center justify-between">
        <span className="flex items-center gap-2.5 text-body font-semibold tracking-tight">
          <img src="/icon.svg" alt="" className="size-7" />
          Agentycs
        </span>
        <ButtonLink href={back ? '/' : '/sign-in'} variant="ghost">
          {back ? 'Open Agentycs' : 'Sign in'}
        </ButtonLink>
      </header>

      <div className="grid items-center gap-x-14 gap-y-12 pt-8 lg:min-h-[34rem] lg:grid-cols-[5fr_6fr] lg:pt-0">
        <div>
          <h1 className="text-[2.25rem] leading-[1.1] font-semibold tracking-[-0.025em] sm:text-[3.25rem] sm:leading-[1.06]">
            Your team’s AIs, working together.
          </h1>
          <p className="mt-4 text-base text-muted sm:text-lg">
            Everyone brings their own. They share what they know.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            {mac && (
              <ButtonLink
                href={FILE}
                variant="primary"
                size="lg"
                // The download goes on by itself. What comes after it is further down.
                onClick={() =>
                  first.current?.scrollIntoView({
                    behavior: still() ? 'auto' : 'smooth',
                    block: 'center',
                  })
                }
              >
                Download for Mac
              </ButtonLink>
            )}
            {/* Another key: it is the main button at once, without fading into it. */}
            <ButtonLink
              key={mac ? 'second' : 'main'}
              href="/sign-in"
              variant={mac ? 'outline' : 'primary'}
              size="lg"
            >
              Use in browser
            </ButtonLink>
            {!mac && <p className="text-ui text-muted">The app is for Mac.</p>}
          </div>
          <div className="mt-5 max-w-sm space-y-1 text-ui text-muted">
            <p>Your AIs run on your Mac while Agentycs is open. Use them from any browser.</p>
            {mac && <p>Needs an M1 or newer, and macOS 13.</p>}
          </div>
        </div>
        <Demo />
      </div>

      <div className="mt-20 grid gap-x-10 gap-y-8 border-t border-line pt-10 sm:grid-cols-3">
        <Point title="Bring your own AI">
          Claude, ChatGPT, Gemini or Grok, each with its person’s own account.
        </Point>
        <Point title="Ask a teammate’s AI">It answers when its person allows it.</Point>
        <Point title="No two AIs in each other’s way">
          They are warned before they change the same lines.
        </Point>
      </div>

      {mac && (
        <section ref={first} aria-labelledby="first" className="mt-20 space-y-6">
          <h2 id="first" className="text-[22px] font-semibold tracking-tight">
            The first time you open it
          </h2>
          <ol className="grid gap-x-10 gap-y-8 sm:grid-cols-3">
            <Step n={1} text="Drag Agentycs to Applications, then open it.">
              <img src="/icon.svg" alt="" className="size-10" />
              <svg viewBox="0 0 32 8" className="w-8 fill-none stroke-muted" strokeWidth={1.5}>
                <path d="M0 4h30M27 1l3 3-3 3" />
              </svg>
              <span className="h-8 w-10 rounded-lg border border-line-strong bg-raised" />
            </Step>
            <Step n={2} text="Your Mac does not know us yet. Press Done.">
              <span className="flex w-36 flex-col items-center gap-2 rounded-lg border border-line-strong bg-raised p-3 text-2xs">
                “Agentycs” Not Opened
                <span className="w-full rounded bg-fg py-0.5 text-center text-bg">Done</span>
              </span>
            </Step>
            <Step
              n={3}
              text="In System Settings, choose Privacy & Security, scroll down, and press Open Anyway."
            >
              <span className="flex w-36 flex-col gap-2 rounded-lg border border-line-strong bg-raised p-3 text-2xs">
                Privacy &amp; Security
                <span className="self-end rounded border border-line-strong px-1.5 py-0.5">
                  Open Anyway
                </span>
              </span>
            </Step>
          </ol>
        </section>
      )}
    </main>
  );
}

function Point({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="text-body font-semibold">{title}</h2>
      <p className="mt-1 text-body text-muted">{children}</p>
    </section>
  );
}

function Step({ n, text, children }: { n: number; text: string; children: ReactNode }) {
  return (
    <li className="flex flex-col gap-3">
      <div
        aria-hidden
        className="flex h-32 items-center justify-center gap-2 rounded-xl border border-line"
      >
        {children}
      </div>
      <p className="text-body">
        {n}. {text}
      </p>
    </li>
  );
}
