/**
 * Seeds the DEMO database (data/demo.sqlite) with clearly-labelled sample data.
 * Refuses to run against the live database. Every agent has origin "demo".
 * Usage: pnpm --filter @ycs/backend seed:demo   then   YCS_DATA_MODE=demo pnpm backend
 */
process.removeAllListeners('warning');
const { loadConfig } = await import('./config');
const { createApp } = await import('./app');
const { newId } = await import('@ycs/protocol');

const cfg = loadConfig({ ...process.env, YCS_DATA_MODE: 'demo' });
if (!cfg.dbPath.endsWith('demo.sqlite') && !process.env.YCS_ALLOW_SEED_PATH) {
  throw new Error(
    `Refusing to seed ${cfg.dbPath}: demo data must live in a separate demo database.`,
  );
}
const { ctx, close } = createApp(cfg);
const { createProject } = await import('./services/workspace');
const { registerAgent, heartbeat } = await import('./services/agents');
const { ingestEvents } = await import('./services/events');
const { createTask, updateTask } = await import('./services/tasks');
const { createReview } = await import('./services/reviews');
const { sendMessage } = await import('@ycs/messaging');
const { recordDecision } = await import('@ycs/memory');

if (ctx.db.get("SELECT 1 AS x FROM projects WHERE slug = 'demo-shop'")) {
  console.log('Demo data already present in', cfg.dbPath);
  await close();
  process.exit(0);
}
createProject(ctx, {
  slug: 'demo-shop',
  name: 'Demo Shop (sample data)',
  repositories: [{ name: 'shop-web' }, { name: 'shop-api' }],
});
const reg = (
  key: string,
  provider: 'claude-code' | 'codex',
  name: string,
  dev: string,
  repo: string,
  branch: string,
) =>
  registerAgent(ctx, {
    agent: { agentKey: key, provider, displayName: name, origin: 'demo' },
    developer: { handle: dev, displayName: dev[0]!.toUpperCase() + dev.slice(1) + ' (demo)' },
    session: {
      project: 'demo-shop',
      repository: repo,
      branch,
      worktree: `${repo}-${branch.split('/').pop()}`,
      status: 'working',
    },
    via: 'seed',
  });
const a = reg(
  'demo:claude:api',
  'claude-code',
  'Claude Code (api)',
  'riley',
  'shop-api',
  'feat/checkout-api',
);
const b = reg('demo:codex:web', 'codex', 'Codex (web)', 'sam', 'shop-web', 'feat/checkout-ui');
const A = { kind: 'agent', id: a.agent.id } as const;
const B = { kind: 'agent', id: b.agent.id } as const;
heartbeat(ctx, a.session.id, { status: 'working', note: 'Implementing POST /checkout' });
heartbeat(ctx, b.session.id, { status: 'blocked', note: 'Waiting for checkout API contract' });
const api = createTask(ctx, {
  project: 'demo-shop',
  as: A,
  title: 'Checkout API contract',
  assignee: A,
  notifyAssignee: false,
});
updateTask(ctx, api.id, { as: A, state: 'in_progress' });
const ui = createTask(ctx, {
  project: 'demo-shop',
  as: B,
  title: 'Checkout UI',
  assignee: B,
  dependsOn: [api.id],
  notifyAssignee: false,
});
updateTask(ctx, ui.id, { as: B, state: 'in_progress' });
updateTask(ctx, ui.id, {
  as: B,
  state: 'blocked',
  blockedReason: 'Needs final request/response shape for POST /checkout',
});
const now = Date.now();
ingestEvents(ctx, {
  via: 'seed',
  events: [
    {
      eventKey: newId('event'),
      sessionId: a.session.id,
      occurredAt: new Date(now - 300_000).toISOString(),
      source: 'observed',
      taskId: api.id,
      data: { type: 'files_changed', files: ['src/routes/checkout.ts', 'src/types/order.ts'] },
    },
    {
      eventKey: newId('event'),
      sessionId: b.session.id,
      occurredAt: new Date(now - 200_000).toISOString(),
      source: 'observed',
      data: { type: 'files_changed', files: ['src/types/order.ts', 'src/pages/checkout.tsx'] },
    },
    {
      eventKey: newId('event'),
      sessionId: a.session.id,
      occurredAt: new Date(now - 100_000).toISOString(),
      source: 'observed',
      taskId: api.id,
      data: {
        type: 'test_run',
        test: { command: 'pnpm test checkout', passed: 14, failed: 1, skipped: 0, exitCode: 1 },
      },
    },
  ],
});
sendMessage(ctx, {
  project: 'demo-shop',
  as: B,
  to: A,
  kind: 'dependency',
  subject: 'Need checkout contract',
  body: 'Blocked on the POST /checkout response shape. Can you publish the types?',
  taskId: ui.id,
});
createReview(ctx, {
  project: 'demo-shop',
  as: A,
  reviewer: B,
  taskId: api.id,
  requirements: 'Review error handling in checkout route.',
  branch: 'feat/checkout-api',
  changedFiles: ['src/routes/checkout.ts'],
});
recordDecision(ctx, {
  project: 'demo-shop',
  as: A,
  kind: 'rejected_approach',
  title: 'Client-side price calculation',
  body: 'Rejected: totals must be computed server-side to prevent tampering.',
});
console.log(`Seeded demo data into ${cfg.dbPath}. Start with: YCS_DATA_MODE=demo pnpm backend`);
await close();
export {};
