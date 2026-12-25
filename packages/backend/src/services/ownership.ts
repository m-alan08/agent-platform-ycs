/**
 * Whose work a task is. A task of an objective or a chat belongs to the person who started that, and
 * the answer to a teammate's question to the person who allowed it: their AIs run what it says on
 * their subscription, and their approval ends it. Every other task belongs to the person who created
 * it, or whose AI did. Access to the project lets others read it and write to its people, not decide
 * about it.
 *
 * For an ordinary task that person's own AIs speak for them, except for approving it. Whoever it is
 * assigned to reports how the work stands and may give it back; they cannot rewrite, cancel or approve
 * it, nor pass it on to a third person.
 */
import type { ActorRef, Task, UpdateTaskRequest } from '@ycs/protocol';
import { actorKey, sameActor } from '@ycs/protocol';
import { type Ctx, forbidden, parseActorKey } from '@ycs/storage';

export type Person = { kind: 'human'; id: string };

/** The person behind a participant: themself, or whose AI it is. Null for the platform. */
export function personOf(ctx: Ctx, a: ActorRef | null | undefined): Person | null {
  if (!a || a.kind === 'system') return null;
  if (a.kind === 'human') return { kind: 'human', id: a.id };
  const row = ctx.db.get<{ id: string }>(
    'SELECT developer_id AS id FROM agents WHERE id = ?',
    a.id,
  );
  return row ? { kind: 'human', id: row.id } : null;
}
const sameSide = (ctx: Ctx, a: ActorRef | null | undefined, b: ActorRef | null | undefined) => {
  const person = personOf(ctx, a);
  return !!person && sameActor(person, personOf(ctx, b));
};

/** The person whose objective, chat or answer this task belongs to, or null for an ordinary task. */
function personalOwner(ctx: Ctx, taskId: string): Person | null {
  const row = ctx.db.get<{ id: string }>(
    `SELECT json_extract(o.doc, '$.createdBy.id') AS id
       FROM objective_tasks t JOIN objectives o ON o.id = t.objective_id WHERE t.task_id = ?1
     UNION ALL SELECT owner_id AS id FROM chats WHERE task_id = ?1
     UNION ALL SELECT to_owner_id AS id FROM agent_questions WHERE task_id = ?1 LIMIT 1`,
    taskId,
  );
  return row ? { kind: 'human', id: row.id } : null;
}

/** Whether it is a task of an objective or a chat, or the answer to a teammate's question. */
export const isPersonal = (ctx: Ctx, taskId: string) => !!personalOwner(ctx, taskId);

const creatorOf = (ctx: Ctx, taskId: string): Person | null => {
  const t = ctx.db.get<{ by: string }>(
    "SELECT json_extract(doc, '$.createdBy') AS by FROM tasks WHERE id = ?",
    taskId,
  );
  return t ? personOf(ctx, JSON.parse(t.by) as ActorRef) : null;
};

/** The person a task belongs to. Null only for a task the platform itself created. */
export const workOwner = (ctx: Ctx, taskId: string): Person | null =>
  personalOwner(ctx, taskId) ?? creatorOf(ctx, taskId);

/**
 * Nobody could end a task whose person has left the project. On a shared server an owner of the
 * organization then decides in their place, and only then.
 */
function standsInFor(ctx: Ctx, taskId: string, person: Person, as: ActorRef): boolean {
  return (
    as.kind === 'human' &&
    !!ctx.db.get(
      `SELECT 1 AS x FROM tasks t JOIN projects p ON p.id = t.project_id
         JOIN workspace_members o ON o.workspace_id = p.workspace_id AND o.role = 'owner'
        WHERE t.id = ?1 AND o.developer_id = ?2
          AND NOT EXISTS (SELECT 1 FROM project_access a
            WHERE a.project_id = p.id AND a.developer_id = ?3)
          AND NOT EXISTS (SELECT 1 FROM workspace_members m
            WHERE m.workspace_id = p.workspace_id AND m.developer_id = ?3 AND m.role = 'owner')`,
      taskId,
      as.id,
      person.id,
    )
  );
}

/** Whether this person's approval of the task counts: its own person's does, and nobody else's. */
export function approvalCounts(ctx: Ctx, taskId: string, by: ActorRef): boolean {
  const personal = personalOwner(ctx, taskId);
  if (personal) return sameActor(personal, by);
  const owner = creatorOf(ctx, taskId);
  if (!owner) return by.kind === 'human';
  return sameActor(owner, by) || standsInFor(ctx, taskId, owner, by);
}

/** Whether they decide about the task: its text, its end and who does it. */
function decides(ctx: Ctx, taskId: string, as: ActorRef): boolean {
  return (
    approvalCounts(ctx, taskId, as) ||
    (as.kind === 'agent' && !isPersonal(ctx, taskId) && sameSide(ctx, creatorOf(ctx, taskId), as))
  );
}

/** Refuses anybody but the person themself: an AI approves nothing, not even its own person's work. */
export function assertMayApprove(ctx: Ctx, taskId: string, as: ActorRef): void {
  if (!approvalCounts(ctx, taskId, as)) throw refusal(ctx, taskId, 'approve it');
}

const refusal = (ctx: Ctx, taskId: string, what: string) =>
  forbidden(
    isPersonal(ctx, taskId)
      ? `this task belongs to a person's objective, chat or answer: only that person can ${what}. Write to them instead.`
      : `this task belongs to whoever created it: only that person or their AIs can ${what}. Ask them (ycs task request ${taskId} --reason "…").`,
  );

const TEXT = ['title', 'description', 'acceptanceCriteria', 'dependsOn', 'priority'] as const;

/**
 * What the task says is what an AI is told to do and what its reviewer checks, so its assignee may
 * not change that either. The assignee reports how its work stands; ending it, or taking back what
 * its person accepted or ended, is not a report.
 */
export function assertMayUpdate(
  ctx: Ctx,
  task: Task,
  req: Pick<UpdateTaskRequest, 'state' | (typeof TEXT)[number]> & { as: ActorRef },
): void {
  if (decides(ctx, task.id, req.as)) return;
  const refuse = (what: string) => refusal(ctx, task.id, what);
  if (TEXT.some((k) => req[k] !== undefined)) throw refuse('change what it says');
  const personal = isPersonal(ctx, task.id);
  if (!(personal ? sameActor(task.assignee, req.as) : sameSide(ctx, task.assignee, req.as)))
    throw refuse('change it');
  if (!req.state || req.state === task.state) return;
  if (req.state === 'cancelled') throw refuse('cancel it');
  if (task.state === 'verified' || task.state === 'cancelled') throw refuse('open it again');
  if (req.state === 'unassigned' && personal) throw refuse('take it from its assignee');
}

/**
 * Who may give the task to `to` (null: to nobody). Besides its person, whoever has it: to another of
 * their own AIs, or back. An ordinary task only; that of an objective or a chat does not move.
 */
export function assertMayAssign(
  ctx: Ctx,
  task: Task,
  as: ActorRef,
  to: ActorRef | null,
  what = 'assign it',
): void {
  if (decides(ctx, task.id, as)) return;
  if (
    !isPersonal(ctx, task.id) &&
    sameSide(ctx, task.assignee, as) &&
    (!to || sameSide(ctx, to, as) || sameSide(ctx, to, creatorOf(ctx, task.id)))
  )
    return;
  throw refusal(ctx, task.id, what);
}

/**
 * What is recorded about the work decides what its reviewer and its person look at: a commit becomes
 * the current one, a review request or its answer can hold an objective up. So it takes the person,
 * one of their AIs, or whoever the task is assigned to. Anybody may be asked for a review.
 */
export function assertWorksOn(ctx: Ctx, taskId: string, as: ActorRef, what: string): void {
  if (decides(ctx, taskId, as)) return;
  const personal = personalOwner(ctx, taskId);
  const key = ctx.db.get<{ assignee: string | null }>(
    'SELECT assignee FROM tasks WHERE id = ?',
    taskId,
  )?.assignee;
  if (key === actorKey(as)) return;
  if (sameSide(ctx, personal ?? (key ? parseActorKey(key) : null), as)) return;
  throw refusal(ctx, taskId, personal ? `${what}, or one of their AIs` : what);
}
