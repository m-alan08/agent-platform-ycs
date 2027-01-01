'use client';

import type { WeekRepository } from '@ycs/protocol';
import Link from 'next/link';
import { ErrorNote, List, Section } from '@/components/ui';
import { api } from '@/lib/api';
import { relTime } from '@/lib/format';
import { usePaced } from '@/lib/live';
import { fourWeeksLine, weekGroups } from '@/lib/week';

/**
 * For the owner: each repository's week, from the server's records. Nothing here is an AI's
 * judgement, and the numbers are of a repository, never of a person.
 */
export function ThisWeek() {
  const week = usePaced('team-week', () => api.teamWeek());
  if (week.error) return <ErrorNote error={week.error} />;
  const all = week.data?.repositories ?? [];
  const several = all.length > 1;
  const shown = all.filter((r) => weekGroups(r).length || fourWeeksLine(r));
  if (!shown.length) return null;
  return (
    <Section title="This week">
      <div className="space-y-4">
        {shown.map((r) => (
          <Repository key={r.projectId} r={r} named={several} />
        ))}
      </div>
    </Section>
  );
}

function Repository({ r, named }: { r: WeekRepository; named: boolean }) {
  const trend = fourWeeksLine(r);
  const groups = weekGroups(r);
  return (
    <div aria-label={r.name}>
      {(named || trend) && (
        <p className="mb-1 flex flex-wrap gap-x-2 text-xs text-muted">
          {named && <span className="font-medium text-fg">{r.name}</span>}
          {trend && (
            <span title="Pull requests from chats, median time from open to merge">{trend}</span>
          )}
        </p>
      )}
      {groups.map((g) => (
        <div key={g.label} className="mt-2">
          <h3 className="mb-1 text-xs text-muted">{g.label}</h3>
          <List>
            {g.rows.map((x) => {
              const words = (
                <>
                  <span className="min-w-0 flex-1 truncate">{x.text}</span>
                  {x.note && <span className="shrink-0 text-xs text-muted">{x.note}</span>}
                  <span className="w-14 shrink-0 text-right text-xs text-faint tabular-nums">
                    {relTime(x.at)}
                  </span>
                </>
              );
              return (
                <li key={x.key}>
                  {x.chatId ? (
                    <Link
                      href={`/chats/${x.chatId}`}
                      className="flex items-center gap-3 px-4 py-2 text-ui hover:bg-raised/50"
                    >
                      {words}
                    </Link>
                  ) : (
                    <div className="flex items-center gap-3 px-4 py-2 text-ui">{words}</div>
                  )}
                </li>
              );
            })}
          </List>
        </div>
      ))}
    </div>
  );
}
