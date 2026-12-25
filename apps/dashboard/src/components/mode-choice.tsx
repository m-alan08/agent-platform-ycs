'use client';

import type { Chat } from '@ycs/protocol';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useResource } from '@/lib/live';
import { Choice } from './composer';

/** How much the AI asks before it does something, in its own words. Also while it works. */
export function ModeChoice({
  chat,
  agentId,
  onChange,
}: {
  chat: Chat;
  agentId: string;
  onChange: () => void;
}) {
  const { data } = useResource(`setup:${agentId}`, () => api.agentSetup(agentId));
  const [chosen, setChosen] = useState<string>();
  const [failed, setFailed] = useState(false);
  if (!data?.modes.length) return null;
  const now = chosen ?? chat.modes?.[agentId] ?? data.mode ?? data.modes[0]!.id;
  return (
    <>
      <Choice
        label="Mode"
        value={now}
        onChange={(e) => {
          const mode = e.target.value;
          setChosen(mode);
          setFailed(false);
          api
            .setChatMode(chat.id, { as: { kind: 'human', id: chat.ownerId }, agentId, mode })
            .then(onChange, () => {
              setChosen(undefined);
              setFailed(true);
            });
        }}
      >
        {data.modes.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </Choice>
      {failed && (
        <span role="alert" className="text-xs text-bad">
          Not changed
        </span>
      )}
    </>
  );
}
