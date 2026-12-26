'use client';

import { type ReactNode, useId, useState } from 'react';
import { cx } from '@/lib/format';
import { Check } from './ui';

interface ControlProps {
  id: string;
  'aria-invalid': boolean | undefined;
  'aria-describedby': string | undefined;
  /** Set once what was typed has been tidied, so that the change is seen. */
  'data-tidied': true | undefined;
  onBlur: () => void;
}

/**
 * A field that is checked when it is left, not while it is first typed. Once wrong it says so under
 * itself until it is put right. `tidy` is applied on leaving, so that the person sees what is sent.
 */
export function Field({
  value,
  problem,
  tidy,
  onTidy,
  check = true,
  eager,
  className,
  children,
}: {
  value: string;
  problem: (value: string) => string | null;
  tidy?: (value: string) => string;
  onTidy?: (value: string) => void;
  /** A green check once it is right. Not for a list, which shows its choice itself. */
  check?: boolean;
  /** Say what is wrong before the field is left: after a failed submit. */
  eager?: boolean;
  className?: string;
  children: (props: ControlProps) => ReactNode;
}) {
  const id = useId();
  const [first] = useState(value);
  const [left, setLeft] = useState(false);
  const [tidiedTo, setTidiedTo] = useState<string>();
  const wrong = left || eager ? problem(value) : null;
  const right = check && left && !!value && !wrong;
  const note = `${id}-problem`;
  return (
    <div className={cx('w-full min-w-0', className)}>
      <div className="relative">
        {children({
          id,
          'aria-invalid': wrong ? true : undefined,
          'aria-describedby': wrong ? note : undefined,
          'data-tidied': tidiedTo === value ? true : undefined,
          onBlur: () => {
            const tidied = tidy?.(value) ?? value;
            if (tidied !== value) {
              onTidy?.(tidied);
              setTidiedTo(tidied);
            }
            // Passing through an empty field with Tab is not a mistake yet.
            if (value || value !== first) setLeft(true);
          },
        })}
        {right && (
          <Check className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2" />
        )}
      </div>
      {/* Its room is always there, so that a button below does not move from under the pointer. */}
      <p id={note} aria-live="polite" className="-mb-2 min-h-4 text-xs text-bad">
        {wrong}
      </p>
    </div>
  );
}
