/**
 * Whose work a task is. A task of an objective or a chat belongs to the person who started that, and
 * the answer to a teammate's question to the person who allowed it: their AIs run what it says on
 * their subscription, and their approval ends it. Access to the project lets others read it and
 * write to its people, not decide about it.
 *
 * An ordinary task belongs to nobody in this sense, and nothing here restricts it.
 */
import type { ActorRef, Task, UpdateTaskRequest } from '@ycs/protocol';
import { actorKey, sameActor } from '@ycs/protocol';
import { type Ctx, forbidden } from '@ycs/storage';

export type Person = { kind: 'human'; id: string };

/** The person whose objective, chat or answer this task belongs to, or null for an ordinary task. */
export function workOwner(ctx: Ctx, taskId: string): Person | null {
  const row = ctx.db.get<{ id: string }>(
    `SELECT json_extract(o.doc, '$.createdBy.id') AS id
       FROM objective_tasks t JOIN objectives o ON o.id = t.objective_id WHERE t.task_id = ?1
     UNION ALL SELECT owner_id AS id FROM chats WHERE task_id = ?1
     UNION ALL SELECT to_owner_id AS id FROM agent_questions WHERE task_id = ?1 LIMIT 1`,
    taskId,
  );
  return row ? { kind: 'human', id: row.id } : null;
}

/** Refuses anybody but that person. `what` completes "only that person can …". */
export function assertWorkOwner(ctx: Ctx, taskId: string, as: ActorRef, what: string): void {
  const owner = workOwner(ctx, taskId);
  if (owner && !sameActor(owner, as)) throw refusal(what);
}

const refusal = (what: string) =>
  forbidden(
    `this task belongs to a person's objective, chat or answer: only that person can ${what}. Write to them instead.`,
  );

const TEXT = ['title', 'description', 'acceptanceCriteria', 'dependsOn', 'priority'] as const;

/**
 * What the task says is what an AI is told to do and what its reviewer checks, so its assignee may
 * not change that either. The assignee reports how its work stands; ending it is not a report.
 */
export function assertMayUpdate(
  ctx: Ctx,
  task: Task,
  req: Pick<UpdateTaskRequest, 'state' | (typeof TEXT)[number]> & { as: ActorRef },
): void {
  const owner = workOwner(ctx, task.id);
  if (!owner || sameActor(owner, req.as)) return;
  if (TEXT.some((k) => req[k] !== undefined)) throw refusal('change what it says');
  if (!sameActor(task.assignee, req.as)) throw refusal('change it');
  if (req.state === 'cancelled') throw refusal('cancel it');
  if (req.state === 'unassigned') throw refusal('take it from its assignee');
}

/**
 * What is recorded about the work decides what its reviewer and its person look at: a commit becomes
 * the current one, a review request or its answer can hold an objective up. So it takes the person,
 * one of their AIs, or whoever the task is assigned to. Anybody may be asked for a review.
 */
export function assertWorksOn(ctx: Ctx, taskId: string, as: ActorRef, what: string): void {
  const owner = workOwner(ctx, taskId);
  if (!owner || sameActor(owner, as)) return;
  const worksOn = ctx.db.get(
    `SELECT 1 AS x FROM tasks WHERE id = ? AND assignee = ?
     UNION ALL SELECT 1 FROM agents WHERE ? = 'agent' AND id = ? AND developer_id = ?`,
    ...[taskId, actorKey(as), as.kind, as.id, owner.id],
  );
  if (!worksOn) throw refusal(`${what}, or one of their AIs`);
}
