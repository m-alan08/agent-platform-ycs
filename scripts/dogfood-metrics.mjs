#!/usr/bin/env node
// Coordination metrics computed from the platform's own records (read-only).
// Usage: pnpm metrics [--project <slug>] [--since <ISO time>]   (YCS_API_URL / YCS_TOKEN for a shared server)
// Reports only what the records prove. Genuine agent activity, test clients and the system are kept
// apart. Anything that needs human judgment is listed as such, never estimated.
import { existsSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';

const api = (process.env.YCS_API_URL || 'http://127.0.0.1:4317/v1').replace(/\/$/, '');
// The CLI's rule (packages/client/src/node.ts): a credential goes only to this machine, or over
// https to a server a human trusted here.
if (process.env.YCS_TOKEN) {
  const u = new URL(api);
  const file = join(userInfo().homedir, '.config', 'ycs', 'trusted-servers.json');
  const trusted = () => existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).servers;
  if (
    !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) &&
    !(u.protocol === 'https:' && (trusted() || []).includes(api))
  ) {
    console.error(
      `metrics: ${api} is not a trusted https server on this machine; refusing to send a credential. ` +
        'A human can run `pnpm ycs trust add <url>`.',
    );
    process.exit(1);
  }
}
const headers = process.env.YCS_TOKEN ? { Authorization: `Bearer ${process.env.YCS_TOKEN}` } : {};
const arg = (k) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : null);
const projectArg = arg('--project');
const since = arg('--since');
const get = async (p) => {
  const r = await fetch(api + p, { headers });
  const j = await r.json();
  if (!r.ok) throw new Error(`${p}: ${j.error?.message ?? r.status}`);
  return j.data;
};
const mins = (a, b) => (new Date(b) - new Date(a)) / 60000;
const stat = (xs) => {
  if (!xs.length) return 'n/a (n=0)';
  const s = [...xs].sort((a, b) => a - b);
  const med = s[Math.floor((s.length - 1) / 2)];
  return `median ${med.toFixed(1)} min, max ${s.at(-1).toFixed(1)} min (n=${s.length})`;
};
const inWindow = (t) => !since || t >= since;

const projects = await get('/projects');
const project = projectArg
  ? projects.find((p) => p.slug === projectArg || p.id === projectArg)
  : projects[0];
if (!project) throw new Error('no project');
const agents = await get(`/agents`);
const agentById = new Map(agents.map((a) => [a.agent.id, a.agent]));
/** genuine | test | system | human */
const cls = (ref) =>
  !ref
    ? 'channel'
    : ref.kind === 'system'
      ? 'system'
      : ref.kind === 'human'
        ? 'human'
        : agentById.get(ref.id)?.origin === 'live'
          ? 'genuine'
          : 'test';
const now = new Date().toISOString();

const allMessages = (await get(`/messages?projectId=${project.id}&limit=500`)).filter(
  (m) => m.projectId === project.id && inWindow(m.createdAt),
);
const direct = allMessages.filter((m) => m.to);
const genuine = direct.filter((m) => cls(m.from) === 'genuine' && cls(m.to) === 'genuine');
const byClass = direct.reduce(
  (a, m) => ((a[`${cls(m.from)}→${cls(m.to)}`] = (a[`${cls(m.from)}→${cls(m.to)}`] ?? 0) + 1), a),
  {},
);

function messaging(list) {
  const states = list.reduce(
    (acc, m) => ((acc[m.delivery.state] = (acc[m.delivery.state] ?? 0) + 1), acc),
    {},
  );
  const toDeliver = list
    .filter((m) => m.delivery.deliveredAt)
    .map((m) => mins(m.createdAt, m.delivery.deliveredAt));
  const toAck = list
    .filter((m) => m.delivery.acknowledgedAt)
    .map((m) => mins(m.createdAt, m.delivery.acknowledgedAt));
  const asks = list.filter((m) =>
    ['question', 'assistance_request', 'delegation', 'review_request'].includes(m.kind),
  );
  // First message from the recipient back to the sender, after the ask, in the same thread or task.
  const firstResponse = asks
    .map((q) => {
      const r = allMessages
        .filter(
          (x) =>
            x.from.kind === q.to.kind &&
            x.from.id === q.to.id &&
            x.to?.kind === q.from.kind &&
            x.to.id === q.from.id &&
            x.createdAt > q.createdAt &&
            (x.inReplyTo === q.id ||
              (q.taskId && x.taskId === q.taskId) ||
              x.correlationId === q.correlationId),
        )
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
      return r ? mins(q.createdAt, r.createdAt) : null;
    })
    .filter((x) => x !== null);
  const ackRequested = list.filter((m) => m.requiresAck);
  const ackMissing = ackRequested.filter((m) => m.delivery.state !== 'acknowledged');
  return { states, toDeliver, toAck, asks, firstResponse, ackRequested, ackMissing };
}
const g = messaging(genuine);

const tasks = (await get(`/tasks?projectId=${project.id}&limit=500`)).filter((t) =>
  inWindow(t.createdAt),
);
const details = await Promise.all(tasks.map((t) => get(`/tasks/${t.id}`)));
const firstAt = (d, states) => d.history.find((h) => states.includes(h.to))?.at;
const assignToStart = [];
const assignToReview = [];
const unackedDelegations = [];
for (const d of details) {
  const a = firstAt(d, ['assigned']);
  const st = firstAt(d, ['in_progress']);
  const rv = firstAt(d, ['review_requested', 'completed']);
  if (a && st) assignToStart.push(mins(a, st));
  if (a && rv) assignToReview.push(mins(a, rv));
  for (const m of d.messages)
    if (
      m.kind === 'delegation' &&
      m.delivery.state !== 'acknowledged' &&
      !['completed', 'verified', 'cancelled'].includes(d.task.state)
    )
      unackedDelegations.push({
        task: d.task.title,
        assignee: cls(d.task.assignee),
        age: mins(m.createdAt, now),
      });
}
const claimsAll = await get(`/claims?project=${project.id}&active=false`).catch(() => []);
const claims = claimsAll.filter((c) => inWindow(c.createdAt));
const overlapWarnings = allMessages.filter(
  (m) => m.from.kind === 'system' && m.kind === 'dependency',
);
const signals = await get(`/coordination?project=${project.slug}`);
const sig = (k) => signals.filter((s) => s.kind === k).length;

const reviews = (await get(`/reviews?projectId=${project.id}`)).filter(
  (r) => r.projectId === project.id && inWindow(r.createdAt),
);
const reviewTurnaround = reviews
  .filter((r) => r.results.length)
  .map((r) => mins(r.createdAt, r.results[0].createdAt));
const verdicts = reviews.flatMap((r) => r.results.map((x) => x.verdict));
const events = (await get(`/events?projectId=${project.id}&limit=500`)).filter(
  (e) => e.projectId === project.id && inWindow(e.occurredAt),
);
const observedTests = events.filter(
  (e) => e.data.type === 'test_run' && e.provenance?.source === 'observed',
);
const humanToAgent = direct.filter((m) => m.from.kind === 'human' && m.to.kind === 'agent');

const L = (...x) => console.log(...x);
L(
  `Project ${project.slug}: computed ${now} from ${api}${since ? `, records since ${since}` : ''}\n`,
);
L('Who talked to whom (direct messages, by origin):');
L(
  `  ${
    Object.entries(byClass)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ') || 'none'
  }`,
);
L('\nMessaging between genuine (live) agents only:');
L(
  `  messages: ${genuine.length}; delivery: ${
    Object.entries(g.states)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ') || 'none'
  }`,
);
L(`  time to delivery (recipient retrieved): ${stat(g.toDeliver)}`);
L(`  time to acknowledgement: ${stat(g.toAck)}`);
L(
  `  time from a request (question, delegation, review request) to the recipient's first reply: ${stat(g.firstResponse)} of ${g.asks.length} request(s)`,
);
L(`  ack requested but missing: ${g.ackMissing.length} of ${g.ackRequested.length}`);
L('\nTasks:');
L(
  `  tasks: ${tasks.length}; by state: ${Object.entries(
    tasks.reduce((a, t) => ((a[t.state] = (a[t.state] ?? 0) + 1), a), {}),
  )
    .map(([k, v]) => `${k} ${v}`)
    .join(', ')}`,
);
L(`  assigned → in progress: ${stat(assignToStart)}`);
L(`  assigned → review/completion: ${stat(assignToReview)}`);
L(
  `  open tasks with an unacknowledged delegation: ${unackedDelegations.length}${unackedDelegations.length ? ` (${unackedDelegations.map((u) => `${u.assignee}, ${u.age.toFixed(0)} min`).join('; ')})` : ''}`,
);
L('\nDuplicate-work prevention (protocol 1.3.0 work claims):');
L(
  `  claims declared: ${claims.length} (by ${[...new Set(claims.map((c) => cls(c.owner)))].join(', ') || 'nobody'})`,
);
L(
  `  overlap warnings sent: ${overlapWarnings.length}; acknowledged: ${overlapWarnings.filter((m) => m.delivery.state === 'acknowledged').length}`,
);
L(
  `  current signals: confirmed conflicts ${sig('scope_conflict')}, potential overlaps ${sig('scope_overlap')}, same files edited ${sig('file_overlap')}, work without declared scope ${sig('unclaimed_work')}`,
);
L('\nVerification:');
L(
  `  review requests: ${reviews.length}, with results: ${reviewTurnaround.length}; verdicts: ${verdicts.join(', ') || 'none'}`,
);
L(`  review turnaround: ${stat(reviewTurnaround)}`);
L(
  `  observed test runs: ${observedTests.length} (${observedTests.filter((e) => (e.data.test?.exitCode ?? 1) === 0).length} passing)`,
);
L('\nContext and human involvement:');
L(`  missing-context signals now: ${sig('context_gap')}`);
L(
  `  human→agent messages through YCS: ${humanToAgent.length} (a records-based proxy only; relays outside YCS are not recorded)`,
);
L('\nNot derivable from records (log by hand in docs/dogfooding.md): human relays outside YCS,');
L('duplicate work that was *avoided*, restarts survived (verify with a before/after digest).');
