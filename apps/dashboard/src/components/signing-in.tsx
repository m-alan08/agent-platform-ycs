'use client';

import { useEffect, useRef, useState } from 'react';
import { CodeField } from '@/components/app-ais';
import { Button } from '@/components/ui';
import { theApp } from '@/lib/desktop';
import { SIGNING_IN } from '@/lib/signin';

/** While the person signs in, in their browser: the app opens this page again by itself. */
export function SigningIn() {
  const ref = useRef<HTMLDialogElement>(null);
  const [typing, setTyping] = useState(false);
  const [again, setAgain] = useState<() => void>();
  useEffect(() => {
    const begun = (e: Event) => {
      setAgain(() => (e as CustomEvent<() => void>).detail);
      setTyping(false);
      ref.current?.showModal();
    };
    window.addEventListener(SIGNING_IN, begun);
    return () => window.removeEventListener(SIGNING_IN, begun);
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="signing-in"
      className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl border border-line bg-panel p-6 text-center text-fg backdrop:bg-black/50"
    >
      <div className="flex flex-col items-center gap-4">
        <h2 id="signing-in" className="text-lg font-semibold tracking-tight">
          Finish in your browser
        </h2>
        {typing && (
          <CodeField
            label="Code from the browser"
            send={async (code) => (await theApp()?.signInCode(code)) ?? false}
          />
        )}
        <div className="flex gap-2">
          <Button size="sm" onClick={() => again?.()}>
            Open it again
          </Button>
          <Button size="sm" variant="ghost" onClick={() => ref.current?.close()}>
            Cancel
          </Button>
        </div>
        {!typing && (
          <button
            type="button"
            className="text-xs text-muted underline"
            onClick={() => setTyping(true)}
          >
            I have a code
          </button>
        )}
      </div>
    </dialog>
  );
}
