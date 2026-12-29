/** People of one organization with several projects and AIs, on a server with sign-in, for channels. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newId } from '../packages/protocol/src';
import { addMember, createWorkspace, issueCredential } from '../packages/storage/src';
import { YcsClient } from '../packages/client/src';
import { SimulatedExecutor, runWorker } from '../packages/client/src/runtime';
import { startServer } from '../packages/backend/test/helpers';

export async function channelWorld(extra: Parameters<typeof startServer>[2] = {}) {
  let ahead = 0;
  const s = await startServer(undefined, () => new Date(Date.now() + ahead), {
    auth: 'required',
    managedRuns: 'on',
    ...extra,
  });
  const { db } = s.app;
  const now = () => new Date(Date.now() + ahead).toISOString();
  const org = (slug: string) => db.tx(() => createWorkspace(db, slug, slug, now())).id;
  const main = org('acme');
  const person = (
    handle: string,
    { name = handle, role = 'member' as 'owner' | 'manager' | 'member', workspaceId = main } = {},
  ) => {
    const id = newId('developer');
    db.run(
      'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
      id,
      handle,
      JSON.stringify({ schemaVersion: 1, id, handle, displayName: name, createdAt: now() }),
    );
    const key = (workspace: string, agentId?: string) =>
      issueCredential(db, {
        kind: agentId ? 'agent' : 'human',
        workspaceId: workspace,
        developerId: id,
        ...(agentId ? { agentId } : {}),
        label: 'test',
        nowIso: now(),
      }).token;
    const joins = (workspace: string, r: 'owner' | 'manager' | 'member') => {
      db.tx(() => addMember(db, workspace, id, r === 'manager' ? 'member' : r, now()));
      if (r === 'manager')
        db.run(
          `UPDATE workspace_members SET role = 'manager' WHERE workspace_id = ? AND developer_id = ?`,
          workspace,
          id,
        );
      return new YcsClient({ baseUrl: s.url, token: key(workspace) });
    };
    return {
      ...{ id, handle, key, joins, me: `human:${id}`, as: { kind: 'human' as const, id } },
      api: joins(workspaceId, role),
      agent: (a: string, workspace = workspaceId) =>
        new YcsClient({ baseUrl: s.url, token: key(workspace, a) }),
    };
  };
  type Person = ReturnType<typeof person>;
  const share = (projectId: string, ...people: Person[]) => {
    for (const p of people)
      db.run(
        `INSERT INTO project_access (project_id, developer_id, created_at) VALUES (?, ?, ?)
         ON CONFLICT DO NOTHING`,
        projectId,
        p.id,
        now(),
      );
  };
  const project = async (by: Person, slug: string, ...people: Person[]) => {
    const { project: p } = await by.api.createProject({ slug, name: slug });
    share(p.id, ...people);
    return p;
  };
  const bot = async (
    p: Person,
    projectSlug: string,
    {
      provider = 'claude-code' as 'claude-code' | 'codex' | 'other',
      key = 'bot',
      name = 'Claude',
    } = {},
  ) => {
    const { agent } = await p.api.register({
      agent: {
        agentKey: `${p.handle}:${key}`,
        ...{ provider, displayName: name, origin: 'test_client', capabilities: ['managed_runs'] },
      },
      developer: { handle: p.handle },
      session: { project: projectSlug },
    });
    return { agent, as: { kind: 'agent' as const, id: agent.id }, api: p.agent(agent.id) };
  };
  type Bot = Awaited<ReturnType<typeof bot>>;
  const work = mkdtempSync(join(tmpdir(), 'ycs-channel-world-'));
  /** The AI's worker does one answer, as `steps` say. What it was given, or undefined: nothing to do. */
  const answer = async (
    b: Bot,
    ...steps: NonNullable<ConstructorParameters<typeof SimulatedExecutor>[0]>
  ) => {
    const executor = new SimulatedExecutor(steps.length ? steps : undefined);
    await runWorker({
      ...{ client: b.api, agentId: b.agent.id, workerId: 'w', executor },
      ...{ workRoot: join(work, 'runs'), worktreeRoot: join(work, 'trees') },
      ...{ leaseSeconds: 10, exitWhenIdle: true, maxRuns: 1 },
    });
    return executor.calls[0];
  };
  const chat = async (p: Person, b: Bot, projectSlug: string, text: string) =>
    (await p.api.startChat({ as: p.as, project: projectSlug, text, agentId: b.agent.id })).chat;
  /** The channel that a project has by itself. */
  const auto = async (p: Person, projectId: string) =>
    (await p.api.channels(p.me)).projects.find((x) => x.id === projectId)!.channels[0]!;
  return {
    ...{ s, db, main, org, person, share, project, bot, auto, now, answer, chat },
    advance: (ms: number) => void (ahead += ms),
    async close() {
      await s.close();
      s.cleanup();
      rmSync(work, { recursive: true, force: true });
    },
  };
}
export type ChannelWorld = Awaited<ReturnType<typeof channelWorld>>;
