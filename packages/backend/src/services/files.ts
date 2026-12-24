/**
 * (1.15.0) Files of chats. The contents lie in a table of their own, so that no list ever reads them,
 * and in the database, so that backups and deletion cover them. A file is in one place: not sent yet
 * (its uploader's alone), or in a chat, and then exactly the chat's readers can read it. Nothing here
 * opens, runs or converts a file.
 */
import { createHash } from 'node:crypto';
import {
  type ActorRef,
  type ChatFile,
  MAX_FILES_PER_MESSAGE,
  MAX_FILE_BYTES,
  UNSENT_FILE_MS,
  cleanFileName,
  detectFile,
  freeName,
  newId,
} from '@ycs/protocol';
import {
  type Ctx,
  AppError,
  accessibleProjectIds,
  assertActor,
  currentPrincipal,
  forbidden,
  invalid,
  iso,
  notFound,
} from '@ycs/storage';

interface Row {
  id: string;
  workspace_id: string;
  project_id: string | null;
  chat_id: string | null;
  /** The message that brought it: a person's, or one between agents. */
  message_id: string | null;
  owner_id: string;
  name: string;
  kind: ChatFile['kind'];
  type: string;
  size: number;
  created_at: string;
}

const DEFAULT_MAX_BYTES = 5_000_000_000;
/** All files of one organization together. */
export const maxBytes = () => {
  const n = Number(process.env.YCS_FILES_MAX_BYTES);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_BYTES;
};

const view = (r: Row): ChatFile => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  type: r.type,
  size: r.size,
});

const usedBy = (ctx: Ctx, workspaceId: string) =>
  ctx.db.get<{ n: number }>(
    'SELECT coalesce(sum(size), 0) AS n FROM files WHERE workspace_id = ?',
    workspaceId,
  )!.n;

function insert(ctx: Ctx, r: Row) {
  ctx.db.run(
    `INSERT INTO files (id, workspace_id, project_id, chat_id, message_id, owner_id, name, kind, type, size, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    r.id,
    r.workspace_id,
    r.project_id,
    r.chat_id,
    r.message_id,
    r.owner_id,
    r.name,
    r.kind,
    r.type,
    r.size,
    r.created_at,
  );
}

export function uploadFile(ctx: Ctx, as: ActorRef, rawName: string, bytes: Buffer): ChatFile {
  assertActor(ctx, as);
  if (as.kind !== 'human') throw forbidden('only a person can attach a file');
  if (!bytes.length) throw invalid('This file is empty.');
  if (bytes.length > MAX_FILE_BYTES) throw tooLarge();
  const found = detectFile(bytes);
  if (!found)
    throw invalid(
      'This kind of file cannot be read. Send a PDF, a picture, a Word, Excel or PowerPoint file, or text.',
    );
  return ctx.db.tx(() => {
    eraseUnsent(ctx);
    const workspace = currentPrincipal()?.workspaceId ?? '';
    if (usedBy(ctx, workspace) + bytes.length > maxBytes()) throw full();
    const row: Row = {
      id: newId('file'),
      workspace_id: workspace,
      project_id: null,
      chat_id: null,
      message_id: null,
      owner_id: as.id,
      name: cleanFileName(rawName),
      ...found,
      size: bytes.length,
      created_at: iso(ctx),
    };
    insert(ctx, row);
    ctx.db.run(
      'INSERT INTO file_contents (file_id, sha256, bytes) VALUES (?, ?, ?)',
      row.id,
      createHash('sha256').update(bytes).digest('hex'),
      bytes,
    );
    return view(row);
  });
}

export const tooLarge = () =>
  new AppError('payload_too_large', 'A file can have at most 30 MB.', 413);
const full = () => new AppError('conflict', 'Storage is full. Delete chats with files first.', 409);

/** The same answer for a file that does not exist and one that the caller may not see. */
function readable(ctx: Ctx, id: string): Row {
  const r = ctx.db.get<Row>('SELECT * FROM files WHERE id = ?', id);
  const p = currentPrincipal();
  const ok =
    r &&
    (!p ||
      (r.project_id
        ? accessibleProjectIds(ctx.db)!.has(r.project_id)
        : p.kind === 'human' && r.owner_id === p.developerId && r.workspace_id === p.workspaceId));
  if (!ok) throw notFound('file', id);
  return r;
}

/** What a route returns to send a file instead of JSON. */
export class Download {
  constructor(
    readonly file: ChatFile,
    readonly bytes: Uint8Array,
  ) {}
}

export function readFile(ctx: Ctx, id: string): Download {
  const r = readable(ctx, id);
  const { bytes } = ctx.db.get<{ bytes: Uint8Array }>(
    'SELECT bytes FROM file_contents WHERE file_id = ?',
    id,
  )!;
  return new Download(view(r), bytes);
}

export function removeFile(ctx: Ctx, as: ActorRef, id: string): { ok: true } {
  assertActor(ctx, as);
  const r = readable(ctx, id);
  if (as.kind !== 'human' || r.owner_id !== as.id || r.project_id)
    throw forbidden('only a file that was not sent yet can be removed');
  ctx.db.run('DELETE FROM files WHERE id = ?', id);
  return { ok: true };
}

/** The files a person is about to send. Refuses one that is not theirs or is in a chat already. */
export function unsentFiles(ctx: Ctx, ownerId: string, ids: string[] = []): ChatFile[] {
  return [...new Set(ids)].slice(0, MAX_FILES_PER_MESSAGE).map((id) => {
    const r = readable(ctx, id);
    if (r.owner_id !== ownerId || r.project_id)
      throw invalid('One of the files is not there any more. Attach it again.');
    return view(r);
  });
}

type Place = { id: string; projectId: string };

/** In one chat every name is there once, so that an AI and a person mean the same file by it. */
const namesIn = (ctx: Ctx, chatId: string) =>
  new Set(
    ctx.db
      .all<{ name: string }>('SELECT name FROM files WHERE chat_id = ?', chatId)
      .map((r) => r.name.toLowerCase()),
  );

export function attachFiles(ctx: Ctx, chat: Place, messageId: string, files: ChatFile[]) {
  if (!files.length) return;
  const taken = namesIn(ctx, chat.id);
  for (const f of files)
    ctx.db.run(
      'UPDATE files SET project_id = ?, chat_id = ?, message_id = ?, name = ? WHERE id = ?',
      chat.projectId,
      chat.id,
      messageId,
      freeName(f.name, taken),
      f.id,
    );
}

/** Every chat keeps its own copy, so that deleting one leaves the other whole. */
export function copyFiles(ctx: Ctx, fromChatId: string, ids: string[], to: Place, message: string) {
  const taken = namesIn(ctx, to.id);
  for (const id of new Set(ids)) {
    const r = ctx.db.get<Row>('SELECT * FROM files WHERE id = ? AND chat_id = ?', id, fromChatId);
    if (!r || usedBy(ctx, r.workspace_id) + r.size > maxBytes()) continue;
    const copy: Row = {
      ...r,
      id: newId('file'),
      project_id: to.projectId,
      chat_id: to.id,
      message_id: message,
      name: freeName(r.name, taken),
      created_at: iso(ctx),
    };
    insert(ctx, copy);
    ctx.db.run(
      'INSERT INTO file_contents (file_id, sha256, bytes) SELECT ?, sha256, bytes FROM file_contents WHERE file_id = ?',
      copy.id,
      id,
    );
  }
}

/** The files of messages, by message. */
export function filesByMessage(ctx: Ctx, messageIds: string[]): Map<string, ChatFile[]> {
  const out = new Map<string, ChatFile[]>();
  for (const r of ctx.db.all<Row>(
    'SELECT * FROM files WHERE message_id IN (SELECT value FROM json_each(?)) ORDER BY rowid',
    JSON.stringify(messageIds),
  ))
    out.set(r.message_id!, [...(out.get(r.message_id!) ?? []), view(r)]);
  return out;
}

export const hasFiles = (ctx: Ctx, chatId: string) =>
  !!ctx.db.get('SELECT 1 AS x FROM files WHERE chat_id = ? LIMIT 1', chatId);

export function eraseUnsent(ctx: Ctx): number {
  return Number(
    ctx.db.run(
      'DELETE FROM files WHERE project_id IS NULL AND created_at < ?',
      new Date(ctx.now().getTime() - UNSENT_FILE_MS).toISOString(),
    ).changes,
  );
}

// --- what an agent's worker can do, as it said when it last asked for work

export function keepAbilities(ctx: Ctx, agentId: string, can: string[] = []) {
  const text = JSON.stringify([...new Set(can)].sort());
  ctx.db.run(
    `INSERT INTO agent_abilities (agent_id, can) VALUES (?, ?)
     ON CONFLICT(agent_id) DO UPDATE SET can = excluded.can WHERE can != excluded.can`,
    agentId,
    text,
  );
}

/** Its worker asked for work without naming this. One that never asked is not known to lack it. */
export function lacks(ctx: Ctx, agentId: string, ability: string): boolean {
  const r = ctx.db.get<{ can: string }>(
    'SELECT can FROM agent_abilities WHERE agent_id = ?',
    agentId,
  );
  return !!r && !(JSON.parse(r.can) as string[]).includes(ability);
}
