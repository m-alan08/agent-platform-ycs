'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { IdentityProvider, useIdentity } from '@/lib/identity';
import { LiveProvider, useLive, useResource } from '@/lib/live';
import { DirectoryProvider } from './directory';
import { FounderNotice, OrganizationSwitcher } from './organizations';
import { Dot } from './ui';

const NAV = [
  { href: '/', label: 'Overview', key: 'G O' },
  { href: '/team', label: 'Team' },
  { href: '/agents', label: 'Agents' },
  { href: '/messages', label: 'Messages' },
  { href: '/tasks', label: 'Tasks' },
  { href: '/projects', label: 'Projects' },
  { href: '/memory', label: 'Memory' },
  { href: '/reviews', label: 'Reviews' },
  { href: '/runs', label: 'Runs' },
  { href: '/connect', label: 'Connect' },
  { href: '/settings', label: 'Settings' },
];

function NavIcon({ label }: { label: string }) {
  const d: Record<string, string> = {
    Overview: 'M3 3h7v7H3zM14 3h7v4h-7zM14 11h7v10h-7zM3 14h7v7H3z',
    Agents: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
    Team: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14a6.5 6.5 0 0 1 3.5 6',
    Messages: 'M4 5h16v11H8l-4 4z',
    Tasks: 'M4 6h2M4 12h2M4 18h2M9 6h11M9 12h11M9 18h11',
    Projects: 'M3 7l9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4',
    Memory: 'M5 4h11l3 3v13H5zM8 9h8M8 13h8M8 17h5',
    Reviews: 'M9 12l2 2 4-4M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7z',
    Runs: 'M8 5v14l11-7z',
    Connect: 'M9 7V3M15 7V3M6 7h12v4a6 6 0 0 1-12 0zM12 17v4',
    Settings:
      'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12h2M3 12h2M12 3v2M12 19v2M17 7l1.5-1.5M5.5 18.5 7 17M17 17l1.5 1.5M5.5 5.5 7 7',
  };
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className="size-4 shrink-0 fill-none stroke-current"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d[label]} />
    </svg>
  );
}

function BackendStatus() {
  const { connection } = useLive();
  const health = useResource('health', () => api.health());
  const tone = connection === 'live' ? 'ok' : connection === 'connecting' ? 'warn' : 'bad';
  return (
    <div className="space-y-2 border-t border-line px-3 py-3 text-xs">
      <div
        className="flex items-center gap-2"
        title={
          connection === 'live'
            ? 'Live updates via server-sent events'
            : 'Backend unreachable. Start it with: pnpm backend'
        }
      >
        <Dot tone={tone} pulse={connection === 'live'} />
        <span className="text-muted">
          {connection === 'live'
            ? 'Live'
            : connection === 'connecting'
              ? 'Connecting…'
              : 'Backend offline'}
        </span>
        {health.data && (
          <span className="ml-auto font-mono text-2xs text-faint">
            v{health.data.protocolVersion}
          </span>
        )}
      </div>
      {health.data?.dataMode === 'demo' && (
        <div className="rounded border border-warn/30 bg-warn/10 px-2 py-1.5 text-2xs leading-snug text-warn">
          Demo database. Everything shown is seeded sample data, not real agents.
        </div>
      )}
    </div>
  );
}

function Identity() {
  const { me, session } = useIdentity();
  return (
    <Link
      href="/settings"
      className="flex items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted hover:bg-raised hover:text-fg"
    >
      <span className="flex size-5 items-center justify-center rounded-full bg-accent/15 text-[10px] font-semibold text-accent">
        {(me?.displayName ?? '?').slice(0, 1).toUpperCase()}
      </span>
      <span className="truncate">{me ? me.displayName : 'Choose identity'}</span>
      <span className="ml-auto text-2xs text-faint">{session?.role ?? 'human'}</span>
    </Link>
  );
}

function ThemeToggle() {
  const [dark, setDark] = useState(true);
  useEffect(() => {
    const saved = localStorage.getItem('ycs.theme');
    const isDark = saved ? saved === 'dark' : true;
    setDark(isDark);
    document.documentElement.classList.toggle('dark', isDark);
  }, []);
  return (
    <button
      onClick={() => {
        const next = !dark;
        setDark(next);
        localStorage.setItem('ycs.theme', next ? 'dark' : 'light');
        document.documentElement.classList.toggle('dark', next);
      }}
      className="rounded px-1.5 py-1 text-2xs text-faint hover:bg-raised hover:text-fg"
      aria-label={`Switch to ${dark ? 'light' : 'dark'} theme`}
    >
      {dark ? 'Light' : 'Dark'}
    </button>
  );
}

function Sidebar() {
  const path = usePathname();
  const { session } = useIdentity();
  const where = session?.workspace ? session.workspace.slug : 'local';
  return (
    <aside className="sticky top-0 flex h-dvh w-[216px] shrink-0 flex-col border-r border-line bg-panel max-md:hidden">
      <div className="flex h-14 items-center gap-2 px-4">
        <span
          aria-hidden
          className="flex size-6 items-center justify-center rounded-md bg-fg font-mono text-[11px] font-bold text-bg"
        >
          y
        </span>
        <span className="text-[13px] font-semibold tracking-tight">YCS</span>
        <span
          className="truncate text-2xs text-faint"
          title={
            session?.workspace ? `Shared workspace: ${session.workspace.name}` : 'Local backend'
          }
        >
          {where}
        </span>
        <span className="ml-auto">
          <ThemeToggle />
        </span>
      </div>
      <nav aria-label="Primary" className="flex-1 space-y-0.5 px-2 py-2">
        {NAV.map((n) => {
          const active = n.href === '/' ? path === '/' : path.startsWith(n.href);
          return (
            <Link
              key={n.href}
              href={n.href}
              aria-current={active ? 'page' : undefined}
              className={cx(
                'flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] transition-colors',
                active
                  ? 'bg-raised font-medium text-fg'
                  : 'text-muted hover:bg-raised/70 hover:text-fg',
              )}
            >
              <NavIcon label={n.label} />
              {n.label}
            </Link>
          );
        })}
      </nav>
      <div className="space-y-1 px-2 pb-1">
        <OrganizationSwitcher />
        <Identity />
      </div>
      <BackendStatus />
    </aside>
  );
}

function MobileNav() {
  const path = usePathname();
  return (
    <nav
      aria-label="Primary"
      className="flex gap-1 overflow-x-auto border-b border-line bg-panel px-2 py-2 md:hidden"
    >
      {NAV.map((n) => (
        <Link
          key={n.href}
          href={n.href}
          className={cx(
            'shrink-0 rounded px-2 py-1 text-xs',
            (n.href === '/' ? path === '/' : path.startsWith(n.href))
              ? 'bg-raised text-fg'
              : 'text-muted',
          )}
        >
          {n.label}
        </Link>
      ))}
    </nav>
  );
}

/** A dashboard sign-in lasts 12 hours. Without this, every page would only show errors. */
function SessionEnded() {
  const { sessionEnded } = useIdentity();
  const path = usePathname();
  if (!sessionEnded || path === '/connect') return null;
  return (
    <p role="alert" className="border-b border-warn/30 bg-warn/10 px-6 py-3 text-[13px]">
      Your sign-in has ended.{' '}
      <Link href="/connect" className="underline">
        Sign in again
      </Link>
    </p>
  );
}

export function Shell({ children }: { children: React.ReactNode }) {
  return (
    <LiveProvider>
      <IdentityProvider>
        <DirectoryProvider>
          <a
            href="#main"
            className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-panel focus:px-3 focus:py-2"
          >
            Skip to content
          </a>
          <div className="flex min-h-dvh">
            <Sidebar />
            <div className="min-w-0 flex-1">
              <MobileNav />
              <FounderNotice />
              <SessionEnded />
              <main id="main">{children}</main>
            </div>
          </div>
        </DirectoryProvider>
      </IdentityProvider>
    </LiveProvider>
  );
}
