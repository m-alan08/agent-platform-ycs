'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { IdentityProvider, useIdentity } from '@/lib/identity';
import { LiveProvider, useLive, useResource } from '@/lib/live';
import { applyTheme } from '@/lib/theme';
import { DirectoryProvider } from './directory';
import { FounderNotice, OrganizationSwitcher } from './organizations';
import { Dot } from './ui';

const NAV = [
  { href: '/', label: 'Overview' },
  { href: '/tasks', label: 'Tasks' },
  { href: '/messages', label: 'Messages' },
  { href: '/agents', label: 'Agents' },
  { href: '/team', label: 'Team' },
  { href: '/connect', label: 'Connect' },
];
/** Needed now and then: one click away, and open while one of them is on screen. */
const MORE = [
  { href: '/reviews', label: 'Reviews' },
  { href: '/runs', label: 'Runs' },
  { href: '/memory', label: 'Memory' },
  { href: '/projects', label: 'Projects' },
];
const ALL = [...NAV, ...MORE, { href: '/settings', label: 'Settings' }];

const isActive = (href: string, path: string) =>
  href === '/' ? path === '/' : path.startsWith(href);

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

/** Says something only when something is wrong. Screen readers hear both. */
function BackendStatus() {
  const { connection } = useLive();
  if (connection === 'live')
    return (
      <p role="status" className="sr-only">
        Live
      </p>
    );
  return (
    <p role="status" className="flex items-center gap-2 px-4 pb-3 text-xs text-muted">
      <Dot tone={connection === 'connecting' ? 'warn' : 'bad'} />
      {connection === 'connecting' ? 'Connecting…' : 'Server offline'}
    </p>
  );
}

function DemoNotice() {
  const health = useResource('health', () => api.health());
  if (health.data?.dataMode !== 'demo') return null;
  return (
    <p className="border-b border-warn/30 bg-warn/10 px-6 py-2 text-xs text-warn max-sm:px-4">
      Sample data. These are not real agents.
    </p>
  );
}

function Identity() {
  const { me } = useIdentity();
  const path = usePathname();
  return (
    <Link
      href="/settings"
      aria-label="Settings"
      aria-current={path.startsWith('/settings') ? 'page' : undefined}
      className={cx(
        'flex items-center gap-2.5 rounded-md px-2 py-2 text-[13px] hover:bg-raised',
        path.startsWith('/settings') ? 'bg-raised font-medium text-fg' : 'text-muted',
      )}
    >
      <span
        aria-hidden
        className="flex size-5 items-center justify-center rounded-full bg-accent/15 text-[10px] font-semibold text-accent"
      >
        {(me?.displayName ?? '?').slice(0, 1).toUpperCase()}
      </span>
      <span className="min-w-0 flex-1 truncate">{me?.displayName ?? 'Settings'}</span>
      <NavIcon label="Settings" />
    </Link>
  );
}

function NavItem({ href, label }: { href: string; label: string }) {
  const active = isActive(href, usePathname());
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cx(
        'flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] transition-colors',
        active ? 'bg-raised font-medium text-fg' : 'text-muted hover:bg-raised/70 hover:text-fg',
      )}
    >
      <NavIcon label={label} />
      {label}
    </Link>
  );
}

function Sidebar() {
  const path = usePathname();
  return (
    <aside className="sticky top-0 flex h-dvh w-[216px] shrink-0 flex-col border-r border-line bg-panel max-md:hidden">
      <div className="flex h-14 items-center px-4 text-[15px] font-semibold tracking-tight">
        Agentycs
      </div>
      <nav aria-label="Primary" className="flex-1 space-y-0.5 overflow-y-auto px-2 py-2">
        {NAV.map((n) => (
          <NavItem key={n.href} {...n} />
        ))}
        <details open={MORE.some((n) => isActive(n.href, path))} className="group">
          <summary className="flex h-8 cursor-pointer list-none items-center gap-2.5 rounded-md px-2 text-[13px] text-muted hover:bg-raised/70 hover:text-fg [&::-webkit-details-marker]:hidden">
            <span aria-hidden className="w-4 text-center transition-transform group-open:rotate-90">
              ›
            </span>
            More
          </summary>
          <div className="space-y-0.5">
            {MORE.map((n) => (
              <NavItem key={n.href} {...n} />
            ))}
          </div>
        </details>
      </nav>
      <div className="space-y-1 px-2 pb-2">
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
      className="flex shrink-0 gap-1 overflow-x-auto border-b border-line bg-panel px-2 py-2 md:hidden"
    >
      {ALL.map((n) => (
        <Link
          key={n.href}
          href={n.href}
          aria-current={isActive(n.href, path) ? 'page' : undefined}
          className={cx(
            'shrink-0 rounded px-2 py-1 text-xs',
            isActive(n.href, path) ? 'bg-raised text-fg' : 'text-muted',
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
  useEffect(() => applyTheme(), []);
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
            <div className="flex h-dvh min-w-0 flex-1 flex-col">
              <MobileNav />
              <DemoNotice />
              <FounderNotice />
              <SessionEnded />
              {/* It scrolls by itself, so notices above it never push a page off the screen. */}
              <main id="main" className="relative min-h-0 flex-1 overflow-y-auto">
                {children}
              </main>
            </div>
          </div>
        </DirectoryProvider>
      </IdentityProvider>
    </LiveProvider>
  );
}
