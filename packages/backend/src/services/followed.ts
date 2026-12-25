/**
 * (1.19.0) Chats from an AI's own app. Its worker reads them on the person's computer. Here each
 * thing that was written there is a message, and its answer a run that nobody but that worker holds.
 */
import {
  type Chat,
  FollowTurnRequest,
  type FollowTurnResponse,
  type Followable,
  type Repository,
  type Run,
  newId,
  redactSecrets,
} from '@ycs/protocol';
import {
  type Ctx,
  assertActor,
  doc,
  docs,
  projectScope,
  forbidden,
  iso,
  notFound,
  requestScope,
  resolveProject,
} from '@ycs/storage';
import { addMessage, chatRecord, chatRunsNow, saveChat, titleFrom } from './chats';
import { agentRecord, beginFollowed, takeFollowed } from './runs';
import { createTask } from './tasks';
import { ASKED } from './working';

interface Row {
  chat_id: string;
  removed_at: string | null;
}

/** The chat of this session, also when it began here and its person went on with it in the app. */
function chatOf(ctx: Ctx, agentId: string, session: string): Row | undefined {
  const row = ctx.db.get<Row>(
    'SELECT chat_id, removed_at FROM followed_chats WHERE agent_id = ? AND session = ?',
    agentId,
    session,
  );
  if (row) return row;
  return ctx.db.get<Row>(
    `SELECT json_extract(doc, '$.chatId') AS chat_id, NULL AS removed_at FROM runs
      WHERE agent_id = ? AND json_extract(doc, '$.chatId') IS NOT NULL
        AND json_extract(doc, '$.checkpoint.own') = 1
        AND json_extract(doc, '$.checkpoint.providerSessionId') = ?
      ORDER BY rowid DESC LIMIT 1`,
    agentId,
    session,
  );
}

const later = (a: string, b: string) => (a > b ? a : b);

export function followTurn(ctx: Ctx, agentId: string, input: unknown): FollowTurnResponse {
  const req = FollowTurnRequest.parse(input);
  if (req.as.id !== agentId) throw forbidden('only that AI can say what its app shows');
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const agent = agentRecord(ctx, agentId);
    const known = chatOf(ctx, agentId, req.session);
    if (known?.removed_at) return { state: 'removed' };
    let c = known && chatRecord(ctx, known.chat_id);
    const project = resolveProject(ctx, c?.projectId ?? req.project);
    if (
      !c &&
      !(
        req.repository &&
        ctx.db.get(
          'SELECT 1 AS x FROM repositories WHERE project_id = ? AND name = ?',
          project.id,
          req.repository,
        )
      )
    )
      throw notFound('repository', req.repository ?? '');
    const there = c && followedRun(ctx, c.id, req.session, req.turn.id);
    const hold = { workerId: req.workerId, leaseSeconds: req.leaseSeconds };
    if (c && there) {
      const token = takeFollowed(ctx, there, hold, req.turn.more);
      return token
        ? { state: 'go', chatId: c.id, runId: there.id, leaseToken: token }
        : { state: 'done', chatId: c.id, runId: there.id };
    }
    const now = iso(ctx);
    const text = redactSecrets(req.turn.text).text;
    // The clock of that computer is not ours, and nothing comes before what is there already.
    const at = later(
      new Date(Math.min(Date.parse(req.turn.at), Date.parse(now))).toISOString(),
      c ? newestAt(ctx, c) : '',
    );
    c ??= requestScope.exit(() => {
      const person = { kind: 'human' as const, id: agent.developerId };
      const title = titleFrom(text.trim() ? text : 'New chat');
      const task = createTask(ctx, {
        project: project.id,
        as: person,
        title,
        assignee: { kind: 'agent', id: agentId },
        notifyAssignee: false,
        via: 'chat',
      });
      const chat: Chat = {
        schemaVersion: 1,
        id: newId('chat'),
        projectId: project.id,
        taskId: task.id,
        ownerId: agent.developerId,
        title,
        repository: req.repository!,
        from: { app: req.app },
        createdAt: at,
        updatedAt: at,
      };
      saveChat(ctx, chat);
      return chat;
    });
    ctx.db.run(
      `INSERT INTO followed_chats (agent_id, session, chat_id) VALUES (?, ?, ?)
       ON CONFLICT(agent_id, session) DO NOTHING`,
      agentId,
      req.session,
      c.id,
    );
    const { after } = req.turn;
    const before = after ? followedRun(ctx, c.id, undefined, after) : undefined;
    const message = addMessage(
      ctx,
      c,
      {
        text,
        parentId:
          after === null
            ? null
            : (before?.idempotencyKey?.slice(ASKED.length) ?? newestMessage(ctx, c.id)?.id ?? null),
      },
      [],
      at,
    );
    const { run, token } = beginFollowed(ctx, {
      ...hold,
      chat: c,
      agentId,
      key: ASKED + message,
      text,
      at,
      followed: { app: req.app, session: req.session, turn: req.turn.id },
    });
    ctx.emit('task.updated', c.projectId, c.taskId);
    return { state: 'go', chatId: c.id, runId: run.id, leaseToken: token };
  });
}

/** Where the chats of an app can belong. */
export function followable(ctx: Ctx, agentId: string): Followable[] {
  assertActor(ctx, { kind: 'agent', id: agentId });
  const scope = projectScope(ctx.db);
  return docs<Repository>(
    ctx.db.all(`SELECT doc FROM repositories WHERE ${scope.sql} ORDER BY rowid`, ...scope.params),
  ).map((r) => ({
    project: r.projectId,
    repository: r.name,
    ...(r.remoteUrl ? { address: r.remoteUrl } : {}),
  }));
}

/** Of any session of this chat: a copy of it in the app keeps the ids of what was written before. */
const followedRun = (ctx: Ctx, chatId: string, session: string | undefined, turn: string) =>
  doc<Run>(
    ctx.db.get(
      `SELECT doc FROM runs WHERE task_id = (SELECT task_id FROM chats WHERE id = ?1)
         AND json_extract(doc, '$.followed.turn') = ?2
         AND (?3 IS NULL OR json_extract(doc, '$.followed.session') = ?3)
       ORDER BY rowid DESC LIMIT 1`,
      chatId,
      turn,
      session ?? null,
    ),
  );

const newestMessage = (ctx: Ctx, chatId: string) =>
  doc<{ id: string; at: string }>(
    ctx.db.get('SELECT doc FROM chat_messages WHERE chat_id = ? ORDER BY seq DESC LIMIT 1', chatId),
  );

function newestAt(ctx: Ctx, c: Chat): string {
  const last = chatRunsNow(ctx, c).at(-1);
  return later(newestMessage(ctx, c.id)?.at ?? '', last ? (last.history.at(-1)?.at ?? '') : '');
}

/** It does not come back, also when its person goes on with it in the app. */
export function forgetFollowed(ctx: Ctx, chatId: string, runs: Run[]): void {
  const at = iso(ctx);
  for (const r of runs) {
    const session = r.checkpoint?.own ? r.checkpoint.providerSessionId : undefined;
    if (session)
      ctx.db.run(
        `INSERT INTO followed_chats (agent_id, session, chat_id) VALUES (?, ?, ?)
         ON CONFLICT(agent_id, session) DO NOTHING`,
        r.agent.id,
        session,
        chatId,
      );
  }
  ctx.db.run('UPDATE followed_chats SET removed_at = ? WHERE chat_id = ?', at, chatId);
}
