'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { AiChoice, Choice, Composer } from '@/components/composer';
import { ErrorNote } from '@/components/ui';
import { api } from '@/lib/api';
import { readers } from '@/lib/chats';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';

const PLACE = 'ycs.chat.place';

export default function NewChatPage() {
  const { me, auth } = useIdentity();
  const router = useRouter();
  const options = useResource(me && `chat-options:${me.id}`, () =>
    api.chatOptions(`human:${me!.id}`),
  );
  const [stored, setStored] = useState<string | null>(null);
  const [ai, setAi] = useState('');
  useEffect(() => setStored(localStorage.getItem(PLACE)), []);

  const places = (options.data?.places ?? []).map((p, _i, all) => ({
    ...p,
    key: `${p.projectId}/${p.repository ?? ''}`,
    label: !p.repository
      ? p.projectName
      : all.filter((x) => x.repository === p.repository).length > 1
        ? `${p.repository} (${p.projectName})`
        : p.repository,
  }));
  const place = places.find((p) => p.key === stored) ?? places[0];
  const ais = (options.data?.ais ?? []).filter(
    (a) => a.answers && !!place && a.projectIds.includes(place.projectId),
  );
  const chosen = ais.some((a) => a.id === ai) ? ai : '';

  return (
    <div className="flex min-h-full flex-col justify-center px-4 pt-10 pb-[18dvh]">
      <ErrorNote error={options.error} />
      <h1 className="mb-7 text-center text-[26px] font-medium tracking-tight max-sm:text-[22px]">
        What are we building?
      </h1>
      <div className="mx-auto w-full max-w-[680px]">
        <Composer
          label="Describe a task"
          rows={2}
          disabled={!me || !place || !ais.length}
          onSend={async (text) => {
            const { chat } = await api.startChat({
              as: { kind: 'human', id: me!.id },
              project: place!.projectId,
              ...(place!.repository ? { repository: place!.repository } : {}),
              ...(chosen ? { agentId: chosen } : {}),
              text,
            });
            router.push(`/chats/${chat.id}`);
          }}
          note={place && readers(place.projectName, auth === 'required')}
        >
          {options.data && (
            <>
              {place && (
                <Choice
                  label="Repository"
                  value={place.key}
                  onChange={(e) => {
                    localStorage.setItem(PLACE, e.target.value);
                    setStored(e.target.value);
                  }}
                >
                  {places.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label}
                    </option>
                  ))}
                </Choice>
              )}
              <AiChoice ais={ais} value={chosen} onChange={setAi} />
            </>
          )}
        </Composer>
      </div>
    </div>
  );
}
