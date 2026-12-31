/**
 * Project memory: explicit, structured knowledge (decisions, rejected approaches, known issues)
 * plus handoff history. Retrieval is plain SQL filtering + substring search. No embeddings.
 */
import {
  type Handoff,
  type ProjectDecision,
  MemoryQuery,
  RecordDecisionRequest,
  newId,
} from '@ycs/protocol';
import { assertNoSecrets } from '@ycs/messaging';
import {
  type Ctx,
  assertActor,
  doc,
  docs,
  invalid,
  iso,
  notFound,
  resolveProject,
  projectScope,
} from '@ycs/storage';

export function recordDecision(ctx: Ctx, input: unknown): ProjectDecision {
  const req = RecordDecisionRequest.parse(input);
  return ctx.db.tx(() => {
    const project = resolveProject(ctx, req.project);
    assertActor(ctx, req.as);
    assertNoSecrets({ title: req.title, body: req.body });
    if (
      req.taskId &&
      !ctx.db.get(
        'SELECT 1 AS x FROM tasks WHERE id = ? AND project_id = ?',
        req.taskId,
        project.id,
      )
    ) {
      throw notFound('task in this project', req.taskId);
    }
    for (const e of req.evidenceIds) {
      if (!ctx.db.get('SELECT 1 AS x FROM evidence WHERE id = ? AND project_id = ?', e, project.id))
        throw notFound('evidence', e);
    }
    const now = iso(ctx);
    if (req.supersedes) {
      const old = doc<ProjectDecision>(
        ctx.db.get(
          'SELECT doc FROM decisions WHERE id = ? AND project_id = ?',
          req.supersedes,
          project.id,
        ),
      );
      if (!old) throw notFound('decision', req.supersedes);
      const updated: ProjectDecision = { ...old, status: 'superseded', updatedAt: now };
      ctx.db.run(
        'UPDATE decisions SET status = ?, doc = ? WHERE id = ?',
        'superseded',
        JSON.stringify(updated),
        old.id,
      );
    }
    const d: ProjectDecision = {
      schemaVersion: 1,
      id: newId('decision'),
      projectId: project.id,
      kind: req.kind,
      title: req.title,
      body: req.body,
      status: req.status,
      tags: req.tags,
      ...(req.taskId ? { taskId: req.taskId } : {}),
      evidenceIds: req.evidenceIds,
      ...(req.supersedes ? { supersedes: req.supersedes } : {}),
      provenance: {
        source: req.as.kind === 'human' ? 'human_entered' : 'agent_reported',
        reportedBy: req.as,
        via: req.via,
      },
      createdAt: now,
      updatedAt: now,
    };
    ctx.db.run(
      'INSERT INTO decisions (id, project_id, kind, status, created_at, doc) VALUES (?, ?, ?, ?, ?, ?)',
      d.id,
      project.id,
      d.kind,
      d.status,
      now,
      JSON.stringify(d),
    );
    ctx.emit('decision.recorded', project.id, d.id);
    return d;
  });
}

export function listDecisions(ctx: Ctx, query: unknown): ProjectDecision[] {
  const q = MemoryQuery.parse(query);
  const scope = projectScope(ctx.db);
  const where = ['project_id = ?', scope.sql];
  const params: string[] = [q.projectId, ...scope.params];
  if (q.kind) {
    where.push('kind = ?');
    params.push(q.kind);
  }
  if (!q.includeInactive) where.push("status = 'active'");
  let rows = docs<ProjectDecision>(
    ctx.db.all(
      `SELECT doc FROM decisions WHERE ${where.join(' AND ')} ORDER BY created_at DESC`,
      ...params,
    ),
  );
  if (q.q) {
    const terms = q.q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) throw invalid('empty search');
    rows = rows.filter((d) => {
      const hay = `${d.title} ${d.body} ${d.tags.join(' ')}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }
  return rows;
}

export function listHandoffs(
  ctx: Ctx,
  filter: { projectId?: string; taskId?: string; limit?: number },
): Handoff[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.projectId) {
    where.push('project_id = ?');
    params.push(filter.projectId);
  }
  if (filter.taskId) {
    where.push('task_id = ?');
    params.push(filter.taskId);
  }
  const scope = projectScope(ctx.db);
  where.push(scope.sql);
  params.push(...scope.params);
  return docs<Handoff>(
    ctx.db.all(
      `SELECT doc FROM handoffs WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ?`,
      ...params,
      filter.limit ?? 100,
    ),
  );
}
