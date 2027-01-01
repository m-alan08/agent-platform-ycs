'use client';

import Link from 'next/link';
import { forwardRef, useEffect, useRef, useState } from 'react';
import { cx } from '@/lib/format';
import { Mark } from './pop';

type Tone = 'neutral' | 'ok' | 'warn' | 'bad' | 'info' | 'accent' | 'claude' | 'codex';
const toneCls: Record<Tone, string> = {
  neutral: 'text-muted',
  ok: 'text-ok',
  warn: 'text-warn',
  bad: 'text-bad',
  info: 'text-info',
  accent: 'text-fg',
  claude: 'text-claude',
  codex: 'text-codex',
};

/** How something stands, in a word. The word has the colour, without a box around it. */

export function Badge({
  tone = 'neutral',
  children,
  title,
  className,
}: {
  tone?: Tone;
  children: React.ReactNode;
  title?: string;
  className?: string;
}) {
  return (
    <span
      title={title}
      className={cx(
        'inline-flex h-5 shrink-0 items-center gap-1 text-xs font-medium whitespace-nowrap',
        toneCls[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Dot({
  tone,
  pulse,
  label,
}: {
  tone: 'ok' | 'warn' | 'bad' | 'faint' | 'info';
  pulse?: boolean;
  label?: string;
}) {
  const c = { ok: 'bg-ok', warn: 'bg-warn', bad: 'bg-bad', faint: 'bg-faint', info: 'bg-info' }[
    tone
  ];
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      className={cx('inline-block size-2 shrink-0 rounded-full', c, pulse && 'live-pulse')}
    />
  );
}

/** What a button that talks to the server is doing. */
export type Pending = 'idle' | 'pending' | 'done';

/** How long "Saved" stays before the button is itself again. */
const DONE_MS = 1500;

/**
 * One server call at a time. A second press while the first is under way does nothing, also before
 * the button has been drawn as busy. `run` resolves to false when the call failed or was skipped.
 */
export function usePending() {
  const [state, setState] = useState<Pending>('idle');
  const busy = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const run = async (call: () => Promise<unknown>, onError?: (e: Error) => void) => {
    if (busy.current) return false;
    busy.current = true;
    clearTimeout(timer.current);
    setState('pending');
    try {
      await call();
      setState('done');
      timer.current = setTimeout(() => setState('idle'), DONE_MS);
      return true;
    } catch (e) {
      setState('idle');
      onError?.(e as Error);
      return false;
    } finally {
      busy.current = false;
    }
  };
  return [state, run] as const;
}

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  /** `soft`: the main one where there is no room to be loud, as in the sidebar. */
  variant?: 'primary' | 'soft' | 'ghost' | 'outline' | 'danger';
  size?: 'xs' | 'sm' | 'md';
  state?: Pending;
  /** What the button says while the server is asked, and once it has agreed. */
  pendingLabel?: string;
  doneLabel?: string;
};
const buttonClass = ({
  variant,
  size,
  className,
}: Pick<BtnProps, 'variant' | 'size' | 'className'>) =>
  cx(
    'inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-progress aria-disabled:opacity-60',
    size === 'xs' && 'h-6 px-2 text-xs max-md:h-8 max-md:px-2.5',
    size === 'sm' && 'h-7 px-2.5 text-xs',
    (size ?? 'md') === 'md' && 'h-8 px-3 text-ui',
    // A button's words stay on one line, unless it is made for long ones.
    !className?.includes('whitespace-') && 'whitespace-nowrap',
    variant === 'primary' && 'bg-fg text-bg hover:opacity-90',
    variant === 'soft' && 'bg-fg/10 text-fg hover:bg-fg/15',
    variant === 'outline' && 'border border-line-strong bg-panel text-fg hover:bg-raised',
    variant === 'ghost' && 'text-muted hover:bg-raised hover:text-fg',
    variant === 'danger' && 'border border-bad/30 text-bad hover:bg-bad/10',
    className,
  );

/** Looks like a button and is a link: it leads to a page or a file. */
export const ButtonLink = ({
  variant = 'outline',
  size = 'md',
  className,
  ...p
}: React.AnchorHTMLAttributes<HTMLAnchorElement> & Pick<BtnProps, 'variant' | 'size'>) => (
  <a {...p} className={buttonClass({ variant, size, className })} />
);

export const Button = forwardRef<HTMLButtonElement, BtnProps>(function Button(
  {
    variant = 'outline',
    size = 'md',
    type = 'button',
    state = 'idle',
    pendingLabel,
    doneLabel,
    className,
    children,
    onClick,
    ...p
  },
  ref,
) {
  const pending = state === 'pending';
  const done = state === 'done' && !!doneLabel;
  const label = pending ? (pendingLabel ?? children) : done ? doneLabel : children;
  return (
    <button
      ref={ref}
      // The browser default is "submit", which makes any other button in a form send it.
      type={type}
      {...p}
      {...(p['aria-label'] && (pending || done) ? { 'aria-label': undefined } : {})}
      // Not `disabled`: that would take the keyboard focus away from the button that was pressed.
      aria-disabled={pending || undefined}
      aria-busy={pending || undefined}
      onClick={(e) => {
        if (pending) return e.preventDefault();
        onClick?.(e);
      }}
      className={buttonClass({ variant, size, className })}
    >
      {pending && <span aria-hidden className="spinner" />}
      {done && <Check />}
      {pendingLabel || doneLabel ? <span aria-live="polite">{label}</span> : label}
    </button>
  );
});

/** A button that is its own server call. */
export function ActionButton({
  action,
  onFail,
  ...p
}: Omit<BtnProps, 'state' | 'onClick'> & {
  action: () => Promise<unknown>;
  onFail?: (e: Error) => void;
}) {
  const [state, run] = usePending();
  return <Button {...p} state={state} onClick={() => void run(action, onFail)} />;
}

export const Check = ({ className }: { className?: string }) => (
  <svg
    viewBox="0 0 24 24"
    aria-hidden
    className={cx('check size-3.5 shrink-0 fill-none stroke-ok stroke-[3]', className)}
  >
    <path pathLength={1} d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const field =
  'rounded-lg border border-line-strong bg-panel px-2.5 text-ui text-fg placeholder:text-faint focus:border-faint aria-invalid:border-bad';
export const Input = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...p }, ref) {
    return (
      <input
        ref={ref}
        {...p}
        className={cx(field, 'h-8', !className?.includes('w-') && 'w-full', className)}
      />
    );
  },
);
export const Textarea = forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(function Textarea({ className, ...p }, ref) {
  return (
    <textarea
      ref={ref}
      {...p}
      className={cx(field, 'w-full min-h-20 py-2 leading-relaxed', className)}
    />
  );
});
export function Select({
  className,
  children,
  ...p
}: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      {...p}
      className={cx(field, 'h-8 pr-7', !className?.includes('w-') && 'w-full', className)}
    >
      {children}
    </select>
  );
}
export function Label({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="mb-1 block text-2xs font-medium text-muted">
      {children}
    </label>
  );
}

export function PageHeader({
  title,
  description,
  actions,
  wide,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  /** Over a page that fills the window. Any other title stands over its column. */
  wide?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <header className="sticky top-0 z-10 border-b border-line bg-bg">
      <div
        className={cx(
          'flex min-h-14 items-center gap-4 px-6 max-sm:px-4',
          !wide && 'mx-auto max-w-3xl',
        )}
      >
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-semibold tracking-tight">{title}</h1>
          {description && <p className="truncate text-xs text-muted">{description}</p>}
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      {children}
    </header>
  );
}

export function Section({
  title,
  count,
  action,
  children,
  className,
}: {
  title: string;
  count?: number;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cx('min-w-0', className)}>
      <div className="mb-2 flex h-6 items-center gap-2">
        <h2 className="min-w-0 truncate text-ui font-semibold">{title}</h2>
        {count !== undefined && <span className="text-2xs text-faint tabular-nums">{count}</span>}
        <div className="flex-1" />
        {action}
      </div>
      {children}
    </section>
  );
}

export function Panel({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cx('rounded-xl border border-line bg-panel', className)}>{children}</div>;
}

/** Rows with nothing around them: a name, a state, a button. Their words stand under the page's title. */
export const List = ({ children }: { children: React.ReactNode }) => (
  <ul className="-mx-4 divide-y divide-line border-y border-line text-ui">{children}</ul>
);

/** The one column of a page, under its title. */
export const Page = ({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) => (
  <div className={cx('mx-auto w-full max-w-3xl space-y-8 p-6 max-sm:px-4', className)}>
    {children}
  </div>
);

/** Details that show when somebody asks for them (docs/design.md). */
export function Fold({
  title,
  count,
  open = false,
  onOpen,
  children,
}: {
  title: string;
  count?: number;
  open?: boolean;
  onOpen?: () => void;
  children: React.ReactNode;
}) {
  return (
    <details
      open={open}
      onToggle={(e) => e.currentTarget.open && onOpen?.()}
      className="group -mx-4"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-4 py-2.5 text-ui font-medium hover:bg-raised/50 [&::-webkit-details-marker]:hidden">
        {title}
        {!!count && <span className="text-xs font-normal text-faint">{count}</span>}
        <span aria-hidden className="ml-auto text-faint transition-transform group-open:rotate-90">
          ›
        </span>
      </summary>
      <div className="px-4 pt-2 pb-4 text-ui">{children}</div>
    </details>
  );
}

/** Choices that most people never need, behind one button. A dot shows that one is in use. */
export function Menu({
  label,
  active,
  children,
}: {
  label: string;
  active?: boolean;
  children: React.ReactNode;
}) {
  return (
    <details data-menu className="relative">
      <summary className="flex h-8 cursor-pointer list-none items-center gap-1.5 rounded-lg border border-line-strong bg-panel px-3 text-ui font-medium hover:bg-raised [&::-webkit-details-marker]:hidden">
        {label}
        {active && <Dot tone="info" label="in use" />}
      </summary>
      <div className="absolute top-full right-0 z-20 mt-1 w-56 space-y-2 rounded-xl border border-line bg-panel p-3 shadow-lg">
        {children}
      </div>
    </details>
  );
}

/** On or off, at once. Inside a label, which is its name. */
export const Switch = ({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) => (
  <span className="relative inline-flex h-4.5 w-8 shrink-0">
    <input
      type="checkbox"
      role="switch"
      checked={on}
      onChange={(e) => onChange(e.target.checked)}
      className="peer absolute inset-0 cursor-pointer appearance-none rounded-full bg-faint checked:bg-ok"
    />
    <span
      aria-hidden
      className="pointer-events-none absolute top-0.5 left-0.5 size-3.5 knob rounded-full bg-bg peer-checked:translate-x-3.5"
    />
  </span>
);

export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1 px-6 py-10 text-center">
      <p className="text-ui font-medium text-fg">{title}</p>
      {children && <div className="max-w-md text-xs leading-relaxed text-muted">{children}</div>}
    </div>
  );
}

export function Mono({
  children,
  className,
  title,
}: {
  children: React.ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span title={title} className={cx('font-mono text-xs text-muted', className)}>
      {children}
    </span>
  );
}

export function KV({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[80px_1fr] items-baseline gap-3 py-1.5 text-ui">
      <dt className="text-xs text-faint">{k}</dt>
      <dd className="min-w-0 truncate">{children}</dd>
    </div>
  );
}

export function Tabs<T extends string>({
  value,
  onChange,
  tabs,
  more = [],
}: {
  value: T;
  onChange: (v: T) => void;
  tabs: Array<{ id: T; label: string; count?: number }>;
  /** The ones few people need, in one list after the others. */
  more?: Array<{ id: T; label: string; count?: number }>;
}) {
  const inMore = more.some((t) => t.id === value);
  return (
    <div
      role="tablist"
      className="flex gap-1 overflow-x-auto overflow-y-hidden border-b border-line px-3"
    >
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cx(
            'relative flex h-10 shrink-0 items-center gap-1.5 px-2 text-ui',
            value === t.id ? 'text-fg' : 'text-muted hover:text-fg',
          )}
        >
          {value === t.id && (
            <Mark group="tab" className="absolute inset-x-0 bottom-0 h-0.5 bg-fg" />
          )}
          {t.label}
          {t.count !== undefined && t.count > 0 && (
            <span className="text-2xs text-faint tabular-nums">{t.count}</span>
          )}
        </button>
      ))}
      {more.length > 0 && (
        <select
          aria-label="More"
          value={inMore ? value : ''}
          onChange={(e) => onChange(e.target.value as T)}
          className={cx(
            'field-sizing-content h-10 shrink-0 cursor-pointer border-b-2 bg-transparent px-2 text-ui [&_option]:bg-panel [&_option]:text-fg',
            inMore ? 'border-fg text-fg' : 'border-transparent text-muted hover:text-fg',
          )}
        >
          <option value="" disabled>
            More
          </option>
          {more.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label} ({t.count})
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

export function ErrorNote({ error }: { error: Error | null }) {
  if (!error) return null;
  return (
    // In the page's column, so that it starts where the title does.
    <div className="mx-auto w-full max-w-3xl px-6 pt-6 max-sm:px-4">
      <div role="alert" className="text-ui break-words text-bad">
        {error.message}
      </div>
    </div>
  );
}

export function NavLink({
  href,
  children,
  className,
}: {
  href: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Link
      href={href}
      className={cx('hover:underline decoration-line-strong underline-offset-2', className)}
    >
      {children}
    </Link>
  );
}

/** Why a choice is already made. */
export const LastUsed = ({ shown }: { shown: boolean }) =>
  shown ? <span className="pop inline-block text-2xs text-muted">Last used</span> : null;
