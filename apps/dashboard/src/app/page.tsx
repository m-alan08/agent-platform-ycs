'use client';

import { MAX_SET } from '@ycs/protocol';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { AiPortraits, Worlds } from '@/components/ai-faces';
import { useAttention } from '@/components/attention';
import type { ChatIssue } from '@ycs/protocol';
import { Choice, Composer } from '@/components/composer';
import { IssuePick } from '@/components/issue-pick';
import { Modes } from '@/components/mode-choice';
import { ModelMenu } from '@/components/model-menu';
import { OnItsWay } from '@/components/on-its-way';
import { Centered } from '@/components/sign-in';
import { Skeleton } from '@/components/skeleton';
import { Button, ErrorNote } from '@/components/ui';
import { useGlide, useSame } from '@/components/use-motion';
import { facesOf } from '@/lib/ai-faces';
import { api } from '@/lib/api';
import { type Pick, readers, validPick } from '@/lib/chats';
import { cx } from '@/lib/format';
import { useIdentity } from '@/lib/identity';
import { keep, useLive, useResource } from '@/lib/live';
import { lastMode, rememberMode } from '@/lib/modes';
import { type Sending, arrived, sendOnce } from '@/lib/optimistic';
import { alsoChoices } from '@/lib/schedules';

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
  const { me, auth, session } = useIdentity();
  const router = useRouter();
  const options = useResource(me && `chat-options:${me.id}`, () =>
    api.chatOptions(`human:${me!.id}`),
  );
  const health = useResource('health', () => api.health());
  const [stored, setStored] = useState<string | null>(null);
  const [pick, setPick] = useState<Pick>(null);
  /** Undefined: the one that the AI starts in. */
  const [mode, setMode] = useState<string>();
  /** More of the person's AIs that get the same first message, each in a chat of its own. */
  const [also, setAlso] = useState<string[]>([]);
  const [scheduled, setScheduled] = useState(false);
  const [sending, setSending] = useState<Sending | null>(null);
  /** The issue that the chat starts from, and where it was chosen. */
  const [issue, setIssue] = useState<(ChatIssue & { place: string }) | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const moveBox = useGlide(box);
  useSame(box, 'box');
  const title = useRef<HTMLDivElement>(null);
  const moveTitle = useGlide(title);
  /** Sending makes it a chat at once: the box goes to where it is in one, and back if refused. */
  const becomes = (to: Sending | null) => {
    moveBox();
    moveTitle();
    setSending(to);
  };
  // The chats from before, to recognise a new one when its reply got lost.
  const { chats } = useAttention();
  const { connection } = useLive();
  useEffect(() => {
    setStored(localStorage.getItem(PLACE));
    setPick(storedPick());
  }, []);

  const offered = (options.data?.places ?? []).map((p, _i, all) => ({
    ...p,
    key: `${p.projectId}/${p.repository ?? ''}`,
    label: !p.repository
      ? p.projectName
      : all.filter((x) => x.repository === p.repository).length > 1
        ? `${p.repository} (${p.projectName})`
        : p.repository,
  }));
  // Chatting without one stays with the team of the repository that was chosen last.
  const team = offered.find((p) => p.projectId === stored?.split('/')[0]) ?? offered[0];
  const places = !team?.repository
    ? offered
    : [
        ...offered,
        { ...team, repository: null, key: `${team.projectId}/`, label: 'No repository' },
      ];
  const place = places.find((p) => p.key === stored) ?? places[0];
  const ais = (options.data?.ais ?? []).filter(
    (a) => a.answers && !!place && a.projectIds.includes(place.projectId),
  );
  const chosen = validPick(pick, ais);
  // Only with an AI that they named, in a repository: each gets its own branch there.
  const others = chosen && place?.repository ? ais.filter((a) => a.id !== chosen.agentId) : [];
  const alsoAsked = also.filter((id) => others.some((a) => a.id === id)).slice(0, MAX_SET - 1);
  const modes = ais.find((a) => a.id === chosen?.agentId)?.own;
  const ownMode =
    modes?.modes.find((m) => m.id === mode)?.id ??
    (modes && chosen ? lastMode(chosen.agentId, modes.modes) : undefined);

  /** Issues are GitHub's: only where people sign in with it, and only for the place it was chosen in. */
  const onGithub = auth === 'required' && !!place?.repository;
  const from = issue && issue.place === place?.key ? issue : null;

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
    <div
      className={cx(
        'relative isolate flex min-h-full flex-col',
        !sending && 'justify-center px-4 pt-10 pb-[18dvh]',
      )}
    >
      <ErrorNote error={options.error} />
      <Worlds gone={!!sending} />
      <div
        ref={title}
        className={cx(
          'mb-6',
          // Where its place was, it goes away.
          sending &&
            'pointer-events-none absolute inset-x-0 top-[38dvh] opacity-0 [transition:opacity_0.15s_0.15s]',
        )}
      >
        <AiPortraits
          sent={!!sending}
          faces={facesOf({
            ais: options.data?.ais ?? [],
            chats: chats.data ?? [],
            me: me?.id,
            projectId: place?.projectId,
            live: connection !== 'disconnected',
          })}
        />
        <h1 className="text-center text-lg font-semibold tracking-tight">What are we building?</h1>
      </div>
      {/* From here on as in app/chats/[id]/page.tsx, so that nothing moves when the chat is there. */}
      {sending && (
        <div className="mx-auto w-full max-w-[720px] flex-1 px-4 pt-18 pb-10 text-body leading-[1.65]">
          <OnItsWay message={sending} />
        </div>
      )}
      <div className={cx(sending && 'px-4 pb-4')}>
        <div ref={box} className="mx-auto w-full max-w-[720px]">
          <Composer
            me={me?.id}
            label="Describe a task"
            rows={sending ? 1 : 2}
            filesOf={place?.repository ? place.projectId : undefined}
            disabled={!me || !place || !ais.length}
            enough={!!from}
            onSend={async (text, fileIds, files) => {
              const sent = { text, files, seen: new Set<string>() };
              const before = chats.data && new Set(chats.data.map((c) => c.id));
              becomes(sent);
              try {
                const id = await sendOnce(
                  async () => {
                    const detail = await api.startChat({
                      as: { kind: 'human', id: me!.id },
                      project: place!.projectId,
                      ...(place!.repository ? { repository: place!.repository } : {}),
                      ...(from ? { issue: from.number } : {}),
                      ...chosen,
                      ...(ownMode ? { mode: ownMode } : {}),
                      // Several AIs take no files: each file belongs to one message.
                      ...(alsoAsked.length && !fileIds.length ? { alsoAgentIds: alsoAsked } : {}),
                      text,
                      fileIds,
                    });
                    keep(`chat:${detail.chat.id}:`, detail);
                    return detail.chat.id;
                  },
                  async () => {
                    if (!before) return null;
                    for (const c of await api.listChats())
                      if (c.ownerId === me!.id && !before.has(c.id))
                        if (
                          from
                            ? c.issue?.number === from.number
                            : arrived((await api.getChat(c.id)).entries, sent)
                        )
                          return c.id;
                    return null;
                  },
                );
                use(place!.key); // the next new chat starts there
                router.push(`/chats/${id}`);
              } catch (e) {
                becomes(null);
                throw e;
              }
            }}
            onLater={
              me && place
                ? async (text, when) => {
                    await api.createSchedule({
                      as: { kind: 'human', id: me.id },
                      project: place.projectId,
                      ...(place.repository ? { repository: place.repository } : {}),
                      ...(chosen ? { agentId: chosen.agentId } : {}),
                      text,
                      ...when,
                    });
                    setScheduled(true);
                  }
                : undefined
            }
            commandsOf={(ais.find((a) => a.id === chosen?.agentId) ?? ais.find((a) => a.own))?.id}
            note={
              scheduled ? (
                <>
                  Scheduled. <Link href="/settings">See what is scheduled</Link>
                </>
              ) : alsoAsked.length ? (
                'Each AI answers in its own chat and uses its own plan.'
              ) : (
                place &&
                readers(place.projectName, auth === 'required' && session?.role !== 'owner')
              )
            }
          >
            {!options.data && !options.error && (
              <Skeleton shape="lines" rows={1} className="w-28" />
            )}
            {options.data && (
              <>
                {place && !sending && (
                  <Choice
                    label="Repository"
                    value={place.key}
                    onChange={(e) => use(e.target.value)}
                  >
                    {places.map((p) => (
                      <option key={p.key} value={p.key}>
                        {p.label}
                      </option>
                    ))}
                  </Choice>
                )}
                {onGithub && !sending && (
                  <IssuePick
                    key={place.key}
                    project={place.projectId}
                    value={from}
                    onChange={(issue) => setIssue(issue && { ...issue, place: place.key })}
                  />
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
                {others.length > 0 && !sending && (
                  <Choice
                    label="Also ask"
                    value={alsoAsked.join(',')}
                    onChange={(e) => setAlso(e.target.value ? e.target.value.split(',') : [])}
                  >
                    <option value="">One AI</option>
                    {alsoChoices(others).map((c) => (
                      <option key={c.ids.join(',')} value={c.ids.join(',')}>
                        {c.label}
                      </option>
                    ))}
                  </Choice>
                )}
                {!!modes?.modes.length && (
                  <Modes
                    modes={modes.modes}
                    value={ownMode ?? modes.mode ?? modes.modes[0]!.id}
                    onChange={(m) => {
                      setMode(m);
                      rememberMode(chosen!.agentId, modes.modes, m);
                    }}
                  />
                )}
              </>
            )}
          </Composer>
        </div>
      </div>
    </div>
  );
}
