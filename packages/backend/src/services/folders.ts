/**
 * (1.17.0) The working folder of a chat without a repository. Every answer leaves one, and the next one
 * starts from it, whichever AI gives it and wherever that runs. Kept per answer, because an edited
 * message goes on from the answer before it. Only workers read it; a chat shows what an AI made for
 * the person, not this.
 */
import { createHash } from 'node:crypto';
import {
  type ActorRef,
  type FolderFile,
  type Run,
  type RunBrief,
  packFolder,
  redactSecrets,
  unpackFolder,
} from '@ycs/protocol';
import {
  type Ctx,
  assertActor,
  currentPrincipal,
  forbidden,
  invalid,
  notFound,
} from '@ycs/storage';
import { askedIn, chatRecord, runsUpTo } from './chats';
import { Download, type Folder, folderAfter, maxBytes, usedBy } from './files';
import { getRunRecord, held } from './runs';

export function keepFolder(
  ctx: Ctx,
  runId: string,
  as: ActorRef,
  leaseToken: string,
  body: Uint8Array,
): { ok: true } {
  return ctx.db.tx(() => {
    assertActor(ctx, as);
    const run = held(ctx, runId, as, leaseToken);
    if (!run.chatId || run.workspace)
      throw forbidden('only an answer in a chat without a repository has a folder');
    const got = unpackFolder(body);
    if (!got || got.head.current) throw invalid('this is not a folder');
    const workspace = currentPrincipal()?.workspaceId ?? '';
    const leftBehind = [...got.head.leftBehind];
    const files: FolderFile[] = [];
    let room = maxBytes() - usedBy(ctx, workspace);
    got.head.files.forEach((f, i) => {
      const bytes = got.contents[i]!;
      if (createHash('sha256').update(bytes).digest('hex') !== f.sha256)
        throw invalid('a file did not arrive whole');
      const known = ctx.db.get(
        'SELECT 1 AS x FROM chat_folder_contents WHERE chat_id = ? AND sha256 = ?',
        run.chatId!,
        f.sha256,
      );
      if (!known) {
        if ((room -= f.size) < 0) {
          room += f.size;
          leftBehind.push(f.path.slice(0, 200));
          return;
        }
        ctx.db.run(
          'INSERT INTO chat_folder_contents (chat_id, sha256, workspace_id, size, bytes) VALUES (?, ?, ?, ?, ?)',
          run.chatId!,
          f.sha256,
          workspace,
          f.size,
          bytes,
        );
      }
      files.push(f);
    });
    const folder: Folder = {
      files,
      leftBehind: leftBehind.slice(0, 20).map((n) => redactSecrets(n).text.slice(0, 200)),
    };
    ctx.db.run(
      `INSERT INTO chat_folders (run_id, chat_id, doc) VALUES (?, ?, ?)
       ON CONFLICT(run_id) DO UPDATE SET doc = excluded.doc`,
      run.id,
      run.chatId,
      JSON.stringify(folder),
    );
    // An attempt before this one may have left something that no folder has any more.
    ctx.db.run(
      `DELETE FROM chat_folder_contents WHERE chat_id = ?1 AND sha256 NOT IN (
         SELECT json_extract(f.value, '$.sha256') FROM chat_folders c, json_each(c.doc, '$.files') f
         WHERE c.chat_id = ?1)`,
      run.chatId,
    );
    return { ok: true };
  });
}

/** The newest folder before a run, and the runs since that left it as it was. */
function folderBefore(ctx: Ctx, run: Run) {
  const c = chatRecord(ctx, run.chatId!);
  const before = runsUpTo(ctx, c, askedIn(ctx, run).messageId, run.id);
  const at = folderAfter(ctx, before);
  const since = at ? before.slice(before.indexOf(at.run)) : before;
  return { folder: at?.folder ?? { files: [], leftBehind: [] }, from: since.map((r) => r.id) };
}

/** (1.21.0) The same without the contents, for a worker that may have it already. */
export function folderHead(ctx: Ctx, run: Run): NonNullable<RunBrief['folder']> {
  const { folder, from } = folderBefore(ctx, run);
  return { ...folder, from: from.slice(-100) };
}

/** `have`: the run whose folder is on the worker's computer. When that is the newest, it stays. */
export function folderForRun(ctx: Ctx, runId: string, have: string | undefined): Download {
  const run = getRunRecord(ctx, runId);
  const p = currentPrincipal();
  // The AI whose folder it is, or the chat's owner in person. A teammate who may read the chat sees
  // what the AI handed over there, not what it left lying beside it.
  const mine = p?.kind === 'agent' ? p.agentId === run.agent.id : p?.developerId === run.ownerId;
  if (!run.chatId || (p && !mine)) throw notFound('run', runId);
  const { folder, from } = folderBefore(ctx, run);
  const current = !!have && from.includes(have);
  const contents = current
    ? []
    : folder.files.map(
        (f) =>
          ctx.db.get<{ bytes: Uint8Array }>(
            'SELECT bytes FROM chat_folder_contents WHERE chat_id = ? AND sha256 = ?',
            run.chatId!,
            f.sha256,
          )!.bytes,
      );
  const bytes = packFolder({ ...folder, ...(current ? { current } : {}) }, contents);
  return new Download(
    {
      id: 'file_folder',
      name: 'folder',
      kind: 'text',
      type: 'application/octet-stream',
      size: bytes.length,
    },
    bytes,
  );
}
