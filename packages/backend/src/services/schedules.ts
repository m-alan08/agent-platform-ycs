/**
 * Scheduled chats: a person has one of their own messages sent later, once or again and again. The
 * server's clock sends it as that person, through the same doors as a message they type: which AI
 * answers, its limits, the owner's rules of the project and a computer that is off all hold for it.
 * Nothing here calls a model, and nothing is sent that its person did not write and schedule.
 *
 * A repeating schedule never piles up: while its newest send has no answer, the next time is passed
 * over. After `SCHEDULE_FAILURES` sends in a row that failed or found no AI with room it stops, and
 * its person starts it again.
 */
import {
  type Chat,
  type ChatSchedule,
  type ChatState,
  type ScheduleList,
  CreateScheduleRequest,
  MAX_SCHEDULES,
  SCHEDULE_FAILURES,
  UpdateScheduleRequest,
  newId,
} from '@ycs/protocol';
import { assertNoSecrets } from '@ycs/messaging';
import {
  type Ctx,
  type Principal,
  AppError,
  accessibleProjectIds,
  assertActor,
  currentPrincipal,
  doc,
  docs,
  forbidden,
  invalid,
  iso,
  notFound,
  requestScope,
  resolveProject,
} from '@ycs/storage';
import { aisOf, chatStatus, ownChat, sendToChat, startChat } from './chats';
import { assertMakerAllowed } from './rules';

/** What is kept: the schedule, and what only the server needs to know of it. */
type Saved = Omit<ChatSchedule, 'chatTitle' | 'pending'> & {
  /** The organization it was made in. Null: a server without sign-in. */
  workspaceId: string | null;
  /** The chat of its newest send, until what became of it has been counted. */
  sentIn?: string;
};

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** A repeating send that is this late is passed over: the server was off at its time. */
const LATE_MS = 60 * MINUTE;
const FARTHEST_MS = 366 * DAY;
/** So many are sent in one turn of the clock. The rest follow with the next one. */
const MOST_AT_ONCE = 50;
/** Its newest send is still on its way: nothing more is sent on top of it. */
const ON_ITS_WAY: ChatState[] = ['queued', 'working', 'limited'];
const NO_ROOM = 'None of your AIs had room under its limit.';

// --- the time of day in a person's time zone

/** The wall clock of `zone` at `t`, as if it were UTC. */
function wallClock(t: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    ...{ year: 'numeric', month: 'numeric', day: 'numeric' },
    ...{ hour: 'numeric', minute: 'numeric', second: 'numeric' },
  }).formatToParts(new Date(t));
  const n = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
}

/** The moment at which the wall clock of `zone` shows `wall`. */
function momentOf(wall: number, zone: string): number {
  let t = wall - (wallClock(wall, zone) - wall);
  // Once more, for a day on which the clocks change.
  t = wall - (wallClock(t, zone) - t);
  return t;
}

/**
 * When a schedule is sent next after `after`: at the time of day of its first time, in its time
 * zone, on the days it repeats on. Null: it does not repeat.
 */
export function nextTime(
  s: Pick<ChatSchedule, 'repeat' | 'at' | 'timeZone'>,
  after: Date,
): Date | null {
  if (s.repeat === 'once') return null;
  const first = wallClock(Date.parse(s.at), s.timeZone);
  const ofDay = ((first % DAY) + DAY) % DAY;
  const weekday = new Date(first).getUTCDay();
  const today = Math.floor(wallClock(after.getTime(), s.timeZone) / DAY) * DAY;
  for (let d = 0; d <= 8; d++) {
    const wall = today + d * DAY + ofDay - (ofDay % MINUTE);
    const day = new Date(wall).getUTCDay();
    if (s.repeat === 'weekdays' && (day === 0 || day === 6)) continue;
    if (s.repeat === 'weekly' && day !== weekday) continue;
    const t = momentOf(wall, s.timeZone);
    if (t > after.getTime()) return new Date(t);
  }
  return null;
}

// --- keeping them

const save = (ctx: Ctx, s: Saved) =>
  ctx.db.run(
    `INSERT INTO chat_schedules (id, owner_id, workspace_id, project_id, chat_id, next_at, doc)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET next_at = excluded.next_at, doc = excluded.doc`,
    s.id,
    s.ownerId,
    s.workspaceId,
    s.projectId,
    s.chatId ?? null,
    s.nextAt,
    JSON.stringify(s),
  );

const chatOf = (ctx: Ctx, id: string | undefined) =>
  id ? doc<Chat>(ctx.db.get('SELECT doc FROM chats WHERE id = ?', id)) : null;

function shown(ctx: Ctx, { workspaceId: _w, sentIn, ...s }: Saved): ChatSchedule {
  const own = chatOf(ctx, s.chatId);
  const sent = chatOf(ctx, sentIn);
  const status = sent && chatStatus(ctx, sent);
  return {
    ...s,
    ...(own ? { chatTitle: own.title } : {}),
    ...(sent && status && ON_ITS_WAY.includes(status.state)
      ? { pending: { chatId: sent.id, ...(status.offline ? { offline: true } : {}) } }
      : {}),
  };
}

/** The caller's own schedule, or the same refusal as for one that does not exist. */
function ownSchedule(ctx: Ctx, id: string, as: { kind: string; id: string }): Saved {
  const s = doc<Saved>(ctx.db.get('SELECT doc FROM chat_schedules WHERE id = ?', id));
  const p = currentPrincipal();
  if (!s || as.kind !== 'human' || s.ownerId !== as.id || (p && s.workspaceId !== p.workspaceId))
    throw notFound('schedule', id);
  return s;
}

/** Only their own, and only those of the organization they are signed in to. */
export function listSchedules(ctx: Ctx, as: string | undefined): ScheduleList {
  const [kind, id] = (as ?? '').split(':');
  if (kind !== 'human' || !id) throw invalid('as is required: human:<id>');
  assertActor(ctx, { kind, id });
  const p = currentPrincipal();
  return {
    schedules: docs<Saved>(
      ctx.db.all(
        `SELECT doc FROM chat_schedules WHERE owner_id = ?1 AND (?2 IS NULL OR workspace_id IS ?2)
         ORDER BY rowid`,
        id,
        p?.workspaceId ?? null,
      ),
    )
      .filter((s) => !isOver(ctx, s))
      .map((s) => shown(ctx, s)),
  };
}

/**
 * Sent once and answered: over, though the clock has not taken it away yet. One whose answer failed
 * is not: it stays for its person to see.
 */
function isOver(ctx: Ctx, s: Saved): boolean {
  if (s.repeat !== 'once' || !s.sentIn || s.nextAt) return false;
  const { s: settled, pending } = settle(ctx, s);
  return !pending && settled.failures === s.failures;
}

export function createSchedule(ctx: Ctx, input: unknown): ChatSchedule {
  const req = CreateScheduleRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    if (req.as.kind !== 'human') throw forbidden('only a person can schedule a message');
    assertNoSecrets({ message: req.text });
    const chat = req.chatId ? ownChat(ctx, req.chatId, req.as) : null;
    const projectId = chat?.projectId ?? resolveProject(ctx, req.project!).id;
    const repository = chat ? chat.repository : (req.repository ?? null);
    if (
      !chat &&
      repository &&
      !ctx.db.get(
        'SELECT 1 AS x FROM repositories WHERE project_id = ? AND name = ?',
        projectId,
        repository,
      )
    )
      throw notFound('repository', repository);
    if (req.agentId) {
      // One of their own that can answer here. Whether it has room is asked when the time comes.
      const ai = aisOf(ctx, req.as.id).find((a) => a.id === req.agentId);
      assertMakerAllowed(ctx, projectId, req.agentId);
      if (!ai?.answers || !ai.projectIds.includes(projectId))
        throw invalid('That AI cannot answer here. Choose one of your own that is connected.');
    }
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: req.timeZone });
    } catch {
      throw invalid('That time zone is not known.');
    }
    const now = ctx.now().getTime();
    const at = Date.parse(req.at);
    if (at < now - MINUTE) throw invalid('Choose a time that is still to come.');
    if (at > now + FARTHEST_MS) throw invalid('Choose a time within a year.');
    const { n } = ctx.db.get<{ n: number }>(
      `SELECT count(*) AS n FROM chat_schedules
        WHERE owner_id = ? AND json_extract(doc, '$.stopped') IS NOT 1`,
      req.as.id,
    )!;
    if (n >= MAX_SCHEDULES)
      throw new AppError(
        'conflict',
        `You have ${MAX_SCHEDULES} scheduled messages already. Delete one first.`,
        409,
      );
    const s: Saved = {
      id: newId('schedule'),
      ownerId: req.as.id,
      workspaceId: currentPrincipal()?.workspaceId ?? null,
      projectId,
      ...(chat ? { chatId: chat.id } : {}),
      repository,
      text: req.text,
      ...(req.agentId ? { agentId: req.agentId } : {}),
      repeat: req.repeat,
      at: new Date(at).toISOString(),
      timeZone: req.timeZone,
      nextAt: new Date(at).toISOString(),
      failures: 0,
      createdAt: iso(ctx),
    };
    save(ctx, s);
    return shown(ctx, s);
  });
}

/** Pause it, or let it run again: from now on, and counted anew. */
export function updateSchedule(ctx: Ctx, id: string, input: unknown): ChatSchedule {
  const req = UpdateScheduleRequest.parse(input);
  return ctx.db.tx(() => {
    assertActor(ctx, req.as);
    const { paused: _p, stopped: _s, ...s } = ownSchedule(ctx, id, req.as);
    const now = ctx.now();
    const next: Saved = req.paused
      ? { ...s, paused: true, nextAt: null }
      : {
          ...s,
          failures: 0,
          // What was missed meanwhile is not made up for. One that is sent once goes at the next turn.
          nextAt:
            s.repeat === 'once'
              ? new Date(Math.max(Date.parse(s.at), now.getTime())).toISOString()
              : Date.parse(s.at) > now.getTime()
                ? s.at
                : (nextTime(s, now)?.toISOString() ?? null),
        };
    save(ctx, next);
    return shown(ctx, next);
  });
}

export function deleteSchedule(ctx: Ctx, id: string, as: string | undefined): { ok: true } {
  const [kind, who] = (as ?? '').split(':');
  if (kind !== 'human' || !who) throw invalid('as is required: human:<id>');
  assertActor(ctx, { kind, id: who });
  ownSchedule(ctx, id, { kind, id: who });
  ctx.db.run('DELETE FROM chat_schedules WHERE id = ?', id);
  return { ok: true };
}

// --- the clock

/** The person, as the server knows them now: somebody who left sends nothing any more. */
function principalOf(ctx: Ctx, s: Saved): Principal | null {
  if (!s.workspaceId) return null;
  const member = ctx.db.get<{ role: Principal['role'] }>(
    'SELECT role FROM workspace_members WHERE workspace_id = ? AND developer_id = ?',
    s.workspaceId,
    s.ownerId,
  );
  if (!member) throw forbidden('You are not in this organization any more.');
  const p: Principal = {
    kind: 'human',
    credentialId: `schedule:${s.id}`,
    workspaceId: s.workspaceId,
    developerId: s.ownerId,
    role: member.role,
    agentId: null,
    projectScope: null,
  };
  if (!accessibleProjectIds(ctx.db, p)!.has(s.projectId))
    throw forbidden('You have no access to this project any more.');
  return p;
}

/** Sent as its person. The id of the chat it is in. Throws what a message of theirs would. */
function send(ctx: Ctx, s: Saved): string {
  const as = { kind: 'human' as const, id: s.ownerId };
  const work = () => {
    const able = aisOf(ctx, s.ownerId).filter(
      (a) => a.answers && a.projectIds.includes(s.projectId) && (!s.agentId || a.id === s.agentId),
    );
    // Nothing is begun that would only wait for a limit: its person did not ask for that time.
    if (able.length && able.every((a) => a.usage?.state === 'limited'))
      throw new AppError('conflict', NO_ROOM, 409);
    const how = { as, text: s.text, ...(s.agentId ? { agentId: s.agentId } : {}) };
    if (s.chatId) return sendToChat(ctx, s.chatId, how).chat.id;
    const place = { project: s.projectId, ...(s.repository ? { repository: s.repository } : {}) };
    return startChat(ctx, { ...how, ...place }).chat.id;
  };
  const p = principalOf(ctx, s);
  return p ? requestScope.run(p, work) : requestScope.exit(work);
}

/** What became of its newest send, counted once. True: that one is still on its way. */
function settle(ctx: Ctx, s: Saved): { s: Saved; pending: boolean } {
  const sent = chatOf(ctx, s.sentIn);
  if (!sent) return { s: { ...s, sentIn: undefined } as Saved, pending: false };
  const { state, reason } = chatStatus(ctx, sent);
  if (ON_ITS_WAY.includes(state)) return { s, pending: true };
  const { sentIn: _sent, ...rest } = s;
  if (state === 'failed' || state === 'unavailable')
    return {
      s: {
        ...rest,
        failures: s.failures + 1,
        last: { at: s.last?.at ?? iso(ctx), chatId: sent.id, reason: reason ?? 'Could not answer' },
      },
      pending: false,
    };
  // Answered, or stopped by its person: neither is a failure.
  return { s: { ...rest, failures: state === 'done' ? 0 : s.failures }, pending: false };
}

function turn(ctx: Ctx, saved: Saved): void {
  const now = ctx.now();
  const again = () => nextTime(saved, now)?.toISOString() ?? null;
  const own = saved.chatId ? chatOf(ctx, saved.chatId) : null;
  // Its person writes in that chat just now, or an answer is under way: not on top of it.
  const busy = !!own && ON_ITS_WAY.includes(chatStatus(ctx, own).state);
  const { s, pending } = settle(ctx, saved);
  const stop = (x: Saved): Saved => ({ ...x, stopped: true, nextAt: null });
  if (pending || busy) {
    // One that is sent once waits for its turn; a repeating one leaves this time out.
    if (s.repeat !== 'once') save(ctx, { ...s, nextAt: again() });
    return;
  }
  if (s.repeat !== 'once' && s.failures >= SCHEDULE_FAILURES) return void save(ctx, stop(s));
  if (s.repeat !== 'once' && now.getTime() - Date.parse(s.nextAt!) > LATE_MS)
    return void save(ctx, { ...s, nextAt: again() });
  const at = now.toISOString();
  let next: Saved;
  try {
    const chatId = send(ctx, s);
    next = { ...s, sentIn: chatId, last: { at, chatId }, nextAt: again() };
  } catch (e) {
    const reason = e instanceof AppError ? e.message : 'The message could not be sent.';
    if (!(e instanceof AppError)) console.warn(`[ycs] schedule ${s.id}: ${(e as Error).message}`);
    const failed: Saved = { ...s, failures: s.failures + 1, last: { at, reason } };
    next =
      s.repeat === 'once' || failed.failures >= SCHEDULE_FAILURES
        ? stop(failed)
        : { ...failed, nextAt: again() };
  }
  save(ctx, next);
}

/**
 * Send what is due. Called by the server's clock once a minute, and when it starts: a message goes
 * out within a minute after its time. Returns how many schedules were looked at.
 */
export function runSchedules(ctx: Ctx): number {
  const now = iso(ctx);
  const due = docs<Saved>(
    ctx.db.all(
      'SELECT doc FROM chat_schedules WHERE next_at IS NOT NULL AND next_at <= ? ORDER BY next_at LIMIT ?',
      now,
      MOST_AT_ONCE,
    ),
  );
  for (const s of due) {
    try {
      turn(ctx, s);
    } catch (e) {
      console.warn(`[ycs] schedule ${s.id}: ${(e as Error).message}`);
    }
  }
  // One that was sent once and has its answer, or was told what came of it, is over.
  const over = docs<Saved>(
    ctx.db.all(
      `SELECT doc FROM chat_schedules WHERE next_at IS NULL
         AND json_extract(doc, '$.repeat') = 'once' AND json_extract(doc, '$.sentIn') IS NOT NULL`,
    ),
  );
  for (const s of over) {
    const { s: settled, pending } = settle(ctx, s);
    if (pending) continue;
    // One whose answer failed stays, stopped, for its person to see.
    if (settled.failures > s.failures) save(ctx, { ...settled, stopped: true, nextAt: null });
    else ctx.db.run('DELETE FROM chat_schedules WHERE id = ?', s.id);
  }
  return due.length;
}
