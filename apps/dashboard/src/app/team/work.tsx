'use client';

import type { TeamExchange, TeamWork } from '@ycs/protocol';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ProviderMark, useDirectory } from '@/components/directory';
import { StandingMark } from '@/components/standing';
import { Button, List, Section } from '@/components/ui';
import { when } from '@/lib/chats';
import { lasting, relTime } from '@/lib/format';
import { type Standing, inkOf } from '@/lib/states';

/** What keeps it from going on. */
function waitsText(w: TeamWork): string {
  switch (w.state) {
    case 'waiting':
      return `Waits for ${w.waitsFor ?? 'a person'}`;
    case 'limited':
      return w.until ? `At its limit until ${when(w.until)}` : 'At its limit';
    case 'offline':
      return 'Computer off';
    case 'signed_out':
      return 'Signed out';
    default:
      return 'Up next';
  }
}

/** The mark of a chat that stands like this: whether a person has to do something, or nobody. */
function standingOf(w: TeamWork): Standing {
  if (w.state === 'working') return 'working';
  // A question to a person, a computer that is off, a sign-in: somebody has to act.
  if (w.state === 'waiting' || w.state === 'offline' || w.state === 'signed_out') return 'needs';
  return 'waiting';
}

/** The newest few. The rest on request; the button stays, and the focus with it. */
function Newest<T>({ all, few, row }: { all: T[]; few: number; row: (x: T) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <List>{(open ? all : all.slice(0, few)).map(row)}</List>
      {all.length > few && (
        <Button
          size="sm"
          variant="ghost"
          className="mt-1"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Show less' : `Show all ${all.length}`}
        </Button>
      )}
    </>
  );
}

/** By the server's clock, which goes on here between two reads. */
function useServerTime(now: string, read: number): number {
  const [here, setHere] = useState(read);
  useEffect(() => {
    const t = setInterval(() => setHere(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return Date.parse(now) + Math.max(0, here - read);
}

export function Work({ work, now, read }: { work: TeamWork[]; now: string; read: number }) {
  const time = useServerTime(now, read);
  // Which repository: only where they are of several.
  const several = new Set(work.map((w) => w.projectName)).size > 1;
  const row = (w: TeamWork) => <WorkRow key={w.id} w={w} time={time} several={several} />;
  const working = work.filter((w) => w.state === 'working');
  const waiting = work.filter((w) => w.state !== 'working');
  return (
    <>
      <Section title="Working now">
        {working.length ? (
          <Newest all={working} few={20} row={row} />
        ) : (
          <p className="text-ui text-muted">Nobody is working right now.</p>
        )}
      </Section>
      {waiting.length > 0 && (
        <Section title="Waiting">
          <Newest all={waiting} few={20} row={row} />
        </Section>
      )}
    </>
  );
}

function WorkRow({ w, time, several }: { w: TeamWork; time: number; several: boolean }) {
  const { get } = useDirectory();
  const ai = w.agentId ? get({ kind: 'agent', id: w.agentId }) : undefined;
  const below = w.state === 'working' ? w.step : waitsText(w);
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <ProviderMark provider={ai?.provider} app={ai?.app} size="md" />
      <div className="min-w-0 flex-1">
        <div className="flex gap-1.5">
          <span className="min-w-0 truncate font-medium">{w.personName}</span>
          <span className="max-w-[50%] shrink-0 truncate text-muted">{w.agentName}</span>
          {several && (
            <span className="ml-auto max-w-[30%] shrink-0 truncate text-xs text-muted">
              {w.projectName}
            </span>
          )}
        </div>
        <div className="truncate">
          {w.chatId ? (
            <Link href={`/chats/${w.chatId}`} className="hover:underline">
              {w.title}
            </Link>
          ) : (
            w.title
          )}
        </div>
        {below && <div className="truncate text-xs text-muted">{below}</div>}
      </div>
      <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted tabular-nums">
        {/* The words in the row say it, so the mark has none of its own. */}
        <StandingMark standing={standingOf(w)} ink={inkOf(ai)} label="" />
        {lasting(time - Date.parse(w.since))}
      </span>
    </li>
  );
}

function becameText(e: TeamExchange): string | null {
  const who = e.toOwner?.name ?? 'a teammate';
  switch (e.state) {
    case 'waiting':
      return `Waits for ${who}`;
    case 'allowed':
      return `${who}’s AI is answering`;
    case 'answered':
      return e.answer ?? null;
    case 'dismissed':
      return 'Dismissed';
    case 'expired':
      return 'Not answered';
    case 'not_sent':
      return 'Not sent';
    default:
      return null;
  }
}

export function Exchanges({ exchanges }: { exchanges: TeamExchange[] }) {
  if (!exchanges.length) return null;
  return (
    <Section title="Between AIs">
      <Newest all={exchanges} few={10} row={(e) => <ExchangeRow key={e.id} e={e} />} />
    </Section>
  );
}

function ExchangeRow({ e }: { e: TeamExchange }) {
  const chat = e.fromChatId ?? e.toChatId;
  const became = becameText(e);
  // A person asked it themselves: "who knows" a path from their chat, or, on a server before
  // 1.27.0, in a channel. Then the name is theirs and not an AI's.
  const person = e.fromName === e.fromOwner.name;
  return (
    <li className="px-4 py-3">
      <div className="flex gap-3 text-xs text-muted">
        <span className="min-w-0 flex-1 truncate">
          {`${person ? e.fromName : `${e.fromOwner.name}’s ${e.fromName}`} ${e.kind === 'question' ? 'asks' : 'tells'} ${e.toOwner?.name ?? 'a teammate'}`}
        </span>
        <span className="shrink-0 text-faint tabular-nums">{relTime(e.at)}</span>
      </div>
      <p className="mt-0.5 line-clamp-2 break-words">
        {chat ? (
          <Link href={`/chats/${chat}`} className="hover:underline">
            {e.text}
          </Link>
        ) : (
          e.text
        )}
      </p>
      {became && <p className="mt-0.5 line-clamp-2 text-xs break-words text-muted">{became}</p>}
    </li>
  );
}
