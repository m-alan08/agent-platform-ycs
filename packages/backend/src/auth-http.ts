/**
 * HTTP-side enforcement for shared servers (auth required). Pure helpers used by app.ts; the
 * domain-level checks (project access, workspace membership) live in @ycs/storage/auth.
 */
import { randomBytes } from 'node:crypto';
import { type IdKind, ID_PREFIX } from '@ycs/protocol';
import type { Db, Principal } from '@ycs/storage';
import {
  accessibleProjectIds,
  readsChatsOf,
  agentInWorkspace,
  AppError,
  forbidden,
  notFound,
} from '@ycs/storage';

export const actorOf = (p: Principal) =>
  p.kind === 'agent'
    ? { kind: 'agent' as const, id: p.agentId! }
    : { kind: 'human' as const, id: p.developerId };

/** Every `as` (body object or query "kind:id") must be the authenticated principal. */
export function bindActor(p: Principal, body: unknown, query: Record<string, string>): void {
  const me = actorOf(p);
  const check = (kind: string | undefined, id: string | undefined, where: string) => {
    if (kind === undefined && id === undefined) return;
    if (kind !== me.kind || id !== me.id) {
      throw forbidden(`${where} must be the authenticated ${me.kind} (${me.kind}:${me.id})`);
    }
  };
  if (body && typeof body === 'object' && 'as' in body) {
    const as = (body as { as?: { kind?: string; id?: string } }).as;
    check(as?.kind ?? '', as?.id ?? '', '"as"');
  }
  if (query.as) {
    const [k, i] = query.as.split(':');
    check(k, i, 'query "as"');
  }
}

/** Inbox: an agent reads its own; a human reads their own, or peeks at one of their agents. */
export function guardInbox(db: Db, p: Principal, query: Record<string, string>): void {
  if (!query.recipient) return;
  const [kind, id] = query.recipient.split(':');
  const me = actorOf(p);
  if (kind === me.kind && id === me.id) return;
  const peek = query.peek === 'true' || query.peek === '1';
  if (p.kind === 'human' && kind === 'agent' && peek) {
    const own = db.get<{ developer_id: string }>(
      'SELECT developer_id FROM agents WHERE id = ?',
      id ?? '',
    );
    if (own?.developer_id === p.developerId && agentInWorkspace(db, id!, p.workspaceId)) return;
  }
  throw forbidden('you can only read your own inbox (humans may peek at their own agents)');
}

const ENTITY_TABLE: Record<string, string> = {
  taskId: 'tasks',
  messageId: 'messages',
  reviewId: 'reviews',
  runId: 'runs',
  objectiveId: 'objectives',
  chatId: 'chats',
  questionId: 'agent_questions',
  conversationId: 'conversations',
};

/** The chat that a path parameter names, or belongs to, and its owner. */
const CHAT_OWNER: Record<string, string> = {
  chatId: 'SELECT id, owner_id FROM chats WHERE id = ?',
  taskId: 'SELECT id, owner_id FROM chats WHERE task_id = ?',
  // An answer for a teammate's AI has the chat it knows about in it, and that is nobody else's either.
  // So has the run in which another AI of the chat's person reads its changes.
  runId: `SELECT c.id, c.owner_id FROM runs r JOIN chats c
           ON c.id = coalesce(json_extract(r.doc, '$.chatId'), json_extract(r.doc, '$.question.chatId'),
             (SELECT chat_id FROM chat_reviews
               WHERE review_id = json_extract(r.doc, '$.workspace.reviewRequestId')))
           WHERE r.id = ?`,
  // What was read of a chat's changes quotes the chat.
  reviewId: `SELECT c.id, c.owner_id FROM chat_reviews v JOIN chats c ON c.id = v.chat_id
              WHERE v.review_id = ?`,
};

/**
 * The one teammate whom a chat's owner let into it, in person and never one of their AIs, on a route
 * that says it is for them: `guest` is what the route needs. Still in the project: checked before.
 */
function letInto(db: Db, p: Principal, chatId: string, guest: 'read' | 'write' | undefined) {
  if (!guest || p.kind !== 'human') return false;
  const g = db.get<{ can_write: number }>(
    'SELECT can_write FROM chat_guests WHERE chat_id = ? AND developer_id = ?',
    chatId,
    p.developerId,
  );
  return !!g && (guest === 'read' || !!g.can_write);
}

/** Check every path parameter that names a protected entity before the handler runs. */
export function guardParams(
  db: Db,
  p: Principal,
  params: Record<string, string>,
  /** The route is also for a teammate whom a chat's owner let in. */
  guest?: 'read' | 'write',
): void {
  for (const [key, value] of Object.entries(params)) {
    const table = ENTITY_TABLE[key];
    if (table) {
      const row = db.get<{ project_id: string }>(
        `SELECT project_id FROM ${table} WHERE id = ?`,
        value,
      );
      const ids = accessibleProjectIds(db, p)!;
      if (!row || !ids.has(row.project_id)) throw notFound(key.replace(/Id$/, ''), value);
      // A chat, and the task and runs under it, are its owner's and the founder's (1.26.0).
      const owner =
        CHAT_OWNER[key] && db.get<{ id: string; owner_id: string }>(CHAT_OWNER[key]!, value);
      if (owner && !readsChatsOf(owner.owner_id, p) && !letInto(db, p, owner.id, guest))
        throw notFound(key.replace(/Id$/, ''), value);
    } else if (key === 'agentId') {
      if (!agentInWorkspace(db, value, p.workspaceId)) throw notFound('agent', value);
    } else if (key === 'ownAiId') {
      // The caller's own, in any of their organizations.
      const row = db.get<{ developer_id: string }>(
        'SELECT developer_id FROM agents WHERE id = ?',
        value,
      );
      if (!row || row.developer_id !== p.developerId) throw notFound('AI', value);
    } else if (key === 'sessionId') {
      const row = db.get<{ agent_id: string; developer_id: string; project_id: string }>(
        'SELECT s.agent_id, s.project_id, a.developer_id FROM sessions s JOIN agents a ON a.id = s.agent_id WHERE s.id = ?',
        value,
      );
      const owns =
        row &&
        (p.kind === 'agent' ? row.agent_id === p.agentId : row.developer_id === p.developerId);
      // Owning the agent is not enough: a credential may be scoped to another of its projects.
      if (!owns || !accessibleProjectIds(db, p)!.has(row.project_id))
        throw notFound('session', value);
    }
  }
}

/** Tables of records that belong to one project, by the kind of their id. */
const PROJECT_RECORDS: Partial<Record<IdKind, string>> = {
  task: 'tasks',
  message: 'messages',
  conversation: 'conversations',
  review: 'reviews',
  handoff: 'handoffs',
  evidence: 'evidence',
  decision: 'decisions',
  event: 'events',
  session: 'sessions',
  claim: 'work_claims',
  run: 'runs',
  objective: 'objectives',
  chat: 'chats',
  question: 'agent_questions',
};
const RECORD_BY_PREFIX = new Map(
  Object.entries(PROJECT_RECORDS).map(([kind, table]) => [
    ID_PREFIX[kind as IdKind] as string,
    { kind, table },
  ]),
);
const RECORD_ID = /^([a-z]{3})_[0-9A-HJKMNP-TV-Z]{26}$/;

/** In what an AI returns: messages and questions to the AIs of other chats. */
const ADDRESSED = ['teamMessages', 'questions'];

/**
 * Every record a request body names, at any depth, must be in a project the caller can access.
 * Handlers commit before the response is pruned, so this has to run first. Unknown ids are left
 * to the handler; an inaccessible one gives the same error as an unknown one.
 *
 * `ofRun`: whom an AI's answer is addressed to is left to the handler as well, which ignores what the
 * AI cannot reach. The answer itself must not be lost for it.
 */
export function guardReferences(db: Db, p: Principal, body: unknown, ofRun = false): void {
  let ids: Set<string> | undefined;
  const visit = (v: unknown): void => {
    if (typeof v === 'string') {
      const record = RECORD_BY_PREFIX.get(RECORD_ID.exec(v)?.[1] ?? '');
      if (!record) return;
      const row = db.get<{ project_id: string }>(
        `SELECT project_id FROM ${record.table} WHERE id = ?`,
        v,
      );
      if (row && !(ids ??= accessibleProjectIds(db, p)!).has(row.project_id))
        throw notFound(record.kind, v);
      // What was read of a chat's changes is the chat's own, wherever a request names it.
      if (row && record.kind === 'review') {
        const owner = db.get<{ owner_id: string }>(CHAT_OWNER.reviewId!, v);
        if (owner && !readsChatsOf(owner.owner_id, p)) throw notFound(record.kind, v);
      }
    } else if (Array.isArray(v)) v.forEach(visit);
    // The bytes of a file name no record, and there are millions of them.
    else if (v && typeof v === 'object' && !(v instanceof Uint8Array))
      for (const [k, x] of Object.entries(v))
        if (ofRun && ADDRESSED.includes(k) && Array.isArray(x))
          visit(x.map((m: object) => ({ ...m, chatId: undefined })));
        else visit(x);
  };
  visit(body);
}

/** Activity events name sessions in the body; each must belong to the caller. */
export function guardEventSessions(db: Db, p: Principal, body: unknown): void {
  const events = (body as { events?: Array<{ sessionId?: string }> })?.events;
  if (!Array.isArray(events)) return;
  for (const s of new Set(events.map((e) => e.sessionId ?? '')))
    guardParams(db, p, { sessionId: s });
}

/**
 * Defense in depth: remove anything belonging to a project the caller cannot access, or to a
 * developer or agent outside the caller's workspace, from any response, at any depth.
 */
export function sanitize(db: Db, p: Principal, data: unknown): unknown {
  const projects = accessibleProjectIds(db, p)!;
  const members = new Set(
    db
      .all<{ developer_id: string }>(
        'SELECT developer_id FROM workspace_members WHERE workspace_id = ?',
        p.workspaceId,
      )
      .map((r) => r.developer_id),
  );
  // One person's agents in two workspaces are strangers to each other (1.11.0).
  const agents = new Map<string, boolean>();
  const foreignAgent = (id: string) => {
    let here = agents.get(id);
    if (here === undefined) agents.set(id, (here = agentInWorkspace(db, id, p.workspaceId)));
    return !here;
  };
  const DROP = Symbol('drop');
  const visit = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(visit).filter((x) => x !== DROP);
    if (!v || typeof v !== 'object') return v;
    const o = v as Record<string, unknown>;
    if (typeof o.projectId === 'string' && !projects.has(o.projectId)) return DROP;
    if (typeof o.developerId === 'string' && !members.has(o.developerId)) return DROP;
    if (typeof o.agentKey === 'string' && typeof o.id === 'string' && foreignAgent(o.id))
      return DROP;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(o)) {
      const y = visit(x);
      out[k] = y === DROP ? null : y;
    }
    return out;
  };
  const result = visit(data);
  if (result === DROP) throw new AppError('not_found', 'not found', 404);
  return result;
}

/** Brute-force damping: too many failed credentials from one address → 429 for a while. */
export class FailureLimiter {
  private readonly hits = new Map<string, { n: number; until: number }>();
  private sweepAt = 0;
  constructor(
    private readonly max = 20,
    private readonly windowMs = 10 * 60_000,
  ) {}
  blocked(ip: string, now = Date.now()) {
    const h = this.hits.get(ip);
    return !!h && h.until > now && h.n >= this.max;
  }
  fail(ip: string, now = Date.now()) {
    const h = this.hits.get(ip);
    if (h && h.until > now) return void h.n++;
    // At most one sweep per window: addresses are not kept forever.
    if (now >= this.sweepAt) {
      for (const [k, x] of this.hits) if (x.until <= now) this.hits.delete(k);
      this.sweepAt = now + this.windowMs;
    }
    this.hits.set(ip, { n: 1, until: now + this.windowMs });
  }
  get size() {
    return this.hits.size;
  }
}

/** Single-use, short-lived tickets so EventSource (which cannot send headers) never carries a token. */
export class StreamTickets {
  private readonly tickets = new Map<string, { p: Principal; exp: number }>();
  issue(p: Principal, now = Date.now()) {
    for (const [k, t] of this.tickets) if (t.exp < now) this.tickets.delete(k);
    const ticket = randomBytes(24).toString('base64url');
    this.tickets.set(ticket, { p, exp: now + 60_000 });
    return { ticket, expiresInSeconds: 60 };
  }
  redeem(ticket: string | undefined, now = Date.now()): Principal | undefined {
    if (!ticket) return undefined;
    const t = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    return t && t.exp >= now ? t.p : undefined;
  }
}
