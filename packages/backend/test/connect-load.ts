/**
 * Prints how long sign-in and tool calls take in an organization of 50 people, 20 projects, 200
 * connected AIs and 10,000 messages (N4 and N5 of master-plans/2026-12-23-connect-ais-and-organizations.md).
 * Usage: pnpm --filter @ycs/backend exec tsx test/connect-load.ts
 */
import { LOOPBACK_CALLBACK, startWorld } from './connect-world';

const PEOPLE = 50;
const PROJECTS = 20;
const AIS = 200;
const MESSAGES = 10_000;
const LIMIT_MS = 1000;

// Everybody signs in from one address here, so each person's address is given by the proxy header.
const w = await startWorld({ trustProxy: true });
const people = Array.from({ length: PEOPLE }, (_, i) => w.person(`p${i}`));
const ws = w.org('acme', people[0]!);
for (const p of people.slice(1)) w.member(ws, p);
const projects: string[] = [];
for (let i = 0; i < PROJECTS; i++)
  projects.push(await w.project(ws, people[0]!, `site-${i}`, ...people.slice(1)));

const times = new Map<string, number[]>();
async function timed<T>(what: string, run: () => Promise<T>): Promise<T> {
  const t = performance.now();
  const out = await run();
  times.set(what, [...(times.get(what) ?? []), performance.now() - t]);
  return out;
}

const ais: Array<{ token: string; agent: string }> = [];
for (let i = 0; i < AIS; i++) {
  // Apps with different names stay apart, so each person has four.
  const person = people[i % PEOPLE]!;
  const res = await fetch(`${w.local}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${i % 250}` },
    body: JSON.stringify({ client_name: `App ${i}`, redirect_uris: [LOOPBACK_CALLBACK] }),
  });
  const { client_id: clientId } = (await res.json()) as { client_id: string };
  const b = w.browserOf(person);
  const page = await timed('authorize', () => w.begin(b, clientId, LOOPBACK_CALLBACK));
  const to = await timed('approve', () => w.approve(b, page, ws));
  const { data } = await timed('token', () =>
    w.redeem(clientId, to.searchParams.get('code')!, LOOPBACK_CALLBACK),
  );
  const { data: again } = await timed('refresh', () => w.refresh(clientId, data.refresh_token));
  const row = w.db.get<{ agent_id: string }>(
    'SELECT agent_id FROM connections WHERE client_id = ?',
    clientId,
  )!;
  ais.push({ token: again.access_token, agent: row.agent_id });
}

const tool = async (ai: { token: string }, name: string, args: object) => {
  const res = await w.mcp(ai.token, {
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const text = await res.text();
  if (res.status !== 200 || text.includes('"isError":true'))
    throw new Error(`${name}: ${res.status} ${text.slice(0, 300)}`);
};
const live = [
  ...new Map(
    w.db
      .all<{ agent_id: string }>(
        `SELECT c.agent_id FROM connections c JOIN credentials k ON k.id = c.credential_id
          WHERE k.revoked_at IS NULL`,
      )
      .map((r) => [r.agent_id, ais.filter((a) => a.agent === r.agent_id).at(-1)!] as const),
  ).values(),
];
for (let i = 0; i < MESSAGES; i++) {
  const from = live[i % live.length]!;
  const to = live[(i * 7 + 1) % live.length]!;
  await timed('ycs_send_message', () =>
    tool(from, 'ycs_send_message', {
      project: projects[i % PROJECTS],
      request: { to: { kind: 'agent', id: to.agent }, body: `Message ${i}` },
    }),
  );
}
for (const ai of live) {
  await timed('ycs_inbox', () => tool(ai, 'ycs_inbox', {}));
  await timed('ycs_list_agents', () => tool(ai, 'ycs_list_agents', {}));
  await timed('ycs_project_context', () =>
    tool(ai, 'ycs_project_context', { project: projects[0] }),
  );
}

console.log(
  `${PEOPLE} people, ${PROJECTS} projects, ${live.length} connected AIs, ${MESSAGES} messages`,
);
let slow = false;
for (const [what, ms] of times) {
  ms.sort((a, b) => a - b);
  const p95 = ms[Math.floor(ms.length * 0.95)]!;
  slow ||= p95 >= LIMIT_MS;
  console.log(
    `${what.padEnd(20)} p50 ${ms[Math.floor(ms.length / 2)]!.toFixed(0)} ms  p95 ${p95.toFixed(0)} ms  max ${ms.at(-1)!.toFixed(0)} ms`,
  );
}
await w.close();
process.exit(slow ? 1 : 0);
