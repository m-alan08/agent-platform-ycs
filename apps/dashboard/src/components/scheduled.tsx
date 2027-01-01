'use client';

import type { ChatSchedule } from '@ycs/protocol';
import Link from 'next/link';
import { api } from '@/lib/api';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';
import { standingLine, stoppedOf, whenLine } from '@/lib/schedules';
import { NeedRow } from './need-row';
import { ActionButton } from './ui';

/** The person's own scheduled messages. An older server has none. */
export function useSchedules() {
  const { me } = useIdentity();
  return useResource(me ? `schedules:${me.id}` : null, () =>
    api.schedules(`human:${me!.id}`).then(
      (r) => r.schedules,
      () => [] as ChatSchedule[],
    ),
  );
}

function Actions({ s, me, onDone }: { s: ChatSchedule; me: string; onDone: () => void }) {
  const as = { kind: 'human' as const, id: me };
  const off = !!s.paused || !!s.stopped;
  return (
    <div className="flex shrink-0 gap-1">
      <ActionButton
        size="xs"
        variant={s.stopped ? 'soft' : 'ghost'}
        pendingLabel="…"
        aria-label={`${off ? 'Resume' : 'Pause'}: ${s.text}`}
        action={() => api.updateSchedule(s.id, { as, paused: !off }).then(onDone)}
      >
        {off ? 'Resume' : 'Pause'}
      </ActionButton>
      <ActionButton
        size="xs"
        variant="ghost"
        pendingLabel="…"
        aria-label={`Delete: ${s.text}`}
        action={() => api.deleteSchedule(s.id, `human:${me}`).then(onDone)}
      >
        Delete
      </ActionButton>
    </div>
  );
}

/** In the settings: what is sent later, to pause and delete. Nothing while there is none. */
export function ScheduledRows() {
  const { me } = useIdentity();
  const { data, reload } = useSchedules();
  if (!me || !data?.length) return null;
  return (
    <>
      {data.map((s) => {
        const standing = standingLine(s);
        const where = s.chatId ? s.chatTitle : (s.repository ?? 'New chat');
        return (
          <li key={s.id} className="flex items-center gap-3 px-4 py-3">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium" title={s.text}>
                {s.text}
              </span>
              <span className="block text-xs break-words text-muted">
                {[whenLine(s), where].filter(Boolean).join(' · ')}
              </span>
              {standing && (
                <span className="block text-xs break-words text-muted">
                  {s.pending ? (
                    <Link href={`/chats/${s.pending.chatId}`} className="hover:underline">
                      {standing}
                    </Link>
                  ) : (
                    standing
                  )}
                </span>
              )}
            </span>
            <Actions s={s} me={me.id} onDone={reload} />
          </li>
        );
      })}
    </>
  );
}

/** Under "Needs you": those that stopped by themselves, with why. */
export function StoppedSchedules({ schedules }: { schedules: ReturnType<typeof useSchedules> }) {
  const { me } = useIdentity();
  if (!me) return null;
  return (
    <>
      {stoppedOf(schedules.data).map((s) => (
        <NeedRow key={s.id} mark="failed" title={s.text} text={standingLine(s)}>
          <Actions s={s} me={me.id} onDone={schedules.reload} />
        </NeedRow>
      ))}
    </>
  );
}
