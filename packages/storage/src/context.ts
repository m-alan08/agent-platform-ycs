import type { ActorRef, ErrorCode, Project, StreamEventType } from '@ycs/protocol';
import { actorKey } from '@ycs/protocol';
import { accessibleProjectIds, assertActorInWorkspace } from './auth';
import type { Db } from './db';

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly status: number,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what: string, id: string) =>
  new AppError('not_found', `${what} not found: ${id}`, 404);
export const invalid = (message: string, details?: unknown) =>
  new AppError('validation_error', message, 400, details);
export const forbidden = (message: string) => new AppError('forbidden', message, 403);
export const conflict = (message: string, details?: unknown) =>
  new AppError('conflict', message, 409, details);

export type Emit = (
  type: StreamEventType,
  projectId: string | null,
  entityId: string | null,
  /** (1.19.0) Only with `chat.parts`. */
  data?: unknown,
) => void;

/** Everything a domain service needs. `now` is injectable for deterministic tests. */
export interface Ctx {
  db: Db;
  emit: Emit;
  now: () => Date;
  /** Channels are switched off: nothing is told there. */
  quiet?: boolean;
}

export const iso = (ctx: Ctx) => ctx.now().toISOString();

export function resolveProject(ctx: Ctx, slugOrId: string): Project {
  const row = ctx.db.get<{ doc: string }>(
    'SELECT doc FROM projects WHERE slug = ? OR id = ?',
    slugOrId,
    slugOrId,
  );
  const project = row ? (JSON.parse(row.doc) as Project) : null;
  const shared = accessibleProjectIds(ctx.db); // null in local mode
  // One answer for "unknown" and "not yours", in the caller's own words: it must not reveal that
  // another workspace's project exists.
  if (!project || (shared && !shared.has(project.id)))
    throw new AppError(
      'project_not_allowed',
      shared
        ? `Project "${slugOrId}" is not registered or not shared with you. Create it, or ask its owner to run: ycs share --project ${slugOrId} --with <your handle>`
        : `Project "${slugOrId}" is not registered. Projects are an explicit allowlist: create it first.`,
      404,
    );
  return project;
}

/** Verify a referenced actor exists. Returns the actor unchanged. */
export function assertActor(ctx: Ctx, actor: ActorRef): ActorRef {
  if (actor.kind === 'system') return actor;
  const table = actor.kind === 'agent' ? 'agents' : 'developers';
  if (!ctx.db.get(`SELECT 1 AS x FROM ${table} WHERE id = ?`, actor.id))
    throw notFound(actor.kind, actor.id);
  assertActorInWorkspace(ctx.db, actor.kind, actor.id); // no-op in local mode
  return actor;
}

export function parseActorKey(key: string): ActorRef {
  const [kind, id] = key.split(':');
  if (kind === 'agent' || kind === 'human') return { kind, id: id ?? '' } as ActorRef;
  if (kind === 'system') return { kind: 'system', id: 'system' };
  throw invalid(`invalid actor "${key}": expected agent:<id> or human:<id>`);
}

export { actorKey };
