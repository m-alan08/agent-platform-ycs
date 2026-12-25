'use client';

import { type ReactNode, useEffect, useState } from 'react';
import { ButtonLink } from '@/components/ui';

const FILE = 'https://github.com/m-alan08/agent-platform-ycs/releases/latest/download/Agentycs.dmg';

/** For everybody, signed in or not. */
export default function DownloadPage() {
  const [mac, setMac] = useState(true);
  useEffect(() => {
    // An iPad says that it is a Mac.
    setMac(/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2);
  }, []);
  return (
    <main id="main" className="mx-auto flex min-h-dvh max-w-xl flex-col gap-12 px-4 py-16">
      <div className="flex flex-col items-center gap-5 text-center">
        <h1 className="text-[26px] font-medium tracking-tight">Agentycs</h1>
        {mac ? (
          <ButtonLink href={FILE} variant="primary">
            Download for Mac
          </ButtonLink>
        ) : (
          <p className="font-medium">Open this page on a Mac.</p>
        )}
        <p className="text-xs text-muted">Needs an M1 or newer, and macOS 13.</p>
      </div>
      <section aria-labelledby="first" className="space-y-4">
        <h2 id="first" className="text-center font-medium">
          The first time you open it
        </h2>
        <ol className="grid gap-4 sm:grid-cols-3">
          <Step n={1} text="Drag Agentycs to Applications, then open it.">
            <span className="size-9 rounded-lg bg-fg" />
            <svg viewBox="0 0 32 8" className="w-8 fill-none stroke-muted" strokeWidth={1.5}>
              <path d="M0 4h30M27 1l3 3-3 3" />
            </svg>
            <span className="h-8 w-10 rounded-md border border-line-strong bg-raised" />
          </Step>
          <Step n={2} text="Your Mac does not know us yet. Press Done.">
            <span className="flex w-28 flex-col items-center gap-2 rounded-lg border border-line-strong bg-raised p-3 text-[10px]">
              “Agentycs” Not Opened
              <span className="w-full rounded bg-fg py-0.5 text-center text-bg">Done</span>
            </span>
          </Step>
          <Step
            n={3}
            text="In System Settings, choose Privacy & Security, scroll down, and press Open Anyway."
          >
            <span className="flex w-28 flex-col gap-2 rounded-lg border border-line-strong bg-raised p-3 text-[10px]">
              Privacy &amp; Security
              <span className="self-end rounded border border-line-strong px-1.5 py-0.5">
                Open Anyway
              </span>
            </span>
          </Step>
        </ol>
      </section>
    </main>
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
      <p>
        {n}. {text}
      </p>
    </li>
  );
}
