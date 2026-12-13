#!/usr/bin/env node
// Coordination metrics computed from the platform's own records (read-only).
// Usage: pnpm metrics [--project <slug>]   (YCS_API_URL / YCS_TOKEN for a shared server)
// Reports only what the records prove; anything that needs human judgment is listed as such.
const api = (process.env.YCS_API_URL || 'http://127.0.0.1:4317/v1').replace(/\/$/, '');
const headers = process.env.YCS_TOKEN ? { Authorization: `Bearer ${process.env.YCS_TOKEN}` } : {};
const projectArg = process.argv.includes('--project')
  ? process.argv[process.argv.indexOf('--project') + 1]
  : null;
const get = async (p) => {
  const r = await fetch(api + p, { headers });
  const j = await r.json();
  if (!r.ok) throw new Error(`${p}: ${j.error?.message ?? r.status}`);
  return j.data;
};
const mins = (a, b) => (new Date(b) - new Date(a)) / 60000;
const stat = (xs) => {
  if (!xs.length) return 'n/a';
  const s = [...xs].sort((a, b) => a - b);
  const med = s[Math.floor((s.length - 1) / 2)];
  return `median ${med.toFixed(1)} min, max ${s.at(-1).toFixed(1)} min (n=${s.length})`;
};

const projects = await get('/projects');
const project = projectArg
  ? projects.find((p) => p.slug === projectArg || p.id === projectArg)
  : projects[0];
if (!project) throw new Error('no project');
const agents = await get(`/agents`);
const providerOf = new Map(
  agents.map((a) => [
    a.agent.id,
    `${a.agent.provider}${a.agent.origin !== 'live' ? `(${a.agent.origin})` : ''}`,
  ]),
);
const label = (ref) => (ref.kind === 'agent' ? (providerOf.get(ref.id) ?? 'agent') : ref.kind);
const messages = (await get(`/messages?projectId=${project.id}&limit=500`)).filter(
  (m) => m.projectId === project.id,
);
const direct = messages.filter((m) => m.to);
const live = (ref) => ref.kind === 'agent' && !/\(/.test(label(ref));
const crossProvider = direct.filter(
  (m) => live(m.from) && live(m.to) && label(m.from) !== label(m.to),
);
const states = direct.reduce(
  (acc, m) => ((acc[m.delivery.state] = (acc[m.delivery.state] ?? 0) + 1), acc),
  {},
);
const toDeliver = direct
  .filter((m) => m.delivery.deliveredAt)
  .map((m) => mins(m.createdAt, m.delivery.deliveredAt));
const toAck = direct
  .filter((m) => m.delivery.acknowledgedAt)
  .map((m) => mins(m.createdAt, m.delivery.acknowledgedAt));
const ackRequested = direct.filter((m) => m.requiresAck);
const ackMissing = ackRequested.filter((m) => m.delivery.state !== 'acknowledged');
const now = new Date().toISOString();
const staleQueued = direct.filter(
  (m) => m.delivery.state === 'queued' && mins(m.createdAt, now) > 60,
);

const tasks = await get(`/tasks?projectId=${project.id}&limit=500`);
const details = await Promise.all(tasks.map((t) => get(`/tasks/${t.id}`)));
const firstAt = (d, states) => d.history.find((h) => states.includes(h.to))?.at;
const assignToStart = [],
  assignToReview = [];
for (const d of details) {
  const a = firstAt(d, ['assigned']);
  const st = firstAt(d, ['in_progress']);
  const rv = firstAt(d, ['review_requested', 'completed']);
  if (a && st) assignToStart.push(mins(a, st));
  if (a && rv) assignToReview.push(mins(a, rv));
}
const reviews = (await get(`/reviews?projectId=${project.id}`)).filter(
  (r) => r.projectId === project.id,
);
const reviewTurnaround = reviews
  .filter((r) => r.results.length)
  .map((r) => mins(r.createdAt, r.results[0].createdAt));
const verdicts = reviews.flatMap((r) => r.results.map((x) => x.verdict));
const events = (await get(`/events?projectId=${project.id}&limit=500`)).filter(
  (e) => e.projectId === project.id,
);
const observedTests = events.filter(
  (e) => e.data.type === 'test_run' && e.provenance?.source === 'observed',
);

console.log(`Project ${project.slug} — computed ${now} from ${api}\n`);
console.log('Messaging');
console.log(
  `  direct messages: ${direct.length}  (cross-provider between live agents: ${crossProvider.length})`,
);
console.log(
  `  delivery states: ${Object.entries(states)
    .map(([k, v]) => `${k} ${v}`)
    .join(', ')}`,
);
console.log(`  time to delivery (recipient retrieved): ${stat(toDeliver)}`);
console.log(`  time to acknowledgement: ${stat(toAck)}`);
console.log(`  ack requested but not acknowledged: ${ackMissing.length} of ${ackRequested.length}`);
console.log(`  queued > 60 min (coordination gap): ${staleQueued.length}`);
console.log(`  failed/expired: ${(states.failed ?? 0) + (states.expired ?? 0)}`);
console.log('Tasks');
console.log(
  `  tasks: ${tasks.length}  by state: ${Object.entries(
    tasks.reduce((a, t) => ((a[t.state] = (a[t.state] ?? 0) + 1), a), {}),
  )
    .map(([k, v]) => `${k} ${v}`)
    .join(', ')}`,
);
console.log(`  assigned → in progress: ${stat(assignToStart)}`);
console.log(`  assigned → review/completion: ${stat(assignToReview)}`);
console.log('Verification');
console.log(
  `  review requests: ${reviews.length}, with results: ${reviewTurnaround.length}; verdicts: ${verdicts.join(', ') || 'none'}`,
);
console.log(`  review turnaround: ${stat(reviewTurnaround)}`);
console.log(
  `  observed test runs: ${observedTests.length} (${observedTests.filter((e) => (e.data.test?.exitCode ?? 1) === 0).length} passing)`,
);
console.log(
  '\nNot derivable from records (track by hand in docs/dogfooding.md): manual human relays,',
);
console.log('duplicate work avoided, restarts survived (verify with a before/after digest).');
