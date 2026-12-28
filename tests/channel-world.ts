/** People of one organization with several projects and AIs, on a server with sign-in, for channels. */
import { newId } from '../packages/protocol/src';
import { addMember, createWorkspace, issueCredential } from '../packages/storage/src';
import { YcsClient } from '../packages/client/src';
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
  /** The channel that a project has by itself. */
  const auto = async (p: Person, projectId: string) =>
    (await p.api.channels(p.me)).projects.find((x) => x.id === projectId)!.channels[0]!;
  return {
    ...{ s, db, main, org, person, share, project, bot, auto, now },
    advance: (ms: number) => void (ahead += ms),
    async close() {
      await s.close();
      s.cleanup();
    },
  };
}
export type ChannelWorld = Awaited<ReturnType<typeof channelWorld>>;
