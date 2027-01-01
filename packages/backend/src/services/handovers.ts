/**
 * (1.30.0) A person gives a chat's work to a teammate. The teammate takes it into a chat of their
 * own, which starts with what was done so far and where the changes are, or dismisses it. The first
 * chat stays private: only what its person chose to give goes over.
 */
import {
  type ChatHandover,
  HandOverChatRequest,
  HandoverActionRequest,
  type HandoverPreview,
  MAX_CHAT_TEXT,
  MAX_HANDOVER_SAID,
  findSecrets,
  newId,
} from '@ycs/protocol';
import { assertNoSecrets } from '@ycs/messaging';
import {
  type Ctx,
  AppError,
  assertActor,
  conflict,
  forbidden,
  iso,
  notFound,
  parseActorKey,
} from '@ycs/storage';
import { chatRecord, getChat, nameOf, readingOf, startChat } from './chats';
import { type HandedBase, pushedOf } from './pushes';
import { inProject } from './question-store';

/** What goes over. Nothing here is read from the first chat again: that one may be deleted. */
interface Doc {
  title: string;
  repository: string | null;
  branch: string | null;
  /** Where the taker's first answer begins. None: nothing of it is on GitHub. */
  base?: HandedBase;
  note: string;
  /** The end of the chat, as its AI would read it. */
  said: string;
  /** What its person says was tried and did not work. */
  tried?: string;
  chatId?: string;
  decidedAt?: string;
}
interface Row {
  id: string;
  project_id: string;
  from_owner_id: string;
  to_owner_id: string;
  state: ChatHandover['state'];
  created_at: string;
  doc: string;
}

/** In place of a chat's end that holds something that looks like a secret: that part stays behind. */
const LEFT_OUT = '(Left out: it held something that looks like a secret.)';

const view = (ctx: Ctx, r: Row, forTaker: boolean): ChatHandover => {
  const d = JSON.parse(r.doc) as Doc;
  return {
    id: r.id,
    projectId: r.project_id,
    from: { id: r.from_owner_id, name: nameOf(ctx, 'human', r.from_owner_id) },
    to: { id: r.to_owner_id, name: nameOf(ctx, 'human', r.to_owner_id) },
    title: d.title,
    repository: d.repository,
    branch: d.branch,
    note: d.note,
    state: r.state,
    ...(forTaker && d.chatId ? { chatId: d.chatId } : {}),
    ...(d.decidedAt ? { decidedAt: d.decidedAt } : {}),
    at: r.created_at,
  };
};

const rowOf = (ctx: Ctx, id: string) => {
  const r = ctx.db.get<Row>('SELECT * FROM chat_handovers WHERE id = ?', id);
  if (!r) throw notFound('handover', id);
  return r;
};

/** The chat, for its own person. Nobody else gives it, or reads what would go over. */
function givers(ctx: Ctx, chatId: string, as: { kind: string; id: string }) {
  const c = chatRecord(ctx, chatId);
  if (as.kind !== 'human' || as.id !== c.ownerId)
    throw forbidden('only the person whose chat it is can hand it over');
  return c;
}

/** What goes over of the chat as it is now, when its person changes nothing. */
function offered(ctx: Ctx, c: ReturnType<typeof chatRecord>) {
  const branch = getChat(ctx, c.id).branch;
  const base = branch?.state === 'pushed' ? pushedOf(ctx, c.id, branch.name) : null;
  const said = readingOf(ctx, c).lines.join('\n').slice(-MAX_HANDOVER_SAID);
  return { base, said: findSecrets(said).length ? LEFT_OUT : said };
}

/** Before it is sent: exactly what the teammate would get. */
export function previewHandover(ctx: Ctx, chatId: string, as: string | undefined): HandoverPreview {
  const c = givers(ctx, chatId, assertActor(ctx, parseActorKey(as ?? '')));
  const { base, said } = offered(ctx, c);
  return { title: c.title, repository: c.repository, branch: base ? base.branch : null, said };
}

const fromChat = (ctx: Ctx, id: string) =>
  ctx.db.get<{ id: string | null }>(
    'SELECT from_chat_id AS id FROM chat_handovers WHERE id = ?',
    id,
  )?.id;

/** The giver's window reads again. Their chat may be gone: then there is nobody to tell. */
function tellGiver(ctx: Ctx, r: Row) {
  const chatId = fromChat(ctx, r.id);
  if (!chatId) return;
  ctx.emit('task.updated', r.project_id, chatRecord(ctx, chatId).taskId);
}

/** What became of those given from this chat, newest first. The taker's chat is not named. */
export function givenFrom(ctx: Ctx, chatId: string, as: string | undefined): ChatHandover[] {
  const c = givers(ctx, chatId, assertActor(ctx, parseActorKey(as ?? '')));
  return ctx.db
    .all<Row>(
      'SELECT * FROM chat_handovers WHERE from_chat_id = ? ORDER BY created_at DESC, rowid DESC',
      c.id,
    )
    .map((r) => view(ctx, r, false));
}

export function handOverChat(ctx: Ctx, chatId: string, input: unknown): ChatHandover {
  const req = HandOverChatRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const c = givers(ctx, chatId, req.as);
    // What its person wrote is theirs to correct, here and not when it is taken.
    assertNoSecrets({ note: req.note, said: req.said, tried: req.tried });
    if (req.to === c.ownerId) throw conflict('This chat is yours already.');
    if (!inProject(ctx, req.to, c.projectId)) throw notFound('teammate', req.to); // nobody learns who is elsewhere
    if (
      ctx.db.get(
        "SELECT 1 AS x FROM chat_handovers WHERE from_chat_id = ? AND to_owner_id = ? AND state = 'waiting'",
        c.id,
        req.to,
      )
    )
      throw conflict('They have this one already, and have not decided yet.');
    const { base, said } = offered(ctx, c);
    const d: Doc = {
      title: c.title,
      repository: c.repository,
      branch: base ? base.branch : null,
      ...(base ? { base } : {}),
      note: req.note,
      said: req.said ?? said,
      ...(req.tried ? { tried: req.tried } : {}),
    };
    const row: Row = {
      id: newId('handover'),
      project_id: c.projectId,
      from_owner_id: c.ownerId,
      to_owner_id: req.to,
      state: 'waiting',
      created_at: iso(ctx),
      doc: JSON.stringify(d),
    };
    ctx.db.run(
      `INSERT INTO chat_handovers (id, project_id, from_chat_id, from_owner_id, to_owner_id, state, created_at, doc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ...[row.id, row.project_id, c.id, row.from_owner_id, row.to_owner_id, row.state],
      ...[row.created_at, row.doc],
    );
    ctx.emit('task.updated', c.projectId, c.taskId); // their sidebar reads again
    return view(ctx, row, false);
  });
}

/** Those that wait for this person, oldest first. */
export function listHandovers(ctx: Ctx, as: string | undefined): ChatHandover[] {
  const who = assertActor(ctx, parseActorKey(as ?? ''));
  if (who.kind !== 'human') return [];
  return ctx.db
    .all<Row>(
      "SELECT * FROM chat_handovers WHERE to_owner_id = ? AND state = 'waiting' ORDER BY created_at, id",
      who.id,
    )
    .filter((r) => inProject(ctx, who.id, r.project_id))
    .map((r) => view(ctx, r, true));
}

function decidedBy(ctx: Ctx, id: string, input: unknown): Row {
  const { as } = HandoverActionRequest.parse(input);
  assertActor(ctx, as);
  const r = rowOf(ctx, id);
  // Somebody else learns nothing of it, not even that it is there.
  if (as.kind !== 'human' || as.id !== r.to_owner_id) throw notFound('handover', id);
  return r;
}

/**
 * What the taker's AI reads first. The changes are brought by the worker (`handedBase`), not by the
 * AI: with real AIs (2027-01-01) the AI was not allowed to run git, and went on without them.
 */
export function firstMessage(d: Doc, from: string): string {
  const where = d.branch
    ? `The changes so far are on GitHub, on the branch \`${d.branch}\`, and the working copy begins with them: they are there already, nothing is to be fetched. Go on from there. Do not start again from nothing, and do not write anew what is there.`
    : 'None of the changes are on GitHub, so there is no branch to go on from: do the work anew from what is said below.';
  const head = [
    `${from} hands this work over to me: “${d.title}”.`,
    d.note && `${from} says: ${d.note}`,
    where,
    // A claim of its person, not something that was observed.
    d.tried && `${from} says this was tried and did not work:\n${d.tried}`,
    'First say in a few lines what is done and what is left, then go on with it.',
    d.said.trim()
      ? `This is how ${from}'s chat ended:`
      : `${from} sent nothing of their chat along.`,
  ]
    .filter(Boolean)
    .join('\n\n');
  return (d.said.trim() ? `${head}\n\n${d.said}` : head).slice(0, MAX_CHAT_TEXT);
}

export function takeHandover(ctx: Ctx, id: string, input: unknown): ChatHandover {
  return ctx.db.tx(() => {
    const r = decidedBy(ctx, id, input);
    const d = JSON.parse(r.doc) as Doc;
    if (r.state === 'taken') return view(ctx, r, true); // a second click
    if (r.state !== 'waiting') throw conflict('This handover is over.');
    const start = (said: string) =>
      startChat(
        ctx,
        {
          as: { kind: 'human', id: r.to_owner_id },
          project: r.project_id,
          ...(d.repository ? { repository: d.repository } : {}),
          text: firstMessage({ ...d, said }, nameOf(ctx, 'human', r.from_owner_id)),
        },
        d.base?.local,
      );
    let chat;
    try {
      chat = start(d.said);
    } catch (e) {
      // Something in the chat's end looks like a secret: that part stays behind.
      if (!(e instanceof AppError) || e.code !== 'secret_detected') throw e;
      chat = start(LEFT_OUT);
    }
    const taken: Row = {
      ...r,
      state: 'taken',
      doc: JSON.stringify({ ...d, chatId: chat.chat.id, decidedAt: iso(ctx) }),
    };
    ctx.db.run(
      'UPDATE chat_handovers SET state = ?, doc = ? WHERE id = ?',
      ...[taken.state, taken.doc, r.id],
    );
    tellGiver(ctx, r);
    return view(ctx, taken, true);
  });
}

/** It is over without a chat: the teammate dismissed it, or its giver took it back. */
function end(ctx: Ctx, r: Row, state: 'dismissed' | 'withdrawn'): Row {
  if (r.state !== 'waiting') return r;
  const d = JSON.parse(r.doc) as Doc;
  const ended: Row = { ...r, state, doc: JSON.stringify({ ...d, decidedAt: iso(ctx) }) };
  ctx.db.run(
    'UPDATE chat_handovers SET state = ?, doc = ? WHERE id = ?',
    ...[ended.state, ended.doc, r.id],
  );
  tellGiver(ctx, r);
  return ended;
}

export function dismissHandover(ctx: Ctx, id: string, input: unknown): ChatHandover {
  return ctx.db.tx(() => view(ctx, end(ctx, decidedBy(ctx, id, input), 'dismissed'), true));
}

/** By its giver, while nobody has decided: the teammate's row goes away. */
export function takeBackHandover(ctx: Ctx, id: string, input: unknown): ChatHandover {
  const { as } = HandoverActionRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, as);
    const r = rowOf(ctx, id);
    // Somebody else learns nothing of it, not even that it is there.
    if (as.kind !== 'human' || as.id !== r.from_owner_id) throw notFound('handover', id);
    if (r.state === 'taken') throw conflict('They took it already.');
    if (r.state === 'dismissed') throw conflict('This handover is over.');
    const back = end(ctx, r, 'withdrawn');
    // Their sidebar reads again, also when the chat it came from is gone.
    if (!fromChat(ctx, r.id)) ctx.emit('task.updated', r.project_id, r.id);
    return view(ctx, back, false);
  });
}
