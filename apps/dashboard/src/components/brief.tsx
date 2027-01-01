'use client';

import type { ChatBrief } from '@ycs/protocol';
import { useState } from 'react';
import { api } from '@/lib/api';
import { briefRows } from '@/lib/chats';
import { Skeleton } from './skeleton';

/** What the next AI was given when it took over at a limit: one line, and the rest when opened. */
export function Brief({
  chatId,
  runId,
  toName,
}: {
  chatId: string;
  runId: string;
  toName: string;
}) {
  const [brief, setBrief] = useState<ChatBrief | null>(null);
  const [failed, setFailed] = useState(false);
  const load = async () => {
    if (brief) return;
    setFailed(false);
    try {
      setBrief(await api.chatBrief(chatId, runId));
    } catch {
      setFailed(true);
    }
  };
  return (
    <details
      className="text-ui text-muted"
      onToggle={(e) => {
        if (e.currentTarget.open) void load();
      }}
    >
      <summary className="mx-auto w-fit cursor-pointer list-none rounded underline decoration-line-strong underline-offset-4 hover:text-fg [&::-webkit-details-marker]:hidden">
        What {toName} was given
      </summary>
      <div className="mt-4 rounded-xl bg-raised/60 px-5 py-4 leading-relaxed">
        {failed ? (
          'Could not load it. Close and open to try again.'
        ) : !brief ? (
          <Skeleton shape="lines" rows={2} />
        ) : (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2">
            {briefRows(brief).map((r) => (
              <div key={r.label} className="contents">
                <dt className="text-faint">{r.label}</dt>
                <dd className="min-w-0 break-words whitespace-pre-wrap text-fg">
                  {r.lines.join('\n')}
                </dd>
              </div>
            ))}
            <div className="contents">
              <dt />
              <dd>The chat so far, too.</dd>
            </div>
          </dl>
        )}
      </div>
    </details>
  );
}
