/**
 * Seeds the DEMO database (data/demo.sqlite) with clearly-labelled sample data.
 * Refuses to run against the live database. Every agent has origin "demo".
 * Usage: pnpm --filter @ycs/backend seed:demo   then   YCS_DATA_MODE=demo pnpm backend
 */
import type { AnswerStep } from '@ycs/protocol';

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
// The chats took place earlier today; everything else is now.
let earlier = 0;
const { ctx, close } = createApp({ ...cfg, now: () => new Date(Date.now() - earlier) });
const { createProject } = await import('./services/workspace');
const { registerAgent, heartbeat } = await import('./services/agents');
const { ingestEvents } = await import('./services/events');
const { createTask, updateTask } = await import('./services/tasks');
const { startChat, sendToChat, continueChat, addMadeFile, getChat, listChats, updateChat } =
  await import('./services/chats');
const { addMemory, updatePersonMemory } = await import('./services/person-memory');
const { updateGuide } = await import('./services/guides');
const { deleteChat } = await import('./services/chat-delete');
const { addProjectFile, uploadFile } = await import('./services/files');
const { claimRun, completeRun } = await import('./services/runs');
const { usageFromRun, reportUsage } = await import('./services/usage');
const { reportModels } = await import('./services/models');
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
  name: 'Demo Shop',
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
    developer: { handle: dev, displayName: dev[0]!.toUpperCase() + dev.slice(1) },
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

// Chats: two people, each with their own AIs, in the same repository.
earlier = 100 * 60_000;
const answers = (key: string, provider: 'claude-code' | 'codex', name: string, dev: string) => {
  const r = registerAgent(ctx, {
    agent: {
      agentKey: key,
      provider,
      displayName: name,
      origin: 'demo',
      capabilities: ['managed_runs'],
    },
    developer: { handle: dev, displayName: `${dev[0]!.toUpperCase()}${dev.slice(1)}` },
    session: { project: 'demo-shop', status: 'idle' },
    via: 'seed',
  });
  return { ref: { kind: 'agent' as const, id: r.agent.id }, session: r.session.id };
};
const claude = answers('demo:claude:chat', 'claude-code', 'Claude', 'riley');
const codex = answers('demo:codex:chat', 'codex', 'Codex', 'riley');
const samClaude = answers('demo:claude:sam', 'claude-code', 'Claude', 'sam');
const riley = { kind: 'human', id: a.agent.developerId } as const;
const sam = { kind: 'human', id: b.agent.developerId } as const;
// Samples of what the providers' apps list, not a list we keep.
const model = (id: string, name: string, more: object = {}) => ({
  id,
  name,
  description: '',
  efforts: ['low', 'medium', 'high'],
  defaultEffort: 'medium',
  isDefault: false,
  extraCost: false,
  ...more,
});
for (const ai of [claude, samClaude])
  reportModels(ctx, ai.ref.id, {
    models: [
      model('sonnet', 'Sonnet 3', { isDefault: true }),
      model('opus', 'Opus 3'),
      model('fable', 'Fable 3', { extraCost: true, description: 'Requires usage credits' }),
      model('haiku', 'Haiku 3', { efforts: [] }),
      model('sonnet-2', 'Sonnet 2.5'),
      model('opus-2', 'Opus 2.5'),
    ],
  });
reportModels(ctx, codex.ref.id, {
  models: [
    model('sample-astra', 'GPT-3-Astra', { isDefault: true }),
    model('sample-sol', 'GPT-3-Sol'),
    model('sample-terra', 'GPT-3-Terra'),
    model('sample-luna', 'GPT-3-Luna'),
    model('sample-astra-old', 'GPT-2-Astra'),
    model('sample-sol-old', 'GPT-2-Sol'),
  ],
});
let commits = 0;
const canDo = (ai: typeof claude) => ['files', ...(ai === codex ? ['pictures'] : [])];
/** What a worker would report. No AI is involved. */
const finish = (
  ai: typeof claude,
  outcome:
    | {
        reply: string;
        files?: string[];
        added?: number;
        removed?: number;
        model?: string;
        thinking?: string;
        seconds?: number;
        makes?: Array<[string, string]>;
        steps?: AnswerStep[];
        remember?: string[];
        needsPicture?: boolean;
      }
    | 'limit',
) => {
  earlier -= 3 * 60_000;
  const run = claimRun(ctx, { as: ai.ref, workerId: 'demo', can: canDo(ai) }).run!;
  earlier -= 4 * 60_000;
  const held = { as: ai.ref, leaseToken: run.lease!.token };
  const sha = (n: number) => n.toString(16).padStart(40, '0');
  if (outcome === 'limit') {
    const paused = completeRun(ctx, run.id, {
      ...held,
      outcome: 'failed',
      errorKind: 'usage_limit',
      message: 'usage limit reached',
      retryAfterSeconds: 5 * 3600,
      checkpoint: {
        workspace: {
          branch: `ycs/${run.id.toLowerCase()}`,
          baseCommit: sha(++commits),
          commit: sha(++commits),
          changedFiles: ['src/checkout/Summary.tsx'],
          diffStat: '1 file changed, 21 insertions(+), 2 deletions(-)',
          scopeViolations: [],
        },
      },
    });
    for (const h of usageFromRun(ctx, paused)?.handoffs ?? []) continueChat(ctx, h);
    return;
  }
  const { reply, files = [], added = 0, removed = 0, thinking, steps, seconds = 0 } = outcome;
  for (const [name, text] of outcome.makes ?? [])
    addMadeFile(ctx, run.id, ai.ref, run.lease!.token!, name, Buffer.from(text));
  completeRun(ctx, run.id, {
    ...held,
    outcome: 'succeeded',
    result: {
      output: {
        acknowledged: true,
        outcome: 'completed',
        summary: reply.slice(0, 300),
        reply,
        ...(outcome.remember ? { remember: outcome.remember } : {}),
        ...(outcome.needsPicture ? { needsPicture: true } : {}),
      },
      workspace: {
        branch: `ycs/${run.id.toLowerCase()}`,
        baseCommit: sha(++commits),
        ...(files.length ? { commit: sha(++commits) } : {}),
        changedFiles: files,
        diffStat: `${files.length} files changed, ${added} insertions(+), ${removed} deletions(-)`,
        scopeViolations: [],
      },
    },
    trace: {
      ...(outcome.model ? { model: outcome.model } : {}),
      ...(thinking ? { thinking, thinkingSeconds: seconds } : {}),
      ...(steps ? { steps } : {}),
    },
  });
  earlier -= 2 * 60_000;
};
const inWeb = { project: 'demo-shop', repository: 'shop-web' };
startChat(ctx, { as: sam, ...inWeb, agentId: samClaude.ref.id, text: 'Speed up product search' });
finish(samClaude, {
  reply:
    'Search now waits until you stop typing and keeps the last results on screen. Typing “shoes” went from 5 requests to 1.\n\nI also moved `formatPrice` to `lib/money.ts`, because two pages had their own copy.',
  files: ['src/search/useSearch.ts', 'src/search/Results.tsx', 'src/lib/money.ts'],
  added: 64,
  removed: 41,
});
startChat(ctx, {
  as: riley,
  project: 'demo-shop',
  repository: 'shop-api',
  agentId: codex.ref.id,
  text: 'Why does the orders test fail sometimes?',
});
finish(codex, {
  reply:
    'It compares `createdAt` of two orders that are made in the same millisecond, so their order is random.\n\nSort by `createdAt`, then by `id`. Want me to change it?',
});
startChat(ctx, {
  as: riley,
  ...inWeb,
  agentId: claude.ref.id,
  model: 'opus',
  text: 'Compare our options for search',
});
finish(claude, {
  model: 'opus',
  seconds: 12,
  steps: [
    { kind: 'search', text: 'postgres trigram search typos' },
    { kind: 'page', text: 'https://www.postgresql.org/docs/current/pgtrgm.html' },
    { kind: 'code', text: 'Measure 20 searches' },
    { kind: 'file', text: 'search-speed.csv' },
  ],
  makes: [
    [
      'search-speed.csv',
      'Option,Finds typos,New server,Speed in ms\nPostgres,yes,no,18\nMeilisearch,yes,yes,6\nElasticsearch,yes,yes,9\n',
    ],
    [
      'search-demo.html',
      `<style>body{font:16px system-ui;padding:32px;color:#1c1c1a}input{font:inherit;padding:10px 14px;width:min(100%,320px);border:1px solid #bbb;border-radius:10px}li{padding:6px 0}ul{list-style:none;padding:0}</style>
<h1>Search</h1><input aria-label="Search" placeholder="Search products" autofocus><ul></ul>
<script>const all=['Trail shoes','City shoes','Rain jacket','Wool socks','Running cap'];const ul=document.querySelector('ul'),i=document.querySelector('input');const show=()=>{ul.replaceChildren(...all.filter(p=>p.toLowerCase().includes(i.value.toLowerCase())).map(p=>Object.assign(document.createElement('li'),{textContent:p})))};i.oninput=show;show()</script>`,
    ],
  ],
  thinking:
    'The shop has about 4,000 products, so any of these is fast enough.\n\nWhat matters more is **who keeps it running**. The database is there already. Let me check how it handles typing mistakes before I recommend it.',
  reply: [
    'Use the search in your database. It is fast enough for 4,000 products, and nothing new has to run.',
    '',
    '| Option | Finds typos | New server | Speed |',
    '| --- | --- | --- | ---: |',
    '| Postgres | Yes | No | 18 ms |',
    '| Meilisearch | Yes | Yes | 6 ms |',
    '| Elasticsearch | Yes | Yes | 9 ms |',
    '',
    '```sql',
    '-- Closest names first',
    'SELECT name FROM products',
    "WHERE name % 'snekaers'",
    "ORDER BY similarity(name, 'snekaers') DESC",
    'LIMIT 20;',
    '```',
    '',
    'Two names count as similar when they share enough groups of three letters:',
    '',
    '\\[ s(a, b) = \\frac{|T_a \\cap T_b|}{|T_a \\cup T_b|} \\]',
    '',
    '```mermaid',
    'flowchart LR',
    '  A[Search box] --> B[shop-api]',
    '  B --> C[(Postgres)]',
    '  C --> D[Results]',
    '```',
  ].join('\n'),
});
const codes = uploadFile(
  ctx,
  riley,
  'discount-codes.csv',
  Buffer.from('code,percent,ends\nWELCOME,10,2027-01-31\nWINTER,20,2026-12-31\n'),
);
const { chat } = startChat(ctx, {
  as: riley,
  ...inWeb,
  agentId: claude.ref.id,
  fileIds: [codes.id],
  text: 'Add a discount code field to checkout',
});
sendMessage(ctx, {
  project: 'demo-shop',
  as: samClaude.ref,
  to: claude.ref,
  kind: 'status_update',
  body: '`formatPrice` is in `lib/money.ts` now. Please import it from there, so the total looks the same everywhere.',
  taskId: chat.taskId,
});
finish(claude, {
  model: 'sonnet',
  seconds: 34,
  thinking:
    'Sam’s Claude moved `formatPrice` to `lib/money.ts`. I import it from there.\n\nThe code has to be checked on the server, otherwise anyone could change the total.',
  reply:
    'Checkout has a discount code field now.\n\n- The code is checked on the server when you press **Apply**.\n- A wrong or expired code says so under the field.\n- The total uses `formatPrice` from `lib/money.ts`, as Sam’s Claude asked.',
  files: ['src/checkout/Discount.tsx', 'src/checkout/Checkout.tsx', 'src/checkout/api.ts'],
  added: 118,
  removed: 9,
});
sendToChat(ctx, chat.id, { as: riley, text: 'Show how much was saved, and add a test' });
finish(claude, 'limit');
finish(codex, {
  reply:
    'The summary shows “You saved €12.00” under the total. The new test covers a valid, a wrong and an expired code.',
  files: ['src/checkout/Summary.tsx', 'src/checkout/Discount.test.tsx'],
  added: 57,
  removed: 3,
});
// What all of Riley's AIs, and every chat of this project, know.
updatePersonMemory(ctx, riley.id, { as: riley, instructions: 'Keep answers short. No jargon.' });
addMemory(ctx, riley.id, { as: riley, text: 'Looks after the checkout and the orders API' });
updateGuide(ctx, 'demo-shop', {
  as: riley,
  instructions: 'We sell running shoes. Prices include tax. Write in plain English.',
  version: 0,
});
addProjectFile(
  ctx,
  'demo-shop',
  riley,
  'brand-voice.txt',
  Buffer.from('Friendly, short, no exclamation marks.\n'),
);

// A picture, which only one of Riley's AIs makes.
startChat(ctx, {
  as: riley,
  project: 'demo-shop',
  repository: 'shop-web',
  agentId: claude.ref.id,
  text: 'Draw a banner for the winter sale',
});
finish(claude, { reply: 'I can’t make pictures.', needsPicture: true });

// Asked again, and renamed and pinned.
const compared = listChats(ctx).find((c) => c.title.startsWith('Compare'))!;
const question = getChat(ctx, compared.id).entries.find((e) => e.type === 'message')!;
earlier = 5 * 60_000;
sendToChat(ctx, compared.id, { as: riley, agentId: codex.ref.id, retryOf: question.id });
finish(codex, {
  reply:
    'Postgres, unless you expect more than about 100,000 products. Then Meilisearch is worth its own server.',
  remember: ['Expects about 4,000 products'],
});
updateChat(ctx, compared.id, { as: riley, title: 'Search options', pinned: true });
const { chat: old } = startChat(ctx, {
  as: riley,
  project: 'demo-shop',
  repository: 'shop-api',
  agentId: codex.ref.id,
  text: 'Draft a holiday notice',
});
finish(codex, { reply: 'We are closed from December 24 to 26. Orders ship on December 27.' });
deleteChat(ctx, old.id, riley);
earlier = 0;
reportUsage(ctx, codex.ref.id, { usedPercent: 38 });
for (const x of [claude, codex, samClaude]) heartbeat(ctx, x.session, { status: 'idle' });
console.log(`Seeded demo data into ${cfg.dbPath}. Start with: YCS_DATA_MODE=demo pnpm backend`);
await close();
export {};
