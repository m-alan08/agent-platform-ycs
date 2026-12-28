import {
  type ActivityData,
  type ActivityEvent,
  type IngestEventsResponse,
  EventQuery,
  IngestEventsRequest,
  newId,
  redactSecrets,
} from '@ycs/protocol';
import { type Ctx, docs, iso, projectScope } from '@ycs/storage';
import { duringRun } from './after-stop';
import { getSession } from './agents';
import { commitStamp, recordedBefore, recordedStamp } from './freshness';
import { assertMayTest, assertWorksOn } from './ownership';

function redact(data: ActivityData): { data: ActivityData; redacted: boolean } {
  if (data.type === 'command_run') {
    const r = redactSecrets(data.command);
    return { data: { ...data, command: r.text }, redacted: r.redacted };
  }
  if (data.type === 'test_run') {
    const r = redactSecrets(data.test.command);
    return { data: { ...data, test: { ...data.test, command: r.text } }, redacted: r.redacted };
  }
  if (data.type === 'note') {
    const r = redactSecrets(data.text);
    return { data: { ...data, text: r.text }, redacted: r.redacted };
  }
  if (data.type === 'commit_created' && data.subject) {
    const r = redactSecrets(data.subject);
    return { data: { ...data, subject: r.text }, redacted: r.redacted };
  }
  return { data, redacted: false };
}

/**
 * Idempotent batch ingestion. Each event is accepted or rejected independently.
 * Default provenance is agent_reported; only collectors that mechanically captured the event
 * should send source="observed". Notes are always agent_reported.
 */
export function ingestEvents(ctx: Ctx, input: unknown): IngestEventsResponse {
  const req = IngestEventsRequest.parse(input);
  const results: IngestEventsResponse['results'] = [];
  for (const e of req.events) {
    try {
      const out = ctx.db.tx(() => {
        const session = getSession(ctx, e.sessionId);
        const dup = ctx.db.get<{ id: string }>(
          'SELECT id FROM events WHERE session_id = ? AND event_key = ?',
          e.sessionId,
          e.eventKey,
        );
        if (dup) return { eventKey: e.eventKey, status: 'duplicate' as const, id: dup.id };
        if (
          e.taskId &&
          !ctx.db.get(
            'SELECT 1 AS x FROM tasks WHERE id = ? AND project_id = ?',
            e.taskId,
            session.projectId,
          )
        ) {
          return {
            eventKey: e.eventKey,
            status: 'rejected' as const,
            error: `task ${e.taskId} not in this project`,
          };
        }
        const by = { kind: 'agent' as const, id: session.agentId };
        if (e.taskId && ['commit_created', 'files_changed'].includes(e.data.type))
          assertWorksOn(ctx, e.taskId, by, 'record changes for it');
        if (e.taskId && e.data.type === 'test_run') assertMayTest(ctx, e.taskId, by);
        const { data, redacted } = redact(e.data);
        const first =
          data.type === 'commit_created'
            ? recordedBefore(ctx, session.projectId, data.sha, by)
            : null;
        const during = e.taskId ? duringRun(ctx, e.taskId, by) : null;
        const source = data.type === 'note' ? 'agent_reported' : (e.source ?? 'agent_reported');
        const ev: ActivityEvent = {
          schemaVersion: 1,
          id: newId('event'),
          eventKey: e.eventKey,
          projectId: session.projectId,
          sessionId: session.id,
          agentId: session.agentId,
          // Stored in UTC: timelines sort this column as text, and clients may use any offset.
          occurredAt: new Date(e.occurredAt).toISOString(),
          receivedAt:
            data.type === 'commit_created'
              ? commitStamp(ctx, session.projectId, e.taskId)
              : e.taskId
                ? recordedStamp(ctx, e.taskId)
                : iso(ctx),
          data,
          provenance: { source, reportedBy: by, via: req.via },
          redacted,
          ...(e.correlationId ? { correlationId: e.correlationId } : {}),
          ...(first ? { firstRecorded: first } : {}),
          ...(during ? { duringRunId: during } : {}),
        };
        ctx.db.run(
          'INSERT INTO events (id, session_id, event_key, agent_id, project_id, task_id, type, occurred_at, doc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          ev.id,
          ev.sessionId,
          ev.eventKey,
          ev.agentId,
          ev.projectId,
          e.taskId ?? null,
          data.type,
          ev.occurredAt,
          JSON.stringify({ ...ev, ...(e.taskId ? { taskId: e.taskId } : {}) }),
        );
        ctx.emit('activity.recorded', ev.projectId, ev.id);
        return { eventKey: e.eventKey, status: 'created' as const, id: ev.id };
      });
      results.push(out);
    } catch (err) {
      results.push({ eventKey: e.eventKey, status: 'rejected', error: (err as Error).message });
    }
  }
  return { results };
}

export function listEvents(ctx: Ctx, query: unknown): ActivityEvent[] {
  const q = EventQuery.parse(query);
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (q.projectId) {
    where.push('project_id = ?');
    params.push(q.projectId);
  }
  if (q.agentId) {
    where.push('agent_id = ?');
    params.push(q.agentId);
  }
  if (q.sessionId) {
    where.push('session_id = ?');
    params.push(q.sessionId);
  }
  if (q.taskId) {
    where.push('task_id = ?');
    params.push(q.taskId);
  }
  const scope = projectScope(ctx.db);
  where.push(scope.sql);
  params.push(...scope.params);
  return docs<ActivityEvent>(
    ctx.db.all(
      `SELECT doc FROM events WHERE ${where.join(' AND ')} ORDER BY occurred_at DESC, rowid DESC LIMIT ?`,
      ...params,
      q.limit,
    ),
  );
}
