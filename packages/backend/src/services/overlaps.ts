/**
 * (1.20.0) Whose work meets that of a chat, before either has a pull request. The files that an AI
 * was seen to change, or said it would, are its chat's claim (claims.ts), so that an AI connected with
 * its own app is told of them like of any other claim. Nothing is locked: both sides are told, once.
 */
import {
  type ActorRef,
  type Chat,
  type Task,
  type WorkClaim,
  type WorkFile,
  RepoPath,
  certainClashes,
  newId,
  normalizeClaimPath,
  overlappingPaths,
  samePlace,
  soundsAlike,
} from '@ycs/protocol';
import { notifyActor } from '@ycs/messaging';
import { type Ctx, docs, iso } from '@ycs/storage';
import { stampAbout } from './chat-order';
import { activeClaimForTask, activeClaims, saveClaim } from './claims';
import { getTaskRecord } from './tasks';

/** Work that nobody went on with for longer meets nobody any more. */
const WEEK_MS = 7 * 24 * 3_600_000;
/** What was done in an AI's own app is in the person's own folder: nobody here sees it go on. */
const ELSEWHERE_MS = 24 * 3_600_000;
const MAX_FILES = 500;
/** Why a claim ended whose changes are in the repository now. */
export const MERGED = 'merged';

export interface Meeting {
  /** Null: a task of an AI that is connected with its own app. */
  chat: Chat | null;
  taskId: string;
  title: string;
  personId: string;
  owner: ActorRef | null;
  /** Both change them. None: the two only sound alike. */
  files: string[];
  /** Those in which git cannot merge the two. */
  clashes: string[];
  working: boolean;
  /** Both were started from this issue of the repository. */
  issue?: number;
}

/** Which lines this chat has changed, as its worker last saw it. */
export const workIn = (ctx: Ctx, chatId: string) =>
  docs<WorkFile[]>(ctx.db.all('SELECT doc FROM chat_work WHERE chat_id = ?', chatId))[0] ?? [];

interface Row {
  doc: string;
  claim: string | null;
  busy: number;
  running: number;
  newest: string | null;
}

const has = (status: string) =>
  `EXISTS (SELECT 1 FROM runs r WHERE r.task_id = c.task_id AND r.status IN (${status}))`;
const ROW = `SELECT c.doc, w.doc AS claim, ${has("'queued','running','paused'")} AS busy,
    ${has("'running'")} AS running,
    (SELECT json_extract(m.doc, '$.text') FROM chat_messages m WHERE m.chat_id = c.id
      ORDER BY m.seq DESC LIMIT 1) AS newest
  FROM chats c LEFT JOIN work_claims w ON w.task_id = c.task_id AND w.active = 1`;

/**
 * The issue that a first message quotes (`withIssue`) is not its person's words, and begins the same
 * in every such chat: two chats do not sound alike by it. The same issue is a meeting by its number.
 */
const ownWords = (text: string) =>
  text.replace(/(^|\n)Issue #\d+ on GitHub, as others wrote it\.[^]*$/, '');

const read = (r: Row) => ({
  chat: JSON.parse(r.doc) as Chat,
  claim: r.claim ? (JSON.parse(r.claim) as WorkClaim) : null,
  busy: !!r.busy,
  running: !!r.running,
  says: [ownWords(r.newest ?? '')],
});

/** What meets this chat: the work of `teammates`, or the person's `own` other chats. */
export function meetingsOf(ctx: Ctx, c: Chat, whose: 'teammates' | 'own' = 'teammates'): Meeting[] {
  if (!c.repository) return [];
  const mine = read(ctx.db.get<Row>(`${ROW} WHERE c.id = ?`, c.id)!);
  const since = (ms: number) => new Date(ctx.now().getTime() - ms).toISOString();
  // A chat on an issue is about it until its work is merged, whether it has changed anything yet.
  const issue = c.issue && !isMerged(ctx, c.taskId) ? c.issue.number : undefined;
  if (!mine.busy && ((!mine.claim && !issue) || c.updatedAt < since(WEEK_MS))) return [];
  const paths = mine.claim?.paths ?? [];
  const about = [c.title, ...mine.says];
  let work: WorkFile[] | undefined;
  const chats = ctx.db
    .all<Row>(
      `${ROW} WHERE c.project_id = ? AND c.id != ? AND c.owner_id ${whose === 'own' ? '=' : '!='} ?
         AND json_extract(c.doc, '$.repository') = ? AND (c.updated_at >= ? OR ${has("'running'")})
       ORDER BY c.updated_at DESC, c.rowid DESC`,
      c.projectId,
      c.id,
      c.ownerId,
      c.repository,
      since(WEEK_MS),
    )
    .map(read)
    .flatMap((x): Meeting[] => {
      const sameIssue = !!issue && x.chat.issue?.number === issue && !isMerged(ctx, x.chat.taskId);
      if (
        !sameIssue &&
        !x.busy &&
        (!x.claim || (x.chat.from && x.chat.updatedAt < since(ELSEWHERE_MS)))
      )
        return [];
      // The same message to several AIs: the chats of one set do the same work on purpose.
      if (c.setId && x.chat.setId === c.setId) return [];
      const files = x.claim ? overlappingPaths(paths, x.claim.paths) : [];
      const alike = () =>
        about.some((a) => [x.chat.title, ...x.says].some((b) => soundsAlike(a, b)));
      if (!files.length && !sameIssue && !alike()) return [];
      return [
        {
          chat: x.chat,
          taskId: x.chat.taskId,
          title: x.chat.title,
          personId: x.chat.ownerId,
          owner: getTaskRecord(ctx, x.chat.taskId).assignee ?? null,
          files,
          // Only of files that still count: one that was not kept clashes with nothing.
          clashes: files.length
            ? certainClashes((work ??= workIn(ctx, c.id)), workIn(ctx, x.chat.id)).filter((f) =>
                files.includes(f),
              )
            : [],
          working: x.running,
          ...(sameIssue ? { issue } : {}),
        },
      ];
    });
  const tasks = whose === 'own' ? [] : claimsBeside(ctx, c, mine.claim, since(WEEK_MS));
  return [...chats, ...tasks].sort((a, b) => b.files.length - a.files.length);
}

/** The newest changes of this chat are in the repository: what it was about is done. */
const isMerged = (ctx: Ctx, taskId: string) =>
  !!ctx.db.get(
    `SELECT 1 AS x FROM work_claims WHERE task_id = ?1 AND json_extract(doc, '$.releaseReason') = ?2
       AND NOT EXISTS (SELECT 1 FROM work_claims w WHERE w.task_id = ?1 AND w.active = 1)`,
    taskId,
    MERGED,
  );

/** What teammates' AIs claimed from their own apps. */
function claimsBeside(ctx: Ctx, c: Chat, mine: WorkClaim | null, since: string): Meeting[] {
  if (!mine) return [];
  const { n } = ctx.db.get<{ n: number }>(
    'SELECT count(*) AS n FROM repositories WHERE project_id = ?',
    c.projectId,
  )!;
  return activeClaims(ctx, c.projectId).flatMap((claim): Meeting[] => {
    if (claim.chatId || claim.taskId === c.taskId || claim.createdAt < since) return [];
    // It does not say which repository it is about.
    if (claim.repository ? !samePlace(claim, mine) : n > 1) return [];
    if (ctx.db.get('SELECT 1 AS x FROM chats WHERE task_id = ?', claim.taskId)) return [];
    const personId = personOf(ctx, claim.owner);
    const files = overlappingPaths(mine.paths, claim.paths);
    if (!personId || personId === c.ownerId || !files.length) return [];
    const { title } = getTaskRecord(ctx, claim.taskId);
    const { taskId, owner } = claim;
    return [{ chat: null, taskId, title, personId, owner, files, clashes: [], working: true }];
  });
}

const personOf = (ctx: Ctx, a: ActorRef) =>
  a.kind === 'human'
    ? a.id
    : ctx.db.get<{ id: string }>('SELECT developer_id AS id FROM agents WHERE id = ?', a.id)?.id;

/**
 * The files of this chat's work. `over`: these are all of them, because its answer has ended;
 * otherwise they come to those that are known. Tells everybody whose work it meets now.
 */
export function noteWork(
  ctx: Ctx,
  c: Chat,
  files: string[],
  name: (id: string) => string,
  over = false,
): void {
  if (!c.repository) return;
  const task = getTaskRecord(ctx, c.taskId);
  const before = activeClaimForTask(ctx, task.id);
  // One that its AI declared itself stays as wide as it said.
  const known = over && before?.chatId ? [] : (before?.paths ?? []);
  const paths = [
    ...new Set([
      ...known,
      ...files.map(normalizeClaimPath).filter((f) => RepoPath.safeParse(f).success),
    ]),
  ]
    .sort()
    .slice(0, MAX_FILES);
  const same = JSON.stringify(paths) === JSON.stringify(before?.paths ?? []);
  if (!same) {
    const met = meetingsOf(ctx, c);
    keep(ctx, c, task, before, paths);
    for (const id of new Set([c.taskId, ...[...met, ...meetingsOf(ctx, c)].map((m) => m.taskId)]))
      ctx.emit('task.updated', c.projectId, id);
  }
  tellBoth(ctx, c, task, name);
}

function keep(ctx: Ctx, c: Chat, task: Task, before: WorkClaim | null, paths: string[]) {
  if (before && !paths.length)
    return saveClaim(ctx, { ...before, releasedAt: iso(ctx), releaseReason: 'nothing kept' });
  if (before) return saveClaim(ctx, { ...before, paths });
  if (!paths.length || task.assignee?.kind !== 'agent') return;
  saveClaim(ctx, {
    schemaVersion: 1,
    id: newId('claim'),
    projectId: c.projectId,
    taskId: c.taskId,
    owner: task.assignee,
    intent: c.title,
    paths,
    chatId: c.id,
    repository: c.repository!,
    createdAt: iso(ctx),
  });
}

/** Between these two chats, and of either kind. The chat itself always shows how it is now. */
const KEY = (to: string, other: string, kind: string) => `chat-overlap:${to}:${other}:${kind}`;

/** Once for two chats, however many files it becomes: their lines on the screen go on by themselves. */
function tellBoth(ctx: Ctx, c: Chat, task: Task, name: (id: string) => string) {
  for (const m of meetingsOf(ctx, c)) {
    const kind = m.files.length ? 'files' : m.issue ? 'issue' : 'alike';
    const tell = (to: ActorRef | null | undefined, toTask: string, other: string, who: string) => {
      const key = KEY(toTask, other, kind);
      if (!to || to.kind === 'system') return;
      const sent = 'SELECT 1 AS x FROM messages WHERE sender = ? AND client_message_id = ?';
      if (ctx.db.get(sent, 'system:system', key)) return;
      notifyActor(ctx, {
        project: c.projectId,
        as: { kind: 'system', id: 'system' },
        to,
        kind: 'dependency',
        subject: m.files.length
          ? `${name(who)}'s AI changes the same files`
          : m.issue
            ? `${name(who)}'s AI works on the same issue`
            : `${name(who)}'s AI may do the same work`,
        // Never a word of the other chat: only what both have in common.
        body: m.files.length
          ? `Both change ${m.files.slice(0, 10).join(', ')}. Agree on who does what before either opens a pull request.`
          : m.issue
            ? `Both chats were started from issue #${m.issue}. Agree on who does it before both go on.`
            : 'The two sound alike. Look whether they are the same before both go on.',
        taskId: toTask,
        requiresAck: false,
        clientMessageId: key,
        via: 'system:claims',
        at: stampAbout(ctx, toTask),
      });
      ctx.emit('task.updated', c.projectId, toTask);
    };
    tell(m.owner, m.taskId, c.taskId, c.ownerId);
    tell(task.assignee, c.taskId, m.taskId, m.personId);
  }
}

/** A deleted chat is nobody's news any more. */
export function forgetMeetings(ctx: Ctx, taskId: string): void {
  const about = 'client_message_id LIKE ?';
  const key = KEY('%', taskId, '%');
  ctx.db.run(
    `DELETE FROM message_acks WHERE message_id IN (SELECT id FROM messages WHERE ${about})`,
    key,
  );
  ctx.db.run(`DELETE FROM messages WHERE ${about}`, key);
}
