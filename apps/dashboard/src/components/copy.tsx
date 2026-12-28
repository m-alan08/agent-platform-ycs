'use client';

import { useEffect, useState } from 'react';
import { cx } from '@/lib/format';

/** Copies a text, and says so when the browser does not let it. */
export function Copy({
  text,
  label,
  className,
}: {
  text: string;
  label: string;
  className?: string;
}) {
  const [result, setResult] = useState<'' | 'Copied' | 'Could not copy'>('');
  useEffect(() => {
    if (!result) return;
    const t = setTimeout(() => setResult(''), 2000);
    return () => clearTimeout(t);
  }, [result]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setResult('Copied');
    } catch {
      setResult('Could not copy');
    }
  };
  return (
    <button
      type="button"
      aria-label={result || label}
      onClick={() => void copy()}
      className={cx(
        'inline-flex h-7 items-center gap-1.5 rounded-lg px-1.5 text-xs text-muted hover:bg-raised hover:text-fg focus-visible:outline-2 focus-visible:outline-accent',
        className,
      )}
    >
      <svg
        viewBox="0 0 24 24"
        aria-hidden
        className="size-3.5 fill-none stroke-current stroke-2 [stroke-linecap:round] [stroke-linejoin:round]"
      >
        {result === 'Copied' ? (
          <path d="M5 13l4 4L19 7" />
        ) : (
          <>
            <rect x="9" y="9" width="11" height="11" rx="2" />
            <path d="M5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1" />
          </>
        )}
      </svg>
      <span aria-live="polite">{result}</span>
    </button>
  );
}
