/**
 * (1.16.0) The changes of a chat on GitHub. An answer's changes wait here until the worker that has
 * them pushes them to the chat's own branch; the server never sees the code and never pushes.
 */
import type { Chat, ChatBranch, ChatPullRequest, PushJob, PushProblem, Run } from '@ycs/protocol';
import { PushChatRequest, ReportPushRequest } from '@ycs/protocol';
import { type Ctx, assertActor, conflict, doc, iso, notFound, projectScope } from '@ycs/storage';
import { clashesOver, tellPullRequest } from './channel-events';
import { chatOfReviewRun } from './chat-reviews';
import { chatRecord, ownChat } from './chats';
import { releaseClaimsForTask } from './claims';
import { MERGED } from './overlaps';
import { shownIn } from './pull-request-needs';
import { letGo } from './pauses';
import { ownerLookOf } from './rules';
import { getRunRecord } from './runs';

interface PushRow {
  run_id: string;
  chat_id: string;
  agent_id: string;
  repository: string;
  local: string;
  commit_id: string;
  branch: string;
  /** `replaced`: a later answer's changes contain these. */
  state: ChatBranch['state'] | 'replaced';
  problem: PushProblem | null;
  tries: number;
  handed_at: string | null;
}
interface BranchRow {
  chat_id: string;
  name: string;
  public_ok: number;
  pull_request: string | null;
}
/** With the commit it was opened or last seen for. */
export type SavedPullRequest = ChatPullRequest & {
  commit: string;
  /** When it was first saved here: for one opened through Agentycs, when it was opened. */
  openedAt?: string;
  /** When it was first seen merged here. None for one that was merged before this was kept. */
  mergedAt?: string;
};

/** A worker that was given a push and said nothing gets it again after this long, this often. */
const AGAIN_MS = 60_000;
const TRIES = 5;

const rowOf = (ctx: Ctx, runId: string) =>
  ctx.db.get<PushRow>('SELECT * FROM run_pushes WHERE run_id = ?', runId);
const branchOf = (ctx: Ctx, chatId: string, name: string) =>
  ctx.db.get<BranchRow>(
    'SELECT * FROM chat_branches WHERE chat_id = ? AND name = ?',
    chatId,
    name,
  )!;

/** An answer ended, or was cut off, with changes in a repository that is on GitHub. */
export function markForPush(ctx: Ctx, run: Run): void {
  const ws = run.status === 'succeeded' ? run.result?.workspace : run.checkpoint?.workspace;
  if (!run.chatId || !run.workspace || !ws?.branch || !ws.commit || ws.commit === ws.baseCommit)
    return;
  if (run.status === 'queued') return; // it goes on by itself
  const known = rowOf(ctx, run.id);
  // Nothing is left of its changes. That matters where they are on GitHub already.
  if (known?.commit_id === ws.commit || (!known && !ws.changedFiles.length)) return;
  if (
    !ctx.db.get(
      'SELECT 1 AS x FROM projects WHERE id = ? AND github_repo_id IS NOT NULL',
      run.projectId,
    )
  )
    return;
  const before =
    known ??
    (run.workspace.baseRef && !ws.startedOver
      ? ctx.db.get<PushRow>(
          'SELECT * FROM run_pushes WHERE chat_id = ? AND local = ?',
          run.chatId,
          run.workspace.baseRef,
        )
      : undefined);
  // Another version of the chat leaves out what the first one did, so it has a branch of its own.
  const { n } = ctx.db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM chat_branches WHERE chat_id = ?',
    run.chatId,
  )!;
  // So has one that goes on from an earlier answer: the branch has what came after that one.
  const wentOn =
    !known &&
    !!before &&
    !!ctx.db.get(
      `SELECT 1 AS x FROM run_pushes WHERE chat_id = ? AND branch = ? AND run_id <> ?
         AND rowid > (SELECT rowid FROM run_pushes WHERE run_id = ?)`,
      run.chatId,
      before.branch,
      run.id,
      before.run_id,
    );
  const branch =
    before && !wentOn
      ? before.branch
      : `agentycs/${run.chatId.toLowerCase()}${n ? `-${n + 1}` : ''}`;
  ctx.db.run(
    'INSERT INTO chat_branches (chat_id, name) VALUES (?, ?) ON CONFLICT DO NOTHING',
    run.chatId,
    branch,
  );
  ctx.db.run(
    "UPDATE run_pushes SET state = 'replaced' WHERE chat_id = ? AND branch = ? AND state <> 'pushed'",
    run.chatId,
    branch,
  );
  ctx.db.run(
    `INSERT INTO run_pushes (run_id, chat_id, agent_id, repository, local, commit_id, branch, state)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting')
     ON CONFLICT (run_id) DO UPDATE SET commit_id = excluded.commit_id, state = 'waiting',
       problem = NULL, tries = 0, handed_at = NULL`,
    run.id,
    run.chatId,
    run.agent.id,
    run.workspace.repository,
    ws.branch,
    ws.commit,
    branch,
  );
}

/**
 * The owner's yes comes before a pull request, and so before what is added to an open one: while a
 * branch's pull request is open, changes on a path of the owner's stay on the worker's computer
 * until the owner said yes to them. Null when nothing holds them back; else why, in plain words.
 * The push keeps waiting and goes out by itself after the yes.
 */
export function heldForOwner(ctx: Ctx, r: Pick<PushRow, 'chat_id' | 'branch'>): string | null {
  if (savedPull(ctx, r.chat_id, r.branch)?.state !== 'open') return null;
  const c = doc<Chat>(ctx.db.get('SELECT doc FROM chats WHERE id = ?', r.chat_id));
  return c && ownerLookOf(ctx, c)?.state === 'waiting'
    ? 'These changes wait for the owner’s yes before they are added to the pull request.'
    : null;
}

/**
 * What this agent's worker is to push next, if anything. Only in projects its credential covers: one
 * for another project could not get a token, and would use up the tries.
 */
export function nextPush(ctx: Ctx, agentId: string): PushJob | null {
  const scope = projectScope(ctx.db);
  const waiting = ctx.db.all<PushRow>(
    `SELECT * FROM run_pushes WHERE agent_id = ? AND state = 'waiting'
       AND run_id IN (SELECT id FROM runs WHERE ${scope.sql}) ORDER BY rowid`,
    agentId,
    ...scope.params,
  );
  if (!waiting.length) return null;
  const before = new Date(ctx.now().getTime() - AGAIN_MS).toISOString();
  const r = waiting.find((x) => (!x.handed_at || x.handed_at < before) && !heldForOwner(ctx, x));
  if (!r) return null;
  if (r.tries >= TRIES) {
    settle(ctx, r, 'failed', 'unreachable');
    return null;
  }
  ctx.db.run(
    'UPDATE run_pushes SET tries = tries + 1, handed_at = ? WHERE run_id = ?',
    iso(ctx),
    r.run_id,
  );
  return {
    runId: r.run_id,
    chatId: r.chat_id,
    repository: r.repository,
    commit: r.commit_id,
    local: r.local,
    ...startOf(ctx, r),
  };
}

/** Where the chat's changes began: before its first answer on this branch. */
function startOf(ctx: Ctx, r: PushRow): Pick<PushJob, 'projectId' | 'base'> {
  const run = getRunRecord(ctx, r.run_id);
  const ws = run.status === 'succeeded' ? run.result?.workspace : run.checkpoint?.workspace;
  const before =
    run.workspace?.baseRef && !ws?.startedOver
      ? ctx.db.get<PushRow>(
          'SELECT * FROM run_pushes WHERE chat_id = ? AND local = ? AND run_id <> ?',
          r.chat_id,
          run.workspace.baseRef,
          r.run_id,
        )
      : undefined;
  if (before) return startOf(ctx, before);
  // It began on a teammate's branch: that one's start is the chat's.
  const handed = handedBase(ctx, r.chat_id);
  if (handed && handed.local === run.workspace?.baseRef && !ws?.startedOver)
    return { projectId: run.projectId, ...(handed.start ? { base: handed.start } : {}) };
  return { projectId: run.projectId, ...(ws?.baseCommit ? { base: ws.baseCommit } : {}) };
}

export const waitsForPush = (ctx: Ctx, runId: string) => rowOf(ctx, runId)?.state === 'waiting';

function settle(
  ctx: Ctx,
  r: PushRow,
  state: PushRow['state'],
  problem: PushProblem | null = null,
  commit = r.commit_id,
) {
  ctx.db.run(
    'UPDATE run_pushes SET state = ?, problem = ?, commit_id = ? WHERE run_id = ?',
    state,
    problem,
    commit,
    r.run_id,
  );
  told(ctx, r.chat_id);
}

/** Whoever looks at the chat sees it. */
function told(ctx: Ctx, chatId: string) {
  const c = ctx.db.get<{ project_id: string; task_id: string }>(
    'SELECT project_id, task_id FROM chats WHERE id = ?',
    chatId,
  );
  if (c) ctx.emit('task.updated', c.project_id, c.task_id);
}

/** A push that waits for this agent. Anything else is refused: no token without one. */
export function pushRow(ctx: Ctx, runId: string, agentId: string) {
  const r = rowOf(ctx, runId);
  if (!r || r.agent_id !== agentId) throw notFound('push', runId);
  if (r.state !== 'waiting') throw conflict('nothing waits to be pushed');
  const agreed = (to: 'public_ok' | 'unpublished_ok') =>
    !!ctx.db.get(`SELECT 1 AS x FROM chat_branches WHERE chat_id = ? AND ${to} = 1`, r.chat_id);
  return { ...r, publicOk: agreed('public_ok'), unpublishedOk: agreed('unpublished_ok') };
}

export function pushFailed(ctx: Ctx, runId: string, problem: PushProblem | 'ask'): void {
  ctx.db.tx(() => {
    const r = rowOf(ctx, runId);
    if (r?.state !== 'waiting') return;
    if (problem === 'ask') settle(ctx, r, 'ask');
    else settle(ctx, r, 'failed', problem);
  });
}

/** Where a chat's changes are on GitHub now, for somebody who is to go on from them. */
export interface HandedBase {
  /** What the branch is called on the computer that goes on from it. */
  local: string;
  branch: string;
  commit: string;
  /** Where the giver's changes began: what GitHub has for certain, as their commit is on their branch only. */
  start?: string;
}
export function pushedOf(ctx: Ctx, chatId: string, branch: string): HandedBase | null {
  const r = ctx.db.get<PushRow>(
    `SELECT * FROM run_pushes WHERE chat_id = ? AND branch = ? AND state = 'pushed'
     ORDER BY rowid DESC LIMIT 1`,
    chatId,
    branch,
  );
  if (!r) return null;
  const { base } = startOf(ctx, r);
  return {
    local: r.local,
    branch: r.branch,
    commit: r.commit_id,
    ...(base ? { start: base } : {}),
  };
}
/** (1.31.0) A chat that took a teammate's work begins on their branch, as it was when handed over. */
export function handedBase(ctx: Ctx, chatId: string | undefined): HandedBase | null {
  const r = ctx.db.get<{ base: string | null }>(
    `SELECT json_extract(doc, '$.base') AS base FROM chat_handovers
     WHERE state = 'taken' AND json_extract(doc, '$.chatId') = ?`,
    chatId ?? '',
  );
  return r?.base ? (JSON.parse(r.base) as HandedBase) : null;
}

/** The branch and commit that a run goes on from, for a computer that does not have it. */
export function baseOnGithub(ctx: Ctx, run: Run): { branch: string; commit: string } {
  // Another AI of the same person reads a chat's changes: the commit it was asked to read.
  const read = chatOfReviewRun(ctx, run);
  if (read) {
    const pushed = ctx.db.get<PushRow>(
      `SELECT * FROM run_pushes WHERE chat_id = ? AND commit_id = ? ORDER BY rowid DESC LIMIT 1`,
      read,
      run.workspace!.commit!,
    );
    if (pushed?.state === 'waiting') throw conflict('push_waiting: ask again in a moment');
    if (pushed?.state !== 'pushed') throw notFound('commit on GitHub', run.workspace!.commit!);
    return { branch: pushed.branch, commit: pushed.commit_id };
  }
  const handed = handedBase(ctx, run.chatId);
  if (handed && handed.local === run.workspace?.baseRef)
    return { branch: handed.branch, commit: handed.commit };
  const base = ctx.db.get<PushRow>(
    'SELECT * FROM run_pushes WHERE chat_id = ? AND local = ?',
    run.chatId ?? run.question?.chatId ?? '',
    run.workspace?.baseRef ?? '',
  );
  const newest =
    base &&
    ctx.db.get<PushRow>(
      `SELECT * FROM run_pushes WHERE chat_id = ? AND branch = ? AND state <> 'replaced'
       ORDER BY rowid DESC LIMIT 1`,
      base.chat_id,
      base.branch,
    );
  if (newest?.state === 'waiting') throw conflict('push_waiting: ask again in a moment');
  if (!base || (base.state !== 'pushed' && newest?.state !== 'pushed'))
    throw notFound('branch on GitHub of', run.workspace?.baseRef ?? run.id);
  return { branch: base.branch, commit: base.commit_id };
}

/** What became of a push, as its worker saw it. */
export function reportPush(ctx: Ctx, runId: string, input: unknown): { ok: true } {
  const req = ReportPushRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const r = pushRow(ctx, runId, req.as.id);
    if (req.pushed) settle(ctx, r, 'pushed', null, req.pushed);
    else settle(ctx, r, 'failed', req.problem ?? 'unreachable');
    return { ok: true };
  });
}

/** "Try again", or the person agreed that everyone can see it. */
export function pushAgain(ctx: Ctx, chatId: string, input: unknown): { ok: true } {
  const req = PushChatRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const c = ownChat(ctx, chatId, req.as);
    if (req.everyone)
      ctx.db.run('UPDATE chat_branches SET public_ok = 1 WHERE chat_id = ?', chatId);
    if (req.unpublished)
      ctx.db.run('UPDATE chat_branches SET unpublished_ok = 1 WHERE chat_id = ?', chatId);
    const rows = ctx.db.all<PushRow>(
      `SELECT * FROM run_pushes WHERE chat_id = ? AND state IN ('failed', 'ask')`,
      chatId,
    );
    for (const r of rows) {
      ctx.db.run(
        "UPDATE run_pushes SET state = 'waiting', problem = NULL, tries = 0, handed_at = NULL WHERE run_id = ?",
        r.run_id,
      );
      ctx.emit('run.updated', c.projectId, r.run_id); // its worker may be holding a request for work
    }
    told(ctx, chatId);
    return { ok: true };
  });
}

/** Without what only the server keeps: the commit, and when it was merged. */
export const shownPullRequest = (pr: ChatPullRequest): ChatPullRequest => ({
  ...{ number: pr.number, url: pr.url, state: pr.state },
  ...(pr.state === 'open' && pr.checks ? { checks: pr.checks } : {}),
  ...(pr.state === 'open' && pr.comments ? { comments: pr.comments } : {}),
  ...(pr.state === 'open' && pr.conflicts ? { conflicts: true } : {}),
});
/** Something on it waits for somebody: its checks failed, a comment has no answer, or it conflicts. */
export const needsSomething = (pr: ChatPullRequest) =>
  pr.state === 'open' && (pr.checks?.state === 'failing' || !!pr.comments || !!pr.conflicts);

/** What is saved of a branch's pull request, with the commit it was last seen at. */
export function savedPull(ctx: Ctx, chatId: string, name: string) {
  const saved = branchOf(ctx, chatId, name)?.pull_request;
  return saved ? (JSON.parse(saved) as SavedPullRequest) : undefined;
}

/** The newest push among these answers. */
function newestPush(ctx: Ctx, runs: Run[]): PushRow | undefined {
  for (const r of runs.toReversed()) {
    const row = rowOf(ctx, r.id);
    if (row) return row;
  }
  return undefined;
}

const savedPullRequest = (ctx: Ctx, r: PushRow) => {
  const saved = branchOf(ctx, r.chat_id, r.branch).pull_request;
  return saved ? (JSON.parse(saved) as SavedPullRequest) : undefined;
};

/** The only answer that pushed to this branch has taken back what it did. */
function takenBack(ctx: Ctx, r: PushRow): boolean {
  const run = getRunRecord(ctx, r.run_id);
  const ws = run.status === 'succeeded' ? run.result?.workspace : undefined;
  return (
    !!ws?.commit &&
    !ws.changedFiles.length &&
    !ctx.db.get(
      'SELECT 1 AS x FROM run_pushes WHERE chat_id = ? AND branch = ? AND run_id <> ?',
      ...[r.chat_id, r.branch, r.run_id],
    )
  );
}

/** How the changes of one version of a chat stand on GitHub. */
export function branchOfVersion(ctx: Ctx, runs: Run[]): ChatBranch | undefined {
  const r = newestPush(ctx, runs);
  if (!r) return undefined;
  const pr = savedPullRequest(ctx, r);
  const nothing = takenBack(ctx, r);
  if (nothing && !pr) return undefined;
  return {
    name: r.branch,
    state: r.state === 'replaced' ? 'waiting' : r.state,
    ...(r.problem ? { problem: r.problem } : {}),
    ...(pr ? { pullRequest: shownIn(ctx, chatRecord(ctx, r.chat_id), pr) } : {}),
    canOpen:
      !nothing &&
      r.state === 'pushed' &&
      (!pr || (pr.state !== 'open' && pr.commit !== r.commit_id)),
  };
}

/** For a pull request: the branch of the newest version, once it is on GitHub. */
export function branchToOpen(ctx: Ctx, runs: Run[]) {
  const r = newestPush(ctx, runs);
  if (!r) throw conflict('This chat has no changes.');
  return {
    chatId: r.chat_id,
    name: r.branch,
    commit: r.commit_id,
    pushed: r.state === 'pushed',
    saved: savedPullRequest(ctx, r),
  };
}

export function savePullRequest(
  ctx: Ctx,
  chatId: string,
  name: string,
  pr: ChatPullRequest,
  commit: string,
  /** Which one GitHub was asked about. Another one, or its end, may have been saved since. */
  asked?: number,
): void {
  ctx.db.tx(() => {
    // Deleted while GitHub was asked.
    const chat = doc<Chat>(ctx.db.get('SELECT doc FROM chats WHERE id = ?', chatId));
    const saved = branchOf(ctx, chatId, name)?.pull_request;
    const was = saved ? (JSON.parse(saved) as SavedPullRequest) : undefined;
    const same = was?.number === pr.number && was.state === 'merged';
    const mergedAt = pr.state !== 'merged' ? undefined : same ? was.mergedAt : iso(ctx);
    // One from before this was kept has none, and gets none.
    const openedAt = was?.number === pr.number ? was.openedAt : iso(ctx);
    const next = JSON.stringify({
      ...{ ...pr, commit },
      ...(openedAt ? { openedAt } : {}),
      ...(mergedAt ? { mergedAt } : {}),
    } satisfies SavedPullRequest);
    if (!chat || saved === next) return;
    if (asked !== undefined && (was?.number !== asked || was.state === 'merged')) return;
    ctx.db.run(
      'UPDATE chat_branches SET pull_request = ? WHERE chat_id = ? AND name = ?',
      next,
      chatId,
      name,
    );
    // What is merged is everybody's: nobody has to look out for it in this chat any more.
    if (pr.state === 'merged') {
      releaseClaimsForTask(ctx, chat.taskId, MERGED);
      letGo(ctx, chatId);
      clashesOver(ctx, chat.projectId, chatId);
    }
    const pushed = ctx.db.get<{ a: string }>(
      `SELECT agent_id AS a FROM run_pushes WHERE chat_id = ? AND branch = ?
        ORDER BY rowid DESC LIMIT 1`,
      chatId,
      name,
    );
    // One from before there were channels is no news as long as nothing becomes of it.
    const news = was?.number !== pr.number || was.state !== pr.state;
    tellPullRequest(ctx, chat, pushed?.a, pr, news);
    told(ctx, chatId);
  });
}
