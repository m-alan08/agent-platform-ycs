'use client';

import type {
  Chat,
  ChatAi,
  ChatBranch,
  ChatChanges,
  ChatDetail,
  ChatEntry,
  DeletedChatDetail,
  ChatFile,
  ChatPart,
  NextMessage,
  OwnerLook,
} from '@ycs/protocol';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BranchChanges, Changes } from '@/components/branch';
import { Brief } from '@/components/brief';
import { ReviewAsk, ReviewEntry } from '@/components/review';
import { ChatSet } from '@/components/chat-set';
import { ChatTitle } from '@/components/chat-title';
import { Composer } from '@/components/composer';
import { GuestReply, Proposal } from '@/components/shared';
import { letInLine, writesHere } from '@/lib/shared';
import { Copy } from '@/components/copy';
import { StopKey } from '@/components/keys';
import { MadeFiles, SentFiles } from '@/components/files';
import { SendComments, useLineComments } from '@/components/line-comments';
import { Elapsed } from '@/components/live-steps';
import { ModelMenu } from '@/components/model-menu';
import { WithPreview } from '@/components/preview';
import { ModeChoice } from '@/components/mode-choice';
import { Parts } from '@/components/parts';
import { OverlapAsk } from '@/components/overlap-ask';
import { OnItsWay } from '@/components/on-its-way';
import { Prose } from '@/components/prose';
import { QuestionEntry, ReplyEntry } from '@/components/questions';
import { Skeleton } from '@/components/skeleton';
import { ChatMark, StandingMark } from '@/components/standing';
import { Thinking } from '@/components/thinking';
import { ActionButton, ErrorNote, usePending } from '@/components/ui';
import { useLanding, useSame } from '@/components/use-motion';
import { EditMessage, SmallButton, Versions } from '@/components/versions';
import { useAttention } from '@/components/attention';
import { appName } from '@/lib/apps';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { namesIn } from '@/lib/dictation';
import {
  type Pick,
  counts,
  drawer,
  canEdit,
  canReview,
  endsTurn,
  reviewsAt,
  isBusy,
  meets,
  newTeammates,
  pickOf,
  readers,
  stateLine,
  validPick,
} from '@/lib/chats';
import { useApp } from '@/lib/desktop';
import { useIdentity } from '@/lib/identity';
import { useLive, useLiveAnswer, useParts, useResource } from '@/lib/live';
import { standingOf } from '@/lib/states';
import { Shift } from '@/lib/motion';
import { type Sending, arrived, messageIds, sendOnce, useChanged } from '@/lib/optimistic';

export default function ChatPage() {
  const { id } = useParams<{ id: string }>();
  // A new key per chat: nothing typed or chosen in one carries over to another.
  return (
    <WithPreview key={id}>
      <ChatView key={id} id={id} />
    </WithPreview>
  );
}

function ChatView({ id }: { id: string }) {
  const { me, auth, session } = useIdentity();
  const founder = auth !== 'required' || session?.role === 'owner';
  // Undefined: the newest version.
  const [version, setVersion] = useState<string>();
  const res = useResource<ChatDetail | DeletedChatDetail>(`chat:${id}:${version ?? ''}`, () =>
    api.getChat(id, version).catch((e: Error & { status?: number }) => {
      if (e.status === 404 && founder) return api.deletedChat(id, version);
      throw e;
    }),
  );
  // The version before stays on the screen until the next one is there.
  const last = useRef(res.data);
  if (res.data) last.current = res.data;
  const detail = res.data ?? (res.error ? undefined : last.current);
  const options = useResource(me && `chat-options:${me.id}`, () =>
    api.chatOptions(`human:${me!.id}`),
  );
  // Undefined: as the chat is.
  const [pick, setPick] = useState<Pick>();
  const [sending, setSending] = useState<Sending | null>(null);
  // Said under the newest message until the answer comes.
  const [delivered, setDelivered] = useState<string>();
  const changed = useChanged();
  /** What was to be sent later, on its way back into the box. */
  const [back, setBack] = useState<NextMessage>();
  const end = useRef<HTMLDivElement>(null);
  const chat = detail?.chat;
  // The tab says which chat it is.
  useEffect(() => {
    if (chat?.title) document.title = `${chat.title} · Agentycs`;
  }, [chat?.title]);
  const entries = detail?.entries ?? [];
  const erasesAt = (chat as Partial<DeletedChatDetail['chat']> | undefined)?.erasesAt;
  const count = entries.length;
  const state = chat?.status.state;
  const ready = !!options.data; // the box below grows when it is
  const atEnd = useRef(true);
  const busy = !!chat && !erasesAt && isBusy(chat.status);
  const running = useLiveAnswer(id, busy);
  // The finished answer takes its place in the same moment.
  const live = running && !entries.some((e) => e.id === running.runId) ? running : null;
  const parts = useParts(
    id,
    busy || entries.some((e) => e.type === 'answer' && e.hasParts),
    version,
    !!erasesAt,
  );
  // An answer that is under way shows what it did, as soon as there is any of it.
  const doing = Object.keys(parts).findLast((r) => !entries.some((e) => e.id === r));
  const now = busy && doing && parts[doing]!.parts.length ? doing : null;
  const answered = useAnswered(state);
  // What is said to be going on was true when the server was last heard.
  const offline = useLive().connection === 'disconnected';
  const stale = busy && offline;

  // Its person comes to write: their computer is awake by then.
  const mine = !!chat && !erasesAt && me?.id === chat.ownerId;
  useLineComments(id, mine ? me?.id : undefined);
  useEffect(() => {
    if (mine) api.wakeComputer().catch(() => {}); // most servers have none
  }, [mine]);
  // Read once its person has it before their eyes, not in a window behind others.
  const visible = useVisible();
  const unread = mine && visible && !!chat.unread;
  useEffect(() => {
    if (unread) api.seenChat(id, { as: { kind: 'human', id: me!.id } }).catch(() => {});
  }, [unread, id, me, count]);
  // Time passing is no event: whether it has started, or will not, is asked for.
  const starting = chat?.status.computer === 'starting';
  const { reload } = res;
  useEffect(() => {
    if (!starting) return;
    const t = setInterval(reload, 2_000);
    return () => clearInterval(t);
  }, [starting, reload]);

  // Start at the newest part, and stay there until the reader scrolls up.
  useEffect(() => {
    const box = document.getElementById('main');
    if (!box) return;
    let before = box.scrollTop;
    const seen = () => {
      const near = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
      if (near || box.scrollTop < before) atEnd.current = near;
      before = box.scrollTop;
    };
    box.addEventListener('scroll', seen, { passive: true });
    return () => box.removeEventListener('scroll', seen);
  }, []);
  const shift = useRef<Shift>(null);
  const begun = useRef<{ at: number; what: string }>(null);
  useLayoutEffect(() => {
    if (!count || !atEnd.current) return;
    const box = document.getElementById('main')!;
    const before = box.scrollTop;
    end.current?.scrollIntoView({ block: 'end' });
    const by = box.scrollTop - before;
    // What was there makes room for what comes. A chat that opens just stands there, also while the
    // rest of it arrives.
    const what = `${count} ${!!sending}`;
    const was = begun.current;
    const news = was && (was.what !== what || performance.now() - was.at > 1000);
    if (news && by >= 1 && by < box.clientHeight * 0.6) {
      shift.current ??= new Shift(document.getElementById('chat')!);
      shift.current.push(by);
    }
    begun.current = { at: was?.at ?? performance.now(), what };
  }, [count, state, ready, live, sending, parts, detail]);
  const landed = sending && arrived(entries, sending)?.id;
  useEffect(() => {
    if (!landed) return;
    setDelivered(landed);
    setSending(null);
  }, [landed]);

  if (!chat)
    return res.error ? (
      <>
        <h1 className="sr-only">Chat</h1>
        {(res.error as Error & { status?: number }).status === 404 ? (
          <p className="p-6 text-ui text-muted">This chat is someone else’s, or was deleted.</p>
        ) : (
          <ErrorNote error={res.error} />
        )}
      </>
    ) : (
      <Opening id={id} />
    );

  const as = { kind: 'human' as const, id: me?.id ?? '' };
  const own = me?.id === chat.ownerId && !erasesAt;
  const project = options.data?.places.find((p) => p.projectId === chat.projectId)?.projectName;
  const ais = (options.data?.ais ?? []).filter(
    (a) => a.answers && a.projectIds.includes(chat.projectId),
  );
  const chosen = pick === undefined ? pickOf(chat, ais) : validPick(pick, ais);
  // Whose commands and modes there are: of the chosen one, or of the one that answers now.
  const writer =
    ais.find((a) => a.id === (chosen?.agentId ?? chat.status.agentId)) ?? ais.find((a) => a.own);
  const waiting = ['limited', 'unavailable'].includes(chat.status.state);
  // Nobody is writing: its computer is off. Something new takes the place of what waits.
  const away = isBusy(chat.status) && !!chat.status.offline;
  // It is stopped where it was begun.
  const elsewhere = !!chat.status.elsewhere;
  const stop = async () => {
    await api.stopChat(id, { as });
    res.reload();
  };

  /** What is typed: shown at once, taken back when the server refuses it. */
  const post = async (text: string, fileIds: string[], files: ChatFile[]) => {
    if (busy && !away) return send({ text, fileIds, wait: true });
    const sent = { text, files, seen: messageIds(entries) };
    atEnd.current = true;
    setDelivered(undefined);
    setSending(sent);
    try {
      // What waits for a computer that is off gives way to this.
      if (away) await api.stopChat(id, { as });
      await sendOnce(
        () =>
          send({ text, fileIds, wait: true, ...(newest ? { after: newest } : {}) }).then(
            () => true,
          ),
        async () => {
          if (!arrived((await api.getChat(id)).entries, sent)) return null;
          setVersion(undefined);
          res.reload();
          return true;
        },
      );
    } catch (e) {
      setSending(null);
      throw e;
    }
  };

  /** Send something new, or a message again, and show the version that has it. */
  const send = async (more: Omit<Parameters<typeof api.sendToChat>[1], 'as'>) => {
    await api.sendToChat(id, { as, ...more, ...(more.once ? {} : chosen) });
    atEnd.current = true;
    setVersion(undefined);
    res.reload();
  };
  const show = (to: string) => {
    atEnd.current = false;
    setVersion(to);
  };
  /** Go on from an earlier answer, or not after all. Nothing is sent to any AI by this. */
  const goBack = async (answer: string | null) => {
    await api.goBack(id, { as, answer });
    atEnd.current = true;
    setVersion(undefined);
    res.reload();
  };
  // `branch` is about all changes up to here, so it stands at the last of them.
  const branch = (detail as ChatDetail).branch;
  const next = own ? (detail as ChatDetail).next : undefined;
  const pause = (detail as ChatDetail).pause;
  const lastChange = entries.findLastIndex((e) => 'changes' in e && !!e.changes);
  const newest = entries.findLast((e) => e.type === 'message')?.id;
  const reviews = (detail as ChatDetail).reviews;
  const placed = reviewsAt(entries, reviews);

  return (
    <div className="flex grow flex-col">
      {own && isBusy(chat.status) && !elsewhere && (
        <StopKey stop={() => void stop().catch(() => {})} />
      )}
      <header className="sticky top-0 z-10 flex h-14 items-center gap-3 border-b border-line bg-bg px-6 max-sm:px-4">
        <ChatTitle
          chat={changed(chat)}
          own={own}
          me={me?.id}
          shared={auth === 'required'}
          session={(detail as ChatDetail).session}
          hasParts={!!Object.keys(parts).length}
          onChange={res.reload}
        />
        <p
          className={cx(
            'max-w-1/2 shrink-0 truncate text-xs text-muted',
            // One of several: on a phone their names and "Keep this one" need the room.
            (detail as ChatDetail).set && 'max-sm:hidden',
          )}
        >
          {own
            ? (chat.repository ?? project)
            : [chat.ownerName, project].filter(Boolean).join(' · ')}
        </p>
        {chat.issue && /^https?:\/\//.test(chat.issue.url) && (
          <a
            href={chat.issue.url}
            target="_blank"
            rel="noreferrer"
            title={chat.issue.title}
            aria-label={`Issue #${chat.issue.number}: ${chat.issue.title}`}
            className="shrink-0 text-xs text-muted hover:text-fg hover:underline"
          >
            #{chat.issue.number}
          </a>
        )}
        {own && chat.letIn && (
          <p className="min-w-0 truncate text-xs text-muted">{letInLine(chat.letIn)}</p>
        )}
        {chat.from && <p className="shrink-0 text-xs text-muted">In {appName(chat.from.app)}</p>}
        {(detail as ChatDetail).set && (
          <ChatSet
            set={(detail as ChatDetail).set!}
            chatId={chat.id}
            keep={
              own && me ? () => api.keepChat(chat.id, { as }).then(() => res.reload()) : undefined
            }
          />
        )}
      </header>

      <div
        id="chat"
        className="mx-auto w-full max-w-[720px] flex-1 space-y-7 px-4 pt-6 pb-10 text-body leading-[1.65]"
      >
        {entries.map((e, i) => (
          <Fragment key={e.id + e.type}>
            <Entry
              entry={e}
              entries={entries}
              index={i}
              chat={chat}
              parts={parts[e.id]?.parts}
              deleted={!!erasesAt}
              own={own}
              onDecided={res.reload}
              onEdit={canEdit(e, own) && !busy ? (text) => send({ text, editOf: e.id }) : undefined}
              onShow={show}
              branch={i === lastChange && !erasesAt ? branch : undefined}
              onGithub={!!branch}
              look={{
                ownerLook: (detail as ChatDetail).ownerLook,
                owner: !own && session?.role === 'owner' && !erasesAt ? me?.id : undefined,
              }}
              me={own ? me?.id : undefined}
              onBranch={res.reload}
              onForget={
                own ? (m) => api.forget(chat.ownerId, m, as).then(() => res.reload()) : undefined
              }
              onProposal={
                own
                  ? (run, text) =>
                      (text === null
                        ? api.dismissProposal(id, run, { as })
                        : api.addProposal(id, run, { as, text })
                      ).then(() => res.reload())
                  : undefined
              }
            />
            {own && me && !busy && !erasesAt && i === lastChange && canReview(e, reviews) && (
              <ReviewAsk chatId={chat.id} me={me.id} onChange={res.reload} />
            )}
            {placed.get(i)?.map((r) => (
              <ReviewEntry
                key={r.id}
                review={r}
                chatId={chat.id}
                me={own && !erasesAt ? me?.id : undefined}
                busy={busy}
                onChange={res.reload}
              />
            ))}
            {endsTurn(entries, i) &&
              (!busy || entries.slice(i + 1).some((x) => x.type === 'message')) && (
                <TurnEnd
                  entries={entries}
                  index={i}
                  onRetry={own && !busy ? (retryOf) => send({ retryOf }) : undefined}
                  onBack={
                    own && !busy && chat.repository && entries.slice(i + 1).some(isMessage)
                      ? goBack
                      : undefined
                  }
                  onShow={show}
                />
              )}
            {own && !busy && options.data && i === entries.length - 1 && (
              <Draw
                entries={entries}
                ais={ais}
                onDraw={(agentId, retryOf) => send({ retryOf, agentId, once: true })}
              />
            )}
          </Fragment>
        ))}
        {chat.backTo && !version && !erasesAt && !sending && (
          <WentBack onUndo={own && !busy ? () => goBack(null) : undefined} />
        )}
        {sending && !landed && <OnItsWay message={sending} />}
        {delivered && entries.at(-1)?.id === delivered && !live?.text && (
          <p role="status" className="pop !mt-1.5 origin-right text-right text-xs text-muted">
            Delivered
          </p>
        )}
        {(live || now) && (
          <div>
            <p className="mb-1 flex items-center gap-2 text-ui">
              {chat.status.agentName}
              {/* Not while the server cannot be reached: then nobody knows that it still is. */}
              {!stale && <ChatMark status={chat.status} label="" />}
            </p>
            {now ? (
              <Parts
                parts={parts[now]!.parts}
                {...{ chatId: id, runId: now, live: true, owner: chat.ownerName }}
                me={own ? me?.id : undefined}
              />
            ) : (
              live && (
                <>
                  <Thinking live={live} />
                  <Prose text={live.text} live />
                </>
              )
            )}
          </div>
        )}
        {erasesAt && (
          <p className="text-ui text-muted">
            Deleted. It is erased on{' '}
            {new Date(erasesAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}.
          </p>
        )}
        {!erasesAt &&
          (detail as ChatDetail).overlaps
            // What is asked below says it already.
            ?.filter((o) => !pause || o.chatId !== pause.chatId)
            .map((o) => (
              <p key={o.chatId ?? o.title} role="status" className="text-ui break-words text-warn">
                {meets(o)}:{' '}
                {o.chatId ? (
                  <Link href={`/chats/${o.chatId}`} className="underline">
                    {o.title}
                  </Link>
                ) : (
                  o.title
                )}
              </p>
            ))}
        {pause && (
          <OverlapAsk
            pause={pause}
            owner={chat.ownerName}
            onChoose={
              own ? (choice) => api.answerOverlap(id, { as, choice }).then(res.reload) : undefined
            }
          />
        )}
        <State
          detail={detail!}
          own={own}
          onRetry={() => api.wakeComputer().then(res.reload)}
          onAgain={own && !busy && newest ? () => send({ retryOf: newest }) : undefined}
          onStop={own && !stale ? stop : undefined}
          stale={stale}
          hidden={
            !!erasesAt ||
            !!pause ||
            (!!now && !chat.status.asks) ||
            (!!live && !!(live.text || live.thinking || live.steps?.length))
          }
        />
        {stale && (
          <p role="status" className="text-ui text-muted">
            Server offline. This may be out of date.
          </p>
        )}
        {next && (
          <Later
            message={next}
            onBack={async () => {
              setBack(await api.takeNext(id, as));
              res.reload();
            }}
          />
        )}
        <p role="status" className="sr-only">
          {answered && 'Answer ready'}
        </p>
      </div>

      <div className="sticky bottom-0 bg-bg px-4 pb-4" hidden={!!erasesAt}>
        <Writing>
          {own && !!ais.length && !elsewhere && (
            <SendComments chatId={id} onSend={(text) => post(text, [], [])} />
          )}
          {own ? (
            <Composer
              me={me?.id}
              label="Reply"
              disabled={!ais.length || elsewhere}
              onStop={(isBusy(chat.status) && !elsewhere) || waiting ? stop : undefined}
              onSend={post}
              back={back}
              commandsOf={writer?.id}
              filesOf={chat.repository ? chat.projectId : undefined}
              askIn={chat.repository && auth === 'required' ? id : undefined}
              onAsked={res.reload}
              onEmptyUp={() => entries.findLast((e) => e.type === 'message')?.text}
              onLater={
                me
                  ? async (text, when) => {
                      await api.createSchedule({
                        ...{ as, chatId: chat.id, text, ...when },
                        ...(chosen ? { agentId: chosen.agentId } : {}),
                      });
                    }
                  : undefined
              }
              names={() => namesIn(entries.flatMap((e) => ('text' in e && e.text ? [e.text] : [])))}
              note={project && readers(project, auth === 'required' && !founder, chat.letIn?.name)}
            >
              {options.data && (
                <ModelMenu ais={ais} value={chosen} agreed={chat.picks} onChange={setPick} />
              )}
              {writer?.own && (
                <ModeChoice
                  key={writer.id}
                  chat={chat}
                  agentId={writer.id}
                  own={writer.own}
                  onChange={res.reload}
                />
              )}
            </Composer>
          ) : chat.guest === 'write' && me ? (
            // Let in to write: a message and nothing with it. The owner's AI answers.
            <GuestReply
              owner={chat.ownerName}
              busy={isBusy(chat.status)}
              onSend={async (text) => {
                await api.sendToChat(id, { as, text });
                atEnd.current = true;
                res.reload();
              }}
            />
          ) : (
            <p className="py-3 text-center text-ui text-muted">{writesHere(chat)}</p>
          )}
        </Writing>
      </div>
      <div ref={end} />
    </div>
  );
}

/** The place of the box. After a new chat's first message it is still on its way there. */
function Writing({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useSame(ref, 'box');
  return (
    <div ref={ref} className="mx-auto max-w-[720px]">
      {children}
    </div>
  );
}

/** Until it is there: its name, which the sidebar knows, and the box where it will be. */
function Opening({ id }: { id: string }) {
  const { me } = useIdentity();
  const chat = useAttention().chats.data?.find((c) => c.id === id);
  return (
    <div className="flex grow flex-col">
      <header className="flex h-14 items-center border-b border-line bg-bg px-6 max-sm:px-4">
        <h1 className={chat ? 'min-w-0 truncate text-body font-semibold' : 'sr-only'}>
          {chat?.title ?? 'Chat'}
        </h1>
      </header>
      <div className="mx-auto w-full max-w-[720px] flex-1 px-4 pt-6">
        <Skeleton shape="chat" rows={2} />
      </div>
      {chat && chat.ownerId === me?.id && (
        <div aria-hidden className="sticky bottom-0 bg-bg px-4 pb-4">
          <div className="mx-auto max-w-[720px]">
            <div className="h-[94px] rounded-2xl border border-line-strong bg-panel shadow-sm" />
            <p className="invisible mt-2 text-xs">.</p>
          </div>
        </div>
      )}
    </div>
  );
}

/** What waits for the end of the answer. */
function Later({ message, onBack }: { message: NextMessage; onBack: () => Promise<void> }) {
  const [state, run] = usePending();
  const [error, setError] = useState<string | null>(null);
  const waits = !!message.text || message.files.length > 0;
  return (
    <div className="flex flex-col items-end gap-2">
      {message.given?.map((text, i) => (
        <p
          key={i}
          className="max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 break-words whitespace-pre-wrap"
        >
          {text}
        </p>
      ))}
      {!!message.given?.length && (
        <p role="status" className="text-xs text-muted">
          Read at the next step
        </p>
      )}
      {message.files.length > 0 && (
        <SentFiles files={message.files} className="max-w-[85%] justify-end" />
      )}
      {message.text && (
        <p className="max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 break-words whitespace-pre-wrap text-muted">
          {message.text}
        </p>
      )}
      {waits && (
        <p className="flex items-center gap-2 text-xs text-muted">
          Sent after this answer
          <button
            type="button"
            disabled={state !== 'idle'}
            onClick={() => void run(onBack, (e) => setError(e.message))}
            className="text-fg underline"
          >
            Edit
          </button>
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-bad">
          {error}
        </p>
      )}
    </div>
  );
}

function useVisible() {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const look = () => setVisible(!document.hidden);
    look();
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, []);
  return visible;
}

/** True once an answer that was under way here has come: said once to a screen reader. */
function useAnswered(state: string | undefined) {
  const before = useRef(state);
  const [answered, setAnswered] = useState(false);
  useEffect(() => {
    if (state === before.current) return;
    setAnswered(state === 'done' && before.current !== undefined);
    before.current = state;
  }, [state]);
  return answered;
}

function Entry({
  entry: e,
  entries,
  index,
  chat,
  parts,
  deleted,
  own,
  onDecided,
  onEdit,
  onShow,
  onForget,
  onProposal,
  branch,
  onGithub,
  look,
  me,
  onBranch,
}: {
  /** What of the changes waits for the owner of the organization, and who may say yes here. */
  look?: { ownerLook?: OwnerLook | undefined; owner?: string | undefined };
  entry: ChatEntry;
  entries: ChatEntry[];
  index: number;
  chat: Chat;
  /** What it did, if its AI's own program answered. */
  parts: ChatPart[] | undefined;
  deleted: boolean;
  own: boolean;
  onDecided: () => void;
  onEdit?: ((text: string) => Promise<void>) | undefined;
  onShow: (version: string) => void;
  onForget?: ((memory: string) => Promise<void>) | undefined;
  /** Its person adds the line that the answer's AI proposed for the guide, or with null dismisses it. */
  onProposal?: ((runId: string, text: string | null) => Promise<unknown>) | undefined;
  branch: ChatBranch | undefined;
  onGithub: boolean;
  me: string | undefined;
  onBranch: () => void;
}) {
  const changesOf = (changes: ChatChanges, draft = false) =>
    branch ? (
      <BranchChanges
        {...{ chatId: chat.id, changes, draft, branch, me, ...look }}
        keepGreen={chat.keepGreen}
        onChange={onBranch}
      />
    ) : (
      <Changes changes={changes} draft={draft}>
        {/* On GitHub the newest ones say where it all is. */}
        {onGithub ? <></> : undefined}
      </Changes>
    );
  const [editing, setEditing] = useState(false);
  const sent = useRef<HTMLDivElement>(null);
  useLanding(sent, e.type === 'message' ? e.text : null);
  if (e.type === 'message') {
    const news = newTeammates(entries, index);
    if (editing && onEdit)
      return (
        <EditMessage
          text={e.text}
          empty={!!e.files}
          onSend={onEdit}
          onCancel={() => setEditing(false)}
        />
      );
    return (
      <div ref={sent} className="group flex flex-col items-end gap-2">
        {e.wentBack && <WentBack />}
        {e.files && <SentFiles files={e.files} className="max-w-[85%] justify-end" />}
        {e.by && <p className="-mb-1 text-xs text-muted">{e.by.name}</p>}
        {e.text && (
          <p className="max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 break-words whitespace-pre-wrap">
            {e.text}
          </p>
        )}
        {(e.text || onEdit || e.versions) && (
          <div className="-mt-1 flex items-center">
            {e.text && (
              <Copy
                text={e.text}
                label="Copy message"
                className="group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:hover)]:opacity-0"
              />
            )}
            {onEdit && (
              <SmallButton
                label="Edit message"
                d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4"
                onClick={() => setEditing(true)}
                className="group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:hover)]:opacity-0"
              />
            )}
            <Versions of={e.versions} what="message" onShow={onShow} />
          </div>
        )}
        {news.map((t) => (
          <p key={t.chatId} className="max-w-[85%] text-right text-ui text-balance text-muted">
            Knows about {t.ownerName}’s work:{' '}
            <Link href={`/chats/${t.chatId}`} className="underline hover:text-fg">
              {t.title}
            </Link>
          </p>
        ))}
      </div>
    );
  }
  if (e.type === 'switch') {
    const text = e.limit
      ? `${e.fromName} reached its limit. ${e.toName} is continuing.`
      : e.nearly
        ? `${e.fromName} is nearly used up. ${e.toName} answers.`
        : e.back
          ? `${e.toName} has room again.`
          : e.unavailable
            ? `${e.fromName} could not start. ${e.toName} is continuing.`
            : `${e.toName} is continuing.`;
    return (
      <div className="space-y-7">
        {e.changes && changesOf(e.changes, true)}
        <div className="space-y-2">
          {e.brief && !deleted ? (
            <>
              <Switch text={text} summary={null} />
              <Brief chatId={chat.id} runId={e.id} toName={e.toName} />
            </>
          ) : (
            <Switch text={text} summary={e.summary} />
          )}
          {own && e.unavailable && !entries.slice(index + 1).some((x) => x.type === 'switch') && (
            <SignInAgain />
          )}
          {e.leftBehind && (
            <p className="text-center text-ui break-words text-muted">
              Not brought along: {e.leftBehind.join(', ')}
            </p>
          )}
        </div>
      </div>
    );
  }
  if (e.type === 'question')
    return (
      <QuestionEntry entry={e} received={e.toChatId === chat.id} own={own} onDecided={onDecided} />
    );
  if (e.type === 'reply') return <ReplyEntry entry={e} own={e.owner.id === chat.ownerId} />;
  const whose = (owner: { id: string; name: string }, name: string) =>
    owner.id === chat.ownerId ? name : `${owner.name}’s ${name}`;
  if (e.type === 'agent_message')
    return (
      <div className="border-l-2 border-line-strong pl-4">
        <p className="mb-1 text-ui text-muted">
          {e.channelId ? (
            // They wrote it themselves, there.
            <>
              {e.fromOwner.name} in{' '}
              <Link href={`/channels/${e.channelId}`} className="underline hover:text-fg">
                the channel
              </Link>
            </>
          ) : (
            whose(e.fromOwner, e.fromName)
          )}{' '}
          to {whose(e.toOwner, e.toName)}
        </p>
        <Prose text={e.text} />
        {e.files && <MadeFiles files={e.files} runId={e.id} />}
      </div>
    );
  return (
    <div>
      <p className="mb-1 text-ui text-muted">
        <span className="text-fg">{e.agentName}</span>
        {e.model && <span className="ms-2">{e.model}</span>}
      </p>
      {!parts && e.hasThinking && (
        <Thinking
          chatId={chat.id}
          runId={e.id}
          seconds={e.thinkingSeconds ?? 0}
          deleted={deleted}
        />
      )}
      {parts ? (
        <Parts
          parts={parts}
          {...{ chatId: chat.id, runId: e.id, live: false, me: undefined, mine: me, owner: '' }}
        />
      ) : (
        <Prose text={e.text} />
      )}
      {e.files && <MadeFiles files={e.files} runId={e.id} />}
      {e.unfinished && entries[index + 1]?.type === 'message' && (
        <p className="mt-2 text-ui text-muted">Unfinished</p>
      )}
      {e.changes && <div className="mt-4">{changesOf(e.changes, e.unfinished)}</div>}
      {e.problem && <p className="mt-3 text-ui break-words text-warn">{e.problem}</p>}
      {e.remembered?.map((m) => (
        <RememberedLine key={m.id} text={m.text} onForget={onForget && (() => onForget(m.id))} />
      ))}
      {e.proposal && onProposal && (
        <Proposal
          key={e.proposal}
          text={e.proposal}
          onAdd={(text) => onProposal(e.id, text)}
          onDismiss={() => onProposal(e.id, null)}
        />
      )}
    </div>
  );
}

function RememberedLine({
  text,
  onForget,
}: {
  text: string;
  onForget: (() => Promise<void>) | undefined;
}) {
  const [error, setError] = useState<string | null>(null);
  const [state, run] = usePending();
  return (
    <p className="mt-3 text-ui break-words text-muted">
      Remembered: {text}{' '}
      {onForget && (
        <button
          type="button"
          aria-disabled={state === 'pending' || undefined}
          onClick={() => void run(onForget, (e) => setError(e.message))}
          className="py-1 text-fg underline"
        >
          {state === 'pending' ? 'Undoing…' : 'Undo'}
        </button>
      )}
      {error && (
        <span role="alert" className="ms-2 text-bad">
          {error}
        </span>
      )}
    </p>
  );
}

/** Under an answer: copy it, ask for it again, and go to the ones before. */
function TurnEnd({
  entries,
  index,
  onRetry,
  onBack,
  onShow,
}: {
  entries: ChatEntry[];
  index: number;
  onRetry?: ((message: string) => Promise<void>) | undefined;
  /** Set where something came after this answer: the chat goes on from here. */
  onBack?: ((answer: string) => Promise<void>) | undefined;
  onShow: (version: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [state, run] = usePending();
  const from = entries.findLastIndex((e, i) => i <= index && e.type === 'message');
  const message = entries[from];
  if (message?.type !== 'message') return null;
  const answer = entries
    .slice(from, index + 1)
    .findLast((e) => e.type === 'answer' && (!!e.text || !!e.files));
  const text = answer?.type === 'answer' ? answer.text : '';
  const to = entries.slice(from, index + 1).findLast((e) => e.type === 'answer')?.id;
  if (!text && !onRetry && !message.answers && !(onBack && to)) return null;
  return (
    <div className="-mt-5 -ml-1.5">
      <div className="flex items-center">
        {text && <Copy text={text} label="Copy answer" />}
        {onRetry && (
          <SmallButton
            label="Try again"
            d="M4 5v5h5M4.6 14a8 8 0 1 0 1.2-7.4L4 10"
            disabled={state === 'pending'}
            onClick={() => {
              setError(null);
              void run(
                () => onRetry(message.id),
                (e) => setError(e.message),
              );
            }}
          />
        )}
        {onBack && to && (
          <SmallButton
            label="Go back to here"
            d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3"
            disabled={state === 'pending'}
            onClick={() => {
              setError(null);
              void run(
                () => onBack(to),
                (e) => setError(e.message),
              );
            }}
          />
        )}
        <Versions of={message.answers} what="answer" onShow={onShow} />
      </div>
      {error && (
        <p role="alert" className="ml-1.5 text-ui text-bad">
          {error}
        </p>
      )}
    </div>
  );
}

const isMessage = (e: ChatEntry) => e.type === 'message';

/** The chat goes on from an earlier answer. What came after it is the other version. */
function WentBack({ onUndo }: { onUndo?: (() => Promise<void>) | undefined }) {
  const [error, setError] = useState<string | null>(null);
  const [state, run] = usePending();
  return (
    <p
      role="status"
      className="flex w-full items-center gap-4 text-ui text-muted before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line"
    >
      <span>
        {error ?? 'Went back to here, files included.'}
        {onUndo && (
          <button
            type="button"
            aria-disabled={state === 'pending' || undefined}
            onClick={() => {
              setError(null);
              void run(onUndo, (e) => setError(e.message));
            }}
            className="ms-2 py-1 text-fg underline"
          >
            Undo
          </button>
        )}
      </span>
    </p>
  );
}

/** The person wants a picture and the AI that answered makes none: one of theirs may. */
function Draw({
  entries,
  ais,
  onDraw,
}: {
  entries: ChatEntry[];
  ais: ChatAi[];
  onDraw: (agentId: string, message: string) => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  const answer = entries.at(-1);
  const message = entries.findLast((e) => e.type === 'message');
  if (answer?.type !== 'answer' || !answer.needsPicture || !message) return null;
  const by = drawer(ais);
  if (typeof by === 'string') return <p className="-mt-4 text-ui text-muted">{by}</p>;
  return (
    <div className="-mt-4">
      <ActionButton
        pendingLabel="Asking…"
        action={async () => {
          setError(null);
          await onDraw(by.id, message.id);
        }}
        onFail={(e) => setError(e.message)}
      >
        Draw with {by.name}
      </ActionButton>
      {error && (
        <p role="alert" className="mt-2 text-ui text-bad">
          {error}
        </p>
      )}
    </div>
  );
}

/** The work goes from one AI to the next. What the next one was told is one click away. */
function Switch({ text, summary }: { text: string; summary: string | null }) {
  const line =
    'flex items-center gap-4 text-ui text-muted before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line';
  if (!summary) return <p className={line}>{text}</p>;
  return (
    <details>
      <summary
        className={`${line} cursor-pointer list-none rounded hover:text-fg [&::-webkit-details-marker]:hidden`}
      >
        <span className="text-center decoration-line-strong underline-offset-4 hover:underline">
          {text}
        </span>
      </summary>
      <div className="mt-4 rounded-xl bg-raised/60 px-5 py-4 text-ui leading-relaxed">
        <Prose text={summary} />
      </div>
    </details>
  );
}

/** Where the server has a computer for the person, they sign in there. Else it is on their own. */
function SignInAgain({ className = 'text-center' }: { className?: string }) {
  const { data } = useResource('computer', () => api.computer());
  const byApp = !!useApp();
  if (!byApp && (!data || data.state === 'none' || data.signIns[0]?.state === 'done')) return null;
  return (
    <p className={`${className} text-ui`}>
      <Link href="/connect" className="text-fg underline">
        Sign in
      </Link>
    </p>
  );
}

const SLOW_MS = 20_000;

function State({
  detail,
  own,
  onRetry,
  onAgain,
  onStop,
  stale,
  hidden,
}: {
  detail: ChatDetail;
  own: boolean;
  /** Ends the wait at a limit: nothing goes on by itself then. */
  onStop: (() => Promise<void>) | undefined;
  /** Starts the person's cloud computer once more. */
  onRetry: () => Promise<void>;
  /** Asks the AI again, as the small button under an answer does. */
  onAgain: (() => Promise<void>) | undefined;
  /** The server cannot be reached: nothing here is said to be going on now. */
  stale: boolean;
  /** The answer itself shows that it is being written. */
  hidden: boolean;
}) {
  const { status } = detail.chat;
  const since = Date.parse(detail.entries.at(-1)?.at ?? detail.chat.updatedAt);
  const byApp = !!useResource('health', () => api.health()).data?.app;
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const failed = status.computer === 'failed';
  useEffect(() => {
    setSlow(false);
    if (status.state !== 'queued') return;
    const t = setTimeout(() => setSlow(true), Math.max(0, since + SLOW_MS - Date.now()));
    return () => clearTimeout(t);
  }, [status.state, since]);
  const text = hidden ? null : stateLine(status);
  const standing = standingOf(status);
  // Why, in the words of the AI's own program. A limit says it in its line already.
  const why =
    text && (status.state === 'failed' || status.state === 'unavailable') && status.reason;
  // What follows stands below the words, not below the mark.
  const under = text && standing ? 'ms-6 ' : '';
  return (
    <div role="status" className="text-ui text-muted empty:hidden">
      {text && (
        <p className="flex items-start gap-2">
          {standing && (
            // As high as the first line, so the mark stays beside it when the sentence wraps.
            <span className="flex h-[1.65em] shrink-0 items-center">
              {stale && standing === 'working' ? (
                <StandingMark standing="waiting" label="" />
              ) : (
                <ChatMark status={status} label="" />
              )}
            </span>
          )}
          {/* What waits for a person, or went wrong, is what leads here. */}
          <span
            className={
              standing === 'needs' || standing === 'failed' ? 'min-w-0 text-fg' : 'min-w-0'
            }
          >
            {text}
          </span>
          {counts(status) && !stale && <Elapsed since={since} />}
        </p>
      )}
      {why && <p className={`${under}mt-1 break-words`}>{why}</p>}
      {own && failed && (
        <ActionButton
          className={`${under}mt-3`}
          pendingLabel="Starting…"
          action={async () => {
            setError(null);
            await onRetry();
          }}
          onFail={(e) => setError(e.message)}
        >
          Try again
        </ActionButton>
      )}
      {text && own && status.state === 'limited' && onStop && (
        <ActionButton
          className={`${under}mt-3`}
          pendingLabel="Cancelling…"
          action={async () => {
            setError(null);
            await onStop();
          }}
          onFail={(e) => setError(e.message)}
        >
          Cancel
        </ActionButton>
      )}
      {text && (status.state === 'failed' || status.gaveUp) && onAgain && (
        <ActionButton
          className={`${under}mt-3`}
          pendingLabel="Asking…"
          action={async () => {
            setError(null);
            await onAgain();
          }}
          onFail={(e) => setError(e.message)}
        >
          Try again
        </ActionButton>
      )}
      {own && status.computer === 'signed_out' && (
        <Link href="/connect" className={`${under}mt-2 inline-block text-fg underline`}>
          Sign in
        </Link>
      )}
      {text && own && status.state === 'unavailable' && !status.computer && !status.outdated && (
        <SignInAgain className={`${under}mt-2`} />
      )}
      {error && <p className={`${under}mt-2 text-bad`}>{error}</p>}
      {own && slow && status.offline && !status.computer && (
        <p className={`${under}mt-2`}>
          {byApp ? (
            'Open Agentycs on your computer.'
          ) : (
            <>
              Start it on your computer:{' '}
              <code className="rounded bg-raised px-1.5 py-0.5 font-mono text-xs">
                pnpm ycs start
              </code>
            </>
          )}
        </p>
      )}
    </div>
  );
}
