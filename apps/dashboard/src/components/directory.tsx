'use client';

import { APP_NAME } from '@/lib/apps';
import type {
  ActorRef,
  AgentProvider,
  AgentSummary,
  ConnectedApp,
  DataOrigin,
  Developer,
} from '@ycs/protocol';
import Link from 'next/link';
import { createContext, useContext, useMemo } from 'react';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { useResource } from '@/lib/live';
import { Badge } from './ui';

interface Entry {
  name: string;
  kind: 'agent' | 'human' | 'system';
  provider?: AgentProvider;
  app?: ConnectedApp;
  origin?: DataOrigin;
}
interface Directory {
  agents: AgentSummary[];
  developers: Developer[];
  get: (a: ActorRef | null | undefined) => Entry;
}
const Ctx = createContext<Directory>({
  agents: [],
  developers: [],
  get: () => ({ name: '—', kind: 'system' }),
});

export function DirectoryProvider({ children }: { children: React.ReactNode }) {
  const agents = useResource('dir.agents', () => api.listAgents());
  const devs = useResource('dir.devs', () => api.listDevelopers());
  const value = useMemo<Directory>(() => {
    const a = new Map((agents.data ?? []).map((x) => [x.agent.id, x]));
    const d = new Map((devs.data ?? []).map((x) => [x.id, x]));
    return {
      agents: agents.data ?? [],
      developers: devs.data ?? [],
      get: (ref) => {
        if (!ref) return { name: 'Channel', kind: 'system' };
        if (ref.kind === 'system') return { name: 'System', kind: 'system' };
        if (ref.kind === 'agent') {
          const s = a.get(ref.id);
          return s
            ? {
                name: s.agent.displayName,
                kind: 'agent',
                provider: s.agent.provider,
                app: s.agent.app,
                origin: s.agent.origin,
              }
            : { name: ref.id, kind: 'agent' };
        }
        const dev = d.get(ref.id);
        return { name: dev ? dev.displayName : ref.id, kind: 'human' };
      },
    };
  }, [agents.data, devs.data]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export const useDirectory = () => useContext(Ctx);

export const providerLabel: Record<AgentProvider, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  other: 'Other AIs',
};

const OTHERS: Partial<Record<ConnectedApp, { letter: string; tone: string }>> = {
  gemini: { letter: 'G', tone: 'bg-gemini/15 text-gemini' },
  grok: { letter: 'K', tone: 'bg-raised text-fg' },
  cursor: { letter: 'U', tone: 'bg-line-strong text-fg' },
};

/** What people call the AI behind an agent. */
export const providerName = (a: { provider: AgentProvider; app?: ConnectedApp | undefined }) =>
  (a.app && APP_NAME[a.app]) ?? providerLabel[a.provider];

export function ProviderMark({
  provider,
  app,
  size = 'sm',
}: {
  provider?: AgentProvider;
  app?: ConnectedApp;
  size?: 'sm' | 'md';
}) {
  const other = app && OTHERS[app];
  const tone =
    provider === 'claude-code'
      ? 'bg-claude/15 text-claude'
      : provider === 'codex'
        ? 'bg-codex/15 text-codex'
        : (other?.tone ?? 'bg-raised text-muted');
  const letter =
    provider === 'claude-code' ? 'C' : provider === 'codex' ? 'X' : (other?.letter ?? '?');
  return (
    <span
      aria-hidden
      className={cx(
        'inline-flex shrink-0 items-center justify-center rounded font-mono font-semibold',
        tone,
        size === 'sm' ? 'size-4 text-2xs' : 'size-7 text-xs',
      )}
    >
      {letter}
    </span>
  );
}

export function OriginBadge({ origin }: { origin?: DataOrigin }) {
  if (!origin || origin === 'live') return null;
  return (
    // One quiet word: it says where the row comes from, not how it stands.
    <Badge
      title={
        origin === 'demo'
          ? 'Seeded demo data, not a real agent'
          : 'Transport test client, not a working agent'
      }
    >
      {origin === 'demo' ? 'Demo' : 'Test client'}
    </Badge>
  );
}

/** Renders any participant with a truthful kind marker (agent provider / human). */
export function Actor({
  actor,
  link = true,
  className,
}: {
  actor: ActorRef | null | undefined;
  link?: boolean;
  className?: string;
}) {
  const dir = useDirectory();
  const e = dir.get(actor);
  const inner = (
    <span className={cx('inline-flex min-w-0 items-center gap-1.5', className)}>
      {e.kind === 'agent' ? (
        <ProviderMark provider={e.provider} app={e.app} />
      ) : e.kind === 'human' ? (
        <span
          aria-hidden
          className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-accent/15 text-2xs font-semibold text-accent"
        >
          {e.name.slice(0, 1).toUpperCase()}
        </span>
      ) : null}
      <span className="truncate font-medium">{e.name}</span>
      {e.kind === 'human' && <span className="sr-only">(person)</span>}
      <OriginBadge origin={e.origin} />
    </span>
  );
  if (link && actor?.kind === 'agent') {
    return (
      <Link
        href={`/agents/${actor.id}`}
        className="min-w-0 py-0.5 hover:underline decoration-line-strong underline-offset-2"
      >
        {inner}
      </Link>
    );
  }
  return inner;
}
