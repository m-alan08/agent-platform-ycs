/**
 * What a person lets teammates have, each time by their own choice.
 *
 * A line for the project's guide: the AI of a chat proposes one with its answer, and it is kept for
 * the chat's person alone. Only when they add it does it enter the guide, in a list apart from what
 * people wrote there, and from then on every AI of the project is given it as information.
 *
 * A teammate in one chat: the owner lets one teammate of the project read it, or read and write.
 * Every other thing about the chat stays its owner's, and it ends when the owner says so, when the
 * teammate goes, or when the teammate is not in the project any more.
 */
import {
  type ActorRef,
  AddProposalRequest,
  type ChatDetail,
  type ChatGuests,
  DismissProposalRequest,
  GuideLineText,
  LetInRequest,
  MAX_GUIDE_LINE,
  MAX_LEARNED,
  type ProjectGuide,
  type Run,
  type RunOutput,
  findSecrets,
  newId,
} from '@ycs/protocol';
import { assertNoSecrets } from '@ycs/messaging';
import {
  type Ctx,
  AppError,
  assertActor,
  currentPrincipal,
  forbidden,
  invalid,
  iso,
  notFound,
  resolveProject,
} from '@ycs/storage';
import { chatRecord, getChat, nameOf } from './chats';
import { getGuide } from './guides';
import { inProject, workspaceOf } from './question-store';
import { guestAsked, guestOf, guestView, learnedRows } from './shared-store';

const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\s.!]+/g, ' ')
    .trim();

/** The chat, for its own person. */
function ownerOnly(ctx: Ctx, chatId: string, as: ActorRef, what: string) {
  const c = chatRecord(ctx, chatId);
  if (as.kind !== 'human' || as.id !== c.ownerId)
    throw forbidden(`only the person whose chat it is can ${what}`);
  return c;
}

// --- a line for the project's guide

/**
 * Moves what an AI proposes for the project's guide out of its output, which others can read. With
 * `keep` it waits for the chat's person; before the answer has ended it is only taken away. Nothing
 * that looks like a secret is kept, nothing that is in the list already, nothing from an answer to a
 * teammate who was let into the chat, and one line at most.
 */
export function takeProposal(
  ctx: Ctx,
  run: Run,
  output: RunOutput | undefined,
  keep: boolean,
): void {
  const raw = output?.proposal;
  if (raw === undefined) return;
  delete output!.proposal;
  if (!keep || !run.chatId || run.question) return;
  // An answer to a teammate who was let in keeps nothing for the owner to decide on: what that
  // teammate wrote could have put the line there.
  if (guestAsked(ctx, run)) return;
  // The chat may be gone by now: the answer still ends as it would.
  const c = ctx.db.get<{ id: string; projectId: string }>(
    'SELECT id, project_id AS projectId FROM chats WHERE id = ?',
    run.chatId,
  );
  if (!c) return;
  const text = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_GUIDE_LINE);
  if (!text || text.includes('[REDACTED') || findSecrets(text).length) return;
  if (learnedRows(ctx, c.projectId).some((r) => plain(r.text) === plain(text))) return;
  ctx.db.run(
    `INSERT INTO guide_proposals (run_id, chat_id, text, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(run_id) DO NOTHING`,
    run.id,
    c.id,
    text,
    iso(ctx),
  );
}

const proposalOf = (ctx: Ctx, chatId: string, runId: string) => {
  const r = ctx.db.get<{ text: string }>(
    'SELECT text FROM guide_proposals WHERE run_id = ? AND chat_id = ?',
    runId,
    chatId,
  );
  if (!r) throw notFound('proposal', runId);
  return r.text;
};

/** Its person adds the line, as the AI wrote it or as they changed it. Nobody else can. */
export function addProposal(ctx: Ctx, chatId: string, runId: string, input: unknown): ChatDetail {
  const req = AddProposalRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const c = ownerOnly(ctx, chatId, req.as, 'add this to the guide');
    const text = GuideLineText.parse(req.text ?? proposalOf(ctx, chatId, runId));
    proposalOf(ctx, chatId, runId);
    assertNoSecrets({ text });
    const all = learnedRows(ctx, c.projectId);
    if (!all.some((r) => plain(r.text) === plain(text))) {
      const count = ctx.db.get<{ n: number }>(
        'SELECT count(*) AS n FROM guide_learned WHERE project_id = ?',
        c.projectId,
      )!.n;
      if (count >= MAX_LEARNED)
        throw new AppError('conflict', 'The list is full. Remove a line from it first.', 409);
      ctx.db.run(
        'INSERT INTO guide_learned (id, project_id, text, by_id, created_at) VALUES (?, ?, ?, ?, ?)',
        newId('guideLine'),
        c.projectId,
        text,
        req.as.id,
        iso(ctx),
      );
      ctx.emit('project.created', c.projectId, c.projectId);
    }
    ctx.db.run('DELETE FROM guide_proposals WHERE run_id = ?', runId);
    ctx.emit('task.updated', c.projectId, c.taskId);
    return getChat(ctx, chatId);
  });
}

export function dismissProposal(
  ctx: Ctx,
  chatId: string,
  runId: string,
  input: unknown,
): ChatDetail {
  const req = DismissProposalRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const c = ownerOnly(ctx, chatId, req.as, 'decide on this');
    ctx.db.run('DELETE FROM guide_proposals WHERE run_id = ? AND chat_id = ?', runId, chatId);
    ctx.emit('task.updated', c.projectId, c.taskId);
    return getChat(ctx, chatId);
  });
}

/** Who added the line takes it out again, or an owner of the organisation. */
export function removeLearned(
  ctx: Ctx,
  project: string,
  lineId: string,
  as: ActorRef,
): ProjectGuide {
  return ctx.db.tx(() => {
    assertActor(ctx, as);
    if (as.kind !== 'human') throw forbidden('only a person can change this');
    const { id } = resolveProject(ctx, project);
    const r = ctx.db.get<{ by_id: string }>(
      'SELECT by_id FROM guide_learned WHERE id = ? AND project_id = ?',
      lineId,
      id,
    );
    if (!r) throw notFound('line', lineId);
    const p = currentPrincipal();
    if (r.by_id !== as.id && p && p.role !== 'owner')
      throw forbidden('only who added a line, or the owner, can remove it');
    ctx.db.run('DELETE FROM guide_learned WHERE id = ?', lineId);
    ctx.emit('project.created', id, id);
    return getGuide(ctx, id);
  });
}

// --- a teammate in one chat

const name = (ctx: Ctx) => (id: string) => nameOf(ctx, 'human', id);

/** The other people of the chat's project. Without sign-in the server knows none. */
function teammatesOf(ctx: Ctx, c: { projectId: string; ownerId: string }) {
  const workspace = workspaceOf(ctx, c.projectId);
  if (!workspace) return [];
  return ctx.db
    .all<{ id: string }>(
      `SELECT m.developer_id AS id FROM workspace_members m
        WHERE m.workspace_id = ?1 AND m.developer_id <> ?2
          AND (m.role = 'owner' OR EXISTS (
            SELECT 1 FROM project_access a WHERE a.project_id = ?3 AND a.developer_id = m.developer_id))`,
      workspace,
      c.ownerId,
      c.projectId,
    )
    .map(({ id }) => ({ id, name: name(ctx)(id) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const guestsOf = (ctx: Ctx, c: ReturnType<typeof chatRecord>): ChatGuests => {
  const g = guestOf(ctx, c);
  return { guest: g ? guestView(name(ctx), g) : null, teammates: teammatesOf(ctx, c) };
};

export function chatGuests(ctx: Ctx, chatId: string, as: ActorRef): ChatGuests {
  assertActor(ctx, as);
  return guestsOf(ctx, ownerOnly(ctx, chatId, as, 'see who is let in'));
}

/** One teammate of the project at a time. Again for the same one changes what they may do. */
export function letIn(ctx: Ctx, chatId: string, input: unknown): ChatGuests {
  const req = LetInRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const c = ownerOnly(ctx, chatId, req.as, 'let somebody in');
    if (
      req.to === c.ownerId ||
      !workspaceOf(ctx, c.projectId) ||
      !inProject(ctx, req.to, c.projectId)
    )
      throw invalid('Only a teammate of this project can be let in.');
    ctx.db.run(
      `INSERT INTO chat_guests (chat_id, developer_id, can_write, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(chat_id) DO UPDATE SET developer_id = excluded.developer_id,
         can_write = excluded.can_write, created_at = excluded.created_at`,
      c.id,
      req.to,
      req.write ? 1 : 0,
      iso(ctx),
    );
    ctx.emit('task.updated', c.projectId, c.taskId);
    return guestsOf(ctx, c);
  });
}

/** Its owner ends it, or the teammate goes by themselves. */
export function endGuest(ctx: Ctx, chatId: string, as: ActorRef): { ok: true } {
  return ctx.db.tx(() => {
    assertActor(ctx, as);
    const c = chatRecord(ctx, chatId);
    const g = guestOf(ctx, c);
    if (as.kind !== 'human' || (as.id !== c.ownerId && as.id !== g?.developer_id))
      throw forbidden('only the person whose chat it is can end this');
    ctx.db.run('DELETE FROM chat_guests WHERE chat_id = ?', c.id);
    ctx.emit('task.updated', c.projectId, c.taskId);
    return { ok: true };
  });
}
