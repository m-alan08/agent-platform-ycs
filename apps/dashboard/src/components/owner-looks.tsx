'use client';

import type { OwnerLookRow } from '@ycs/protocol';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useIdentity } from '@/lib/identity';
import { type Resource, useResource } from '@/lib/live';
import { NeedRow } from './need-row';
import { ActionButton } from './ui';

/** For an owner: chats whose changes touch a path of their rules. Nobody else asks for it. */
export function useOwnerLooks(): Resource<OwnerLookRow[]> {
  const { auth, session } = useIdentity();
  const owner = auth === 'required' && session?.role === 'owner';
  // An older server has none.
  return useResource(owner ? 'owner-looks' : null, () => api.ownerLooks().catch(() => []));
}

export const lookText = (l: Pick<OwnerLookRow, 'ownerName' | 'paths' | 'more'>) =>
  `${l.ownerName} changed ${l.paths.slice(0, 2).join(', ')}${
    l.paths.length + (l.more ?? 0) > 2 ? ` and ${l.paths.length + (l.more ?? 0) - 2} more` : ''
  }`;

/** One row each in "Needs you": the chat to open, and the yes that lets its pull request be made. */
export function OwnerLooks({ looks }: { looks: Resource<OwnerLookRow[]> }) {
  const { me } = useIdentity();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      {(looks.data ?? []).map((l) => (
        <NeedRow
          key={l.chatId}
          mark="needs"
          title={l.title}
          text={error ?? lookText(l)}
          href={`/chats/${l.chatId}`}
        >
          <ActionButton
            size="xs"
            variant="soft"
            pendingLabel="…"
            action={() =>
              api
                .approveOwnerLook(l.chatId, { as: { kind: 'human', id: me!.id } })
                .then(looks.reload)
            }
            onFail={(e) => setError(e.message)}
          >
            Yes
          </ActionButton>
        </NeedRow>
      ))}
    </>
  );
}
