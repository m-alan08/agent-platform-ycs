'use client';

import type { AgentSetup, Chat } from '@ycs/protocol';
import { useState } from 'react';
import { api } from '@/lib/api';
import { modeName, rememberMode } from '@/lib/modes';
import { Choice } from './composer';

/** How much the AI asks before it does something, in its own words. */
export const Modes = ({
  modes,
  value,
  onChange,
}: {
  modes: AgentSetup['modes'];
  value: string;
  onChange: (mode: string) => void;
}) => (
  <Choice
    label="Mode"
    className="shrink-[99]"
    value={value}
    onChange={(e) => onChange(e.target.value)}
  >
    {modes.map((m) => (
      <option key={m.id} value={m.id}>
        {modeName(m, modes)}
      </option>
    ))}
  </Choice>
);

/** The mode of a chat, also while the AI works. */
export function ModeChoice({
  chat,
  agentId,
  own,
  onChange,
}: {
  chat: Chat;
  agentId: string;
  own: Pick<AgentSetup, 'modes' | 'mode'>;
  onChange: () => void;
}) {
  /** Shown until the chat has another one than it had: an answer to the AI can change it too. */
  const [chosen, setChosen] = useState<{ mode: string; before: string | undefined }>();
  const has = chat.modes?.[agentId];
  const [failed, setFailed] = useState(false);
  if (!own.modes.length) return null;
  return (
    <>
      <Modes
        modes={own.modes}
        value={
          (chosen?.before === has ? chosen?.mode : undefined) ?? has ?? own.mode ?? own.modes[0]!.id
        }
        onChange={(mode) => {
          setChosen({ mode, before: has });
          rememberMode(agentId, own.modes, mode);
          setFailed(false);
          api
            .setChatMode(chat.id, { as: { kind: 'human', id: chat.ownerId }, agentId, mode })
            .then(onChange, () => {
              setChosen(undefined);
              setFailed(true);
            });
        }}
      />
      {failed && (
        <span role="alert" className="text-xs text-bad">
          Not changed
        </span>
      )}
    </>
  );
}
