'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Choice, Composer } from '@/components/composer';
import { Modes } from '@/components/mode-choice';
import { ModelMenu } from '@/components/model-menu';
import { OnItsWay } from '@/components/on-its-way';
import { Centered } from '@/components/sign-in';
import { Skeleton } from '@/components/skeleton';
import { Button, ErrorNote } from '@/components/ui';
import { api } from '@/lib/api';
import { type Pick, readers, validPick } from '@/lib/chats';
import { useIdentity } from '@/lib/identity';
import { useResource } from '@/lib/live';
import { type Sending, arrived, sendOnce } from '@/lib/optimistic';

const PLACE = 'ycs.chat.place';
const PICK = 'ycs.chat.pick';

/** The last choice made here. That a model costs extra is agreed to in each chat anew. */
function storedPick(): Pick {
  try {
    const p = JSON.parse(localStorage.getItem(PICK) ?? 'null') as Pick;
    return p && { ...p, extraCostOk: false };
  } catch {
    return null;
  }
}

export default function NewChatPage() {
  const { me, auth } = useIdentity();
  const router = useRouter();
  const options = useResource(me && `chat-options:${me.id}`, () =>
    api.chatOptions(`human:${me!.id}`),
  );
  const health = useResource('health', () => api.health());
  const [stored, setStored] = useState<string | null>(null);
  const [pick, setPick] = useState<Pick>(null);
  /** Undefined: the one that the AI starts in. */
  const [mode, setMode] = useState<string>();
  const [sending, setSending] = useState<Sending | null>(null);
  // The chats from before, to recognise a new one when its reply got lost.
  const chats = useResource('chats', () => api.listChats());
  useEffect(() => {
    setStored(localStorage.getItem(PLACE));
    setPick(storedPick());
  }, []);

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
  const chosen = validPick(pick, ais);
  const modes = ais.find((a) => a.id === chosen?.agentId)?.own;
  const ownMode = modes?.modes.find((m) => m.id === mode)?.id;

  const use = (key: string) => {
    localStorage.setItem(PLACE, key);
    setStored(key);
  };

  if (auth === 'required' && options.data && !places.length)
    return (
      <div className="grid min-h-full place-items-center px-4">
        <Centered title="What are we building?">
          <p className="text-ui text-muted">You have no repository here yet.</p>
          <Button variant="primary" onClick={() => router.push('/connect')}>
            Choose a repository
          </Button>
        </Centered>
      </div>
    );
  if (health.data?.app && options.data && !options.data.ais.some((a) => a.answers))
    return (
      <div className="grid min-h-full place-items-center px-4">
        <Centered title="Connect your AI">
          <p className="text-ui text-muted">One is enough.</p>
          <Button variant="primary" onClick={() => router.push('/connect')}>
            Continue
          </Button>
        </Centered>
      </div>
    );
  return (
    <div className="flex min-h-full flex-col justify-center px-4 pt-10 pb-[18dvh]">
      <ErrorNote error={options.error} />
      <h1 className="mb-7 text-center text-[26px] font-medium tracking-tight max-sm:text-[22px]">
        What are we building?
      </h1>
      <div className="mx-auto w-full max-w-[680px]">
        {sending && (
          <div className="mb-4 text-body leading-[1.65]">
            <OnItsWay message={sending} />
          </div>
        )}
        <Composer
          me={me?.id}
          label="Describe a task"
          rows={2}
          filesOf={place?.repository ? place.projectId : undefined}
          disabled={!me || !place || !ais.length}
          onSend={async (text, fileIds, files) => {
            const sent = { text, files, seen: new Set<string>() };
            const before = chats.data && new Set(chats.data.map((c) => c.id));
            setSending(sent);
            try {
              const id = await sendOnce(
                async () => {
                  const { chat } = await api.startChat({
                    as: { kind: 'human', id: me!.id },
                    project: place!.projectId,
                    ...(place!.repository ? { repository: place!.repository } : {}),
                    ...chosen,
                    ...(ownMode ? { mode: ownMode } : {}),
                    text,
                    fileIds,
                  });
                  return chat.id;
                },
                async () => {
                  if (!before) return null;
                  for (const c of await api.listChats())
                    if (c.ownerId === me!.id && !before.has(c.id))
                      if (arrived((await api.getChat(c.id)).entries, sent)) return c.id;
                  return null;
                },
              );
              use(place!.key); // the next new chat starts there
              router.push(`/chats/${id}`);
            } catch (e) {
              setSending(null);
              throw e;
            }
          }}
          commandsOf={(ais.find((a) => a.id === chosen?.agentId) ?? ais.find((a) => a.own))?.id}
          note={place && readers(place.projectName, auth === 'required')}
        >
          {!options.data && !options.error && <Skeleton shape="lines" rows={1} className="w-28" />}
          {options.data && (
            <>
              {place && (
                <Choice label="Repository" value={place.key} onChange={(e) => use(e.target.value)}>
                  {places.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.label}
                    </option>
                  ))}
                </Choice>
              )}
              <ModelMenu
                ais={ais}
                value={chosen}
                onChange={(p) => {
                  localStorage.setItem(PICK, JSON.stringify(p));
                  setPick(p);
                  setMode(undefined);
                }}
              />
              {!!modes?.modes.length && (
                <Modes
                  modes={modes.modes}
                  value={ownMode ?? modes.mode ?? modes.modes[0]!.id}
                  onChange={setMode}
                />
              )}
            </>
          )}
        </Composer>
      </div>
    </div>
  );
}
