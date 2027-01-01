/**
 * (1.15.0) A person's instructions and memory, for every AI of theirs. The person writes them, their
 * AIs add to the memory, and the owner of the organization can read them. Nobody else can: neither
 * teammates nor anybody's agents. An AI gets them only with the files of its own run, never in a
 * run's instructions, which the whole project can read.
 */
import { guestAsked } from './shared-store';
import {
  AddMemoryRequest,
  MAX_MEMORIES,
  MAX_MEMORY_GIVEN,
  MAX_MEMORY_TEXT,
  type ActorRef,
  type PersonMemory,
  type Remembered,
  type Run,
  type RunFiles,
  type RunOutput,
  UpdatePersonMemoryRequest,
  findSecrets,
  newId,
} from '@ycs/protocol';
import {
  type Ctx,
  AppError,
  assertActor,
  currentPrincipal,
  forbidden,
  iso,
  notFound,
} from '@ycs/storage';
import { assertNoSecrets } from '@ycs/messaging';
import { chatOwner } from './chat-owner';

/** One memory for each organization the person is in, so no founder reads another's. */
const here = () => currentPrincipal()?.workspaceId ?? '';

interface Row {
  id: string;
  text: string;
  source_run_id: string | null;
  created_at: string;
}

const settingsOf = (ctx: Ctx, personId: string) => {
  const r = ctx.db.get<{ instructions: string; memory_on: number; questions_on: number }>(
    'SELECT instructions, memory_on, questions_on FROM person_settings WHERE workspace_id = ? AND developer_id = ?',
    here(),
    personId,
  );
  return {
    instructions: r?.instructions ?? '',
    on: r?.memory_on !== 0,
    questions: r?.questions_on !== 0,
  };
};

const itemsOf = (ctx: Ctx, personId: string) =>
  ctx.db.all<Row>(
    `SELECT id, text, source_run_id, created_at FROM person_memory
     WHERE workspace_id = ? AND developer_id = ? ORDER BY rowid DESC`,
    here(),
    personId,
  );

function assertReader(ctx: Ctx, personId: string) {
  const p = currentPrincipal();
  const known = p
    ? ctx.db.get(
        'SELECT 1 AS x FROM workspace_members WHERE workspace_id = ? AND developer_id = ?',
        p.workspaceId,
        personId,
      )
    : ctx.db.get('SELECT 1 AS x FROM developers WHERE id = ?', personId);
  if (p && (p.kind !== 'human' || (p.developerId !== personId && p.role !== 'owner')))
    throw forbidden('only the person and the founder can read this');
  if (!known) throw notFound('person', personId);
}

function assertOwn(ctx: Ctx, personId: string, as: ActorRef) {
  assertActor(ctx, as);
  if (as.kind !== 'human' || as.id !== personId) throw forbidden('only the person can change this');
}

/** Teammates whose questions this person always allows. For them alone, not even for the founder. */
function alwaysOf(ctx: Ctx, personId: string): PersonMemory['always'] {
  const p = currentPrincipal();
  if (p && p.developerId !== personId) return null;
  return ctx.db.all<{ id: string; name: string }>(
    `SELECT d.id, json_extract(d.doc, '$.displayName') AS name
     FROM developers d WHERE d.id IN (
       SELECT teammate_id FROM question_always WHERE workspace_id = ?1 AND owner_id = ?2
       UNION SELECT teammate_id FROM question_always_people WHERE workspace_id = ?1 AND owner_id = ?2)
     ORDER BY name, d.id`,
    here(),
    personId,
  );
}

export function personMemory(ctx: Ctx, personId: string): PersonMemory {
  assertReader(ctx, personId);
  return {
    personId,
    ...settingsOf(ctx, personId),
    always: alwaysOf(ctx, personId),
    items: itemsOf(ctx, personId).map((r) => ({
      id: r.id,
      text: r.text,
      byAi: !!r.source_run_id,
      at: r.created_at,
    })),
  };
}

export function updatePersonMemory(ctx: Ctx, personId: string, input: unknown): PersonMemory {
  const req = UpdatePersonMemoryRequest.parse(input);
  assertOwn(ctx, personId, req.as);
  assertNoSecrets({ instructions: req.instructions });
  return ctx.db.tx(() => {
    const now = settingsOf(ctx, personId);
    ctx.db.run(
      `INSERT INTO person_settings (workspace_id, developer_id, instructions, memory_on, questions_on)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id, developer_id)
       DO UPDATE SET instructions = excluded.instructions, memory_on = excluded.memory_on,
         questions_on = excluded.questions_on`,
      here(),
      personId,
      req.instructions ?? now.instructions,
      (req.on ?? now.on) ? 1 : 0,
      (req.questions ?? now.questions) ? 1 : 0,
    );
    if (req.askAgain)
      for (const table of ['question_always', 'question_always_people'])
        ctx.db.run(
          `DELETE FROM ${table} WHERE workspace_id = ? AND owner_id = ? AND teammate_id = ?`,
          here(),
          personId,
          req.askAgain,
        );
    return personMemory(ctx, personId);
  });
}

const same = (a: string, b: string) => {
  const plain = (s: string) =>
    s
      .toLowerCase()
      .replace(/[\s.!]+/g, ' ')
      .trim();
  return plain(a) === plain(b);
};

/** False when there is no room: only what an AI added makes way for something newer. */
function insert(ctx: Ctx, personId: string, text: string, runId: string | null): boolean {
  const all = itemsOf(ctx, personId);
  if (all.some((r) => same(r.text, text))) return true;
  if (all.length >= MAX_MEMORIES) {
    const oldest = all.findLast((r) => r.source_run_id);
    if (!oldest) return false;
    ctx.db.run('DELETE FROM person_memory WHERE id = ?', oldest.id);
  }
  ctx.db.run(
    `INSERT INTO person_memory (id, workspace_id, developer_id, text, source_run_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    newId('memory'),
    here(),
    personId,
    text,
    runId,
    iso(ctx),
  );
  return true;
}

export function addMemory(ctx: Ctx, personId: string, input: unknown): PersonMemory {
  const req = AddMemoryRequest.parse(input);
  assertOwn(ctx, personId, req.as);
  assertNoSecrets({ text: req.text });
  return ctx.db.tx(() => {
    if (!insert(ctx, personId, req.text, null))
      throw new AppError('conflict', 'The memory is full. Delete something first.', 409);
    return personMemory(ctx, personId);
  });
}

export function forget(ctx: Ctx, personId: string, id: string, as: ActorRef): PersonMemory {
  assertOwn(ctx, personId, as);
  ctx.db.run(
    'DELETE FROM person_memory WHERE id = ? AND workspace_id = ? AND developer_id = ?',
    id,
    here(),
    personId,
  );
  return personMemory(ctx, personId);
}

/**
 * Moves what an AI wants remembered out of its output, which others can read, into the memory of the
 * person whose chat it is. The same output may come twice.
 */
export function takeMemories(ctx: Ctx, run: Run, output: RunOutput | undefined): void {
  const texts = output?.remember;
  if (!texts) return;
  delete output.remember;
  const personId = chatOwner(ctx, run.chatId);
  if (!personId || !settingsOf(ctx, personId).on) return;
  // A teammate whom the person let into the chat wrote it: nothing of that is the person's own.
  if (guestAsked(ctx, run)) return;
  for (const raw of texts) {
    const text = raw.trim().replace(/\s+/g, ' ').slice(0, MAX_MEMORY_TEXT);
    // Its worker or the server may have taken a credential out already: nothing worth keeping is left.
    if (text && !text.includes('[REDACTED') && !findSecrets(text).length)
      insert(ctx, personId, text, run.id);
  }
}

/** What an answer added, for those who may read the memory. */
export function rememberedIn(ctx: Ctx, personId: string): Map<string, Remembered[]> {
  const p = currentPrincipal();
  const out = new Map<string, Remembered[]>();
  if (p && (p.kind !== 'human' || (p.developerId !== personId && p.role !== 'owner'))) return out;
  for (const r of itemsOf(ctx, personId).reverse())
    if (r.source_run_id)
      out.set(r.source_run_id, [...(out.get(r.source_run_id) ?? []), { id: r.id, text: r.text }]);
  return out;
}

/** For the worker of the person's own AI, whose run was checked before. */
export function memoryFor(ctx: Ctx, personId: string): RunFiles['person'] {
  const p = currentPrincipal();
  if (p?.kind === 'human' && p.developerId !== personId) return undefined;
  const { instructions, on } = settingsOf(ctx, personId);
  let room = MAX_MEMORY_GIVEN;
  return {
    instructions,
    memory: on
      ? itemsOf(ctx, personId)
          .map((r) => r.text)
          .filter((t) => (room -= t.length) >= 0)
      : null,
  };
}
