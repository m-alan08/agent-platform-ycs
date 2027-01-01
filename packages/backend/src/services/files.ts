/**
 * (1.15.0) Files of chats. The contents lie in a table of their own, so that no list ever reads them,
 * and in the database, so that backups and deletion cover them. A file is in one place: not sent yet
 * (its uploader's alone), or in a chat or a project, and then exactly those who can read that can read it. Nothing here
 * opens, runs or converts a file.
 */
import { guestRight } from './shared-store';
import { createHash } from 'node:crypto';
import {
  type ActorRef,
  type ChatFile,
  type FileUsage,
  type FolderHead,
  MAX_FILES_PER_MESSAGE,
  MAX_FILE_BYTES,
  MAX_MADE_FILES,
  MAX_PROJECT_FILE_BYTES,
  type Run,
  UNSENT_FILE_MS,
  cleanFileName,
  detectFile,
  detectMade,
  freeName,
  newId,
} from '@ycs/protocol';
import {
  type Ctx,
  AppError,
  accessibleProjectIds,
  readsChatsOf,
  assertActor,
  currentPrincipal,
  doc,
  forbidden,
  invalid,
  iso,
  notFound,
  resolveProject,
} from '@ycs/storage';

interface Row {
  id: string;
  workspace_id: string;
  project_id: string | null;
  chat_id: string | null;
  /** What brought it: a person's message, one between agents, or the run that made it. */
  message_id: string | null;
  owner_id: string;
  name: string;
  kind: ChatFile['kind'];
  type: string;
  size: number;
  created_at: string;
  /** The chat it was in is deleted: for the founder only, until it is erased. */
  deleted_chat_id?: string | null;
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

/** For what names it. Whoever sees that may see its name. */
export function fileOf(ctx: Ctx, id: string): ChatFile | undefined {
  const r = ctx.db.get<Row>('SELECT * FROM files WHERE id = ?', id);
  return r && view(r);
}

export const usedBy = (ctx: Ctx, workspaceId: string) =>
  ctx.db.get<{ n: number }>(
    `SELECT (SELECT coalesce(sum(size), 0) FROM files WHERE workspace_id = ?1)
       + (SELECT coalesce(sum(size), 0) FROM chat_folder_contents WHERE workspace_id = ?1) AS n`,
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

/** Checks the contents and keeps them in one place: a person's unsent files, or a chat. */
function keep(
  ctx: Ctx,
  rawName: string,
  bytes: Buffer,
  place: Partial<Row> & { owner_id: string },
) {
  if (!bytes.length) throw invalid('This file is empty.');
  if (bytes.length > MAX_FILE_BYTES) throw tooLarge();
  const found = place.message_id ? detectMade(bytes, rawName) : detectFile(bytes);
  if (!found)
    throw invalid(
      place.message_id
        ? 'This kind of file cannot be shown.'
        : 'This kind of file cannot be read. Send a PDF, a picture, a Word, Excel or PowerPoint file, or text.',
    );
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return ctx.db.tx(() => {
    eraseUnsent(ctx);
    const workspace = currentPrincipal()?.workspaceId ?? '';
    const name = cleanFileName(rawName);
    if (place.message_id) {
      const made = ctx.db.all<Row & { sha256: string }>(
        `SELECT f.*, c.sha256 FROM files f JOIN file_contents c ON c.file_id = f.id
         WHERE f.message_id = ?`,
        place.message_id,
      );
      // Its worker was not sure that this one had arrived.
      const same = made.find((r) => r.sha256 === sha256);
      if (same) return view(same);
      if (made.length >= MAX_MADE_FILES)
        throw new AppError('conflict', `An answer can have ${MAX_MADE_FILES} files.`, 409);
    }
    if (usedBy(ctx, workspace) + bytes.length > maxBytes()) throw full();
    const ofProject = place.project_id && !place.chat_id ? place.project_id : null;
    if (ofProject && sizeOf(projectFiles(ctx, ofProject)) + bytes.length > MAX_PROJECT_FILE_BYTES)
      throw new AppError('conflict', 'The files of a project can have 200 MB together.', 409);
    const row: Row = {
      id: newId('file'),
      workspace_id: workspace,
      project_id: null,
      chat_id: null,
      message_id: null,
      ...place,
      name: place.chat_id
        ? freeName(name, namesIn(ctx, place.chat_id))
        : ofProject
          ? freeName(name, new Set(projectFiles(ctx, ofProject).map((x) => x.name.toLowerCase())))
          : name,
      ...found,
      size: bytes.length,
      created_at: iso(ctx),
    };
    insert(ctx, row);
    ctx.db.run(
      'INSERT INTO file_contents (file_id, sha256, bytes) VALUES (?, ?, ?)',
      row.id,
      sha256,
      bytes,
    );
    return view(row);
  });
}

export function uploadFile(ctx: Ctx, as: ActorRef, name: string, bytes: Buffer): ChatFile {
  assertActor(ctx, as);
  if (as.kind !== 'human') throw forbidden('only a person can attach a file');
  return keep(ctx, name, bytes, { owner_id: as.id });
}

const OF_PROJECT = 'project_id = ? AND chat_id IS NULL AND deleted_chat_id IS NULL';
const sizeOf = (files: ChatFile[]) => files.reduce((n, x) => n + x.size, 0);

/** The files that every chat of a project has. Oldest first. */
export const projectFiles = (ctx: Ctx, projectId: string): Array<ChatFile & { at: string }> =>
  ctx.db
    .all<Row>(`SELECT * FROM files WHERE ${OF_PROJECT} ORDER BY created_at, rowid`, projectId)
    .map((r) => ({ ...view(r), at: r.created_at }));

export function addProjectFile(
  ctx: Ctx,
  project: string,
  as: ActorRef,
  name: string,
  bytes: Buffer,
): ChatFile {
  assertActor(ctx, as);
  if (as.kind !== 'human') throw forbidden('only a person can add a file');
  return keep(ctx, name, bytes, { project_id: resolveProject(ctx, project).id, owner_id: as.id });
}

/** What an AI made for the person. It stands under the answer of that run. */
export function keepMadeFile(
  ctx: Ctx,
  run: Run,
  chat: Place & { ownerId: string },
  name: string,
  bytes: Buffer,
  /** Only named in the answer: when an AI made the same one before, in this chat, it is that one. */
  named = false,
): ChatFile {
  const before =
    named &&
    ctx.db.get<Row>(
      `SELECT f.* FROM files f JOIN file_contents c ON c.file_id = f.id
       WHERE f.chat_id = ? AND f.message_id IN (SELECT id FROM runs) AND c.sha256 = ?
       ORDER BY f.created_at DESC, f.rowid DESC`,
      chat.id,
      createHash('sha256').update(bytes).digest('hex'),
    );
  if (before) return view(before);
  return keep(ctx, name, bytes, {
    project_id: chat.projectId,
    chat_id: chat.id,
    message_id: run.id,
    owner_id: chat.ownerId,
  });
}

/** The owner of the organization in person. Without sign-in the server cannot tell people apart. */
export function isFounder(): boolean {
  const p = currentPrincipal();
  return !p || (p.kind === 'human' && p.role === 'owner');
}

/** For the owner of the organization, and on a server without sign-in for everyone. */
export function fileUsage(ctx: Ctx): FileUsage {
  if (!isFounder()) throw forbidden('only the owner can read this');
  return { used: usedBy(ctx, currentPrincipal()?.workspaceId ?? ''), max: maxBytes() };
}

export const tooLarge = () =>
  new AppError('payload_too_large', 'A file can have at most 30 MB.', 413);
const full = () =>
  new AppError('conflict', 'Storage is full. The founder can free some in Settings.', 409);

/** (1.26.0) A file in a chat is as private as the chat. */
const readsChat = (ctx: Ctx, chatId: string) => {
  const c = ctx.db.get<{ id: string; projectId: string; ownerId: string }>(
    'SELECT id, project_id AS projectId, owner_id AS ownerId FROM chats WHERE id = ?',
    chatId,
  );
  // Also the teammate whom its owner let in: a chat is shown with its files.
  return !!c && (readsChatsOf(c.ownerId) || !!guestRight(ctx, c));
};

/** The same answer for a file that does not exist and one that the caller may not see. */
function readable(ctx: Ctx, id: string): Row {
  const r = ctx.db.get<Row>('SELECT * FROM files WHERE id = ?', id);
  const p = currentPrincipal();
  const ok =
    r &&
    (!p ||
      (r.deleted_chat_id
        ? isFounder() && accessibleProjectIds(ctx.db)!.has(r.project_id!)
        : r.project_id
          ? accessibleProjectIds(ctx.db)!.has(r.project_id) &&
            (!r.chat_id || r.owner_id === p.developerId || readsChat(ctx, r.chat_id))
          : p.kind === 'human' &&
            r.owner_id === p.developerId &&
            r.workspace_id === p.workspaceId));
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
  const ofProject = r.project_id && !r.chat_id && !r.deleted_chat_id;
  if (as.kind !== 'human' || (!ofProject && (r.owner_id !== as.id || r.project_id)))
    throw forbidden('only a file of a project, or one that was not sent yet, can be removed');
  ctx.db.run('DELETE FROM files WHERE id = ?', id);
  return { ok: true };
}

/** Those of them that are still there. */
export const filesNamed = (ctx: Ctx, ids: string[]): ChatFile[] =>
  ids.flatMap((id) => {
    const r = ctx.db.get<Row>('SELECT * FROM files WHERE id = ?', id);
    return r ? [view(r)] : [];
  });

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

/** The files of a chat, by the message or the run that brought them. */
export function filesByMessage(
  ctx: Ctx,
  chatId: string,
  /** What was sent from it to another chat. */
  sent: string[],
): Map<string, ChatFile[]> {
  const out = new Map<string, ChatFile[]>();
  for (const r of ctx.db.all<Row>(
    `SELECT * FROM files WHERE chat_id = ?1
     UNION ALL SELECT * FROM files WHERE chat_id != ?1 AND message_id IN (SELECT value FROM json_each(?2))`,
    chatId,
    JSON.stringify(sent),
  ))
    out.set(r.message_id!, [...(out.get(r.message_id!) ?? []), view(r)]);
  return out;
}

/** Its chat is deleted: only the founder's copy has them now. */
export const keepForFounder = (ctx: Ctx, chatId: string) =>
  ctx.db.run('UPDATE files SET chat_id = NULL, deleted_chat_id = ?1 WHERE chat_id = ?1', chatId);

/** Its own, or those of its project. */
export const hasFiles = (ctx: Ctx, chat: { id: string; projectId: string }) =>
  !!ctx.db.get(
    `SELECT 1 AS x FROM files WHERE chat_id = ? UNION ALL SELECT 1 FROM files WHERE ${OF_PROJECT} LIMIT 1`,
    chat.id,
    chat.projectId,
  );

export function eraseUnsent(ctx: Ctx): number {
  return Number(
    ctx.db.run(
      `DELETE FROM files WHERE project_id IS NULL AND created_at < ? AND id NOT IN
         (SELECT f.value FROM chat_next, json_each(chat_next.doc, '$.fileIds') f)`,
      new Date(ctx.now().getTime() - UNSENT_FILE_MS).toISOString(),
    ).changes,
  );
}

// --- the working folder of a chat without a repository (see folders.ts)

export type Folder = Pick<FolderHead, 'files' | 'leftBehind'>;

/** The folder that the newest of these runs left, and that run. An answer that changed nothing left none. */
export function folderAfter(ctx: Ctx, runs: Run[]): { run: Run; folder: Folder } | undefined {
  for (const run of runs.toReversed()) {
    const folder = doc<Folder>(ctx.db.get('SELECT doc FROM chat_folders WHERE run_id = ?', run.id));
    if (folder) return { run, folder };
  }
  return undefined;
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

function abilitiesOf(ctx: Ctx, agentId: string): string[] | null {
  const r = ctx.db.get<{ can: string }>(
    'SELECT can FROM agent_abilities WHERE agent_id = ?',
    agentId,
  );
  return r ? (JSON.parse(r.can) as string[]) : null;
}

/** Its worker asked for work without naming this. One that never asked is not known to lack it. */
export const lacks = (ctx: Ctx, agentId: string, ability: string) =>
  abilitiesOf(ctx, agentId)?.includes(ability) === false;

export const has = (ctx: Ctx, agentId: string, ability: string) =>
  !!abilitiesOf(ctx, agentId)?.includes(ability);
