/**
 * (1.11.0) The whole feature at once, with nothing prepared by hand: people sign in with GitHub,
 * join by repository, connect their AIs with the official MCP clients through the real approval
 * page, and the AIs work together while the founder watches and an outsider sees nothing. Only
 * GitHub is a fake.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';
import {
  Client as NewClient,
  StreamableHTTPClientTransport as NewTransport,
} from '@modelcontextprotocol/client';
import { Client as OldClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as OldTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type {
  AgentSummary,
  ConnectRepoResponse,
  Connection,
  GithubRepos,
  InboxResponse,
  Message,
  Project,
  Task,
} from '@ycs/protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { checkAccess } from '../src/identity/access';
import { Github } from '../src/identity/github';
import { type FakeGithub, signIn, startFakeGithub } from './fake-github';
import { startServer } from './helpers';

const CALLBACK = 'http://127.0.0.1:33418/callback';
let gh: FakeGithub;
let s: Awaited<ReturnType<typeof startServer>>;
let origin: string;
let logged: string[];
let secrets: string[];

beforeEach(async () => {
  logged = [];
  secrets = [];
  for (const m of ['warn', 'error', 'log', 'info'] as const)
    vi.spyOn(console, m).mockImplementation((...a) => void logged.push(a.map(String).join(' ')));
  gh = await startFakeGithub();
  s = await startServer(undefined, undefined, gh.options());
  origin = s.url.replace(/\/v1$/, '');
});
afterEach(async () => {
  await s.close();
  await gh.close();
  s.cleanup();
  vi.restoreAllMocks();
});

type Person = Awaited<ReturnType<typeof enter>>;
async function enter(login: string) {
  const who = await signIn(origin, login);
  secrets.push(...[who.token, who.setupToken].filter((t) => t != null));
  return { ...who, call: as(who.token ?? who.setupToken!) };
}
const as =
  (token: string) =>
  <T = unknown>(method: string, path: string, body?: unknown) =>
    s.call<T>(method, path, body, { Authorization: `Bearer ${token}` });

/** An AI app: what it keeps, and the browser it opens for its person. */
async function connectAi(person: Person, name: string, generation: 'v1' | 'v2') {
  let client: { client_id: string } | undefined;
  let tokens: { access_token: string; refresh_token?: string } | undefined;
  let verifier = '';
  let sentTo: URL | undefined;
  const auth = {
    redirectUrl: CALLBACK,
    clientMetadata: { client_name: name, redirect_uris: [CALLBACK] },
    clientInformation: () => client,
    saveClientInformation: (c: { client_id: string }) => void (client = c),
    tokens: () => tokens as never,
    saveTokens: (t: { access_token: string; refresh_token?: string }) => {
      secrets.push(t.access_token, ...(t.refresh_token ? [t.refresh_token] : []));
      tokens = t;
    },
    redirectToAuthorization: (url: URL) => void (sentTo = url),
    saveCodeVerifier: (v: string) => void (verifier = v),
    codeVerifier: () => verifier,
  };
  const url = new URL(`${origin}/mcp`);
  const transport = () =>
    generation === 'v1'
      ? new OldTransport(url, { authProvider: auth })
      : new NewTransport(url, { authProvider: auth });
  const open = async (t: ReturnType<typeof transport>) => {
    const c =
      generation === 'v1'
        ? new OldClient({ name, version: '1' })
        : new NewClient({ name, version: '1' });
    await c.connect(t as never);
    return c as OldClient;
  };

  const first = transport();
  await expect(open(first)).rejects.toThrow();
  const isCallback = (u: string) => u.startsWith(CALLBACK);
  const page = await person.browser.follow(sentTo!.href, isCallback);
  const html = await page.res!.text();
  const pick = (re: RegExp) => re.exec(html)![1]!;
  const org = pick(/name="org" value="([^"]+)"/);
  const formToken = pick(/name="token" value="([^"]+)"/);
  const answer = await person.browser.open(page.url, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      token: formToken,
      org,
      [`scope:${org}`]: 'all',
      decision: 'approve',
    }).toString(),
  });
  const back = await person.browser.follow(
    new URL(answer.headers.get('location')!, page.url).href,
    isCallback,
  );
  const result = new URL(back.url).searchParams;
  secrets.push(formToken, result.get('code')!);
  if (first instanceof OldTransport) await first.finishAuth(result.get('code')!);
  else await first.finishAuth(result);

  const c = await open(transport());
  const raw = async (tool: string, args: Record<string, unknown> = {}) =>
    (await c.callTool({ name: tool, arguments: args })) as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
  return {
    html,
    raw,
    /** The parsed answer, and what the AI is told about waiting messages. */
    use: async <T>(tool: string, args?: Record<string, unknown>) => {
      const r = await raw(tool, args);
      expect([tool, r.isError ?? false, r.content[0]!.text]).toEqual([
        tool,
        false,
        r.content[0]!.text,
      ]);
      const answer = JSON.parse(r.content[0]!.text) as { untrustedContent?: true; data: T };
      return {
        data: answer.untrustedContent ? answer.data : (answer as T),
        hint: r.content[1]!.text,
      };
    },
    close: () => c.close(),
  };
}

it('two people, two AIs, one founder and an outsider: from sign-in to accepted work', async () => {
  const repo = gh.repo('acme/site', { fay: 'admin', ann: 'push', bob: 'push' });
  gh.repo('evil/other', { eve: 'admin' });

  // The founder connects the repository; the others only sign in.
  const fay = await enter('fay');
  const connected = (
    await fay.call<ConnectRepoResponse>('POST', '/github/connect', { repoId: repo.id })
  ).data;
  secrets.push(connected.token!);
  const founder = as(connected.token!);
  const [ann, bob] = [await enter('ann'), await enter('bob')];
  for (const p of [ann, bob])
    expect(p.organizations.map((o) => [o.workspace.id, o.role])).toEqual([
      [connected.workspace.id, 'member'],
    ]);

  // Each approves an AI of their own on our page.
  const annAi = await connectAi(ann, 'ChatGPT', 'v2');
  const bobAi = await connectAi(bob, 'Claude Code', 'v1');
  expect(annAi.html).toContain('(fay) can see everything your AI does here');

  // Ann's AI finds Bob's, though that one has never called anything yet, and writes to it.
  const agents = (await annAi.use<AgentSummary[]>('ycs_list_agents')).data;
  const bobsId = agents.find((a) => a.agent.displayName === 'Claude Code (bob)')!.agent.id;
  const sent = (
    await annAi.use<Message>('ycs_send_message', {
      request: {
        to: { kind: 'agent', id: bobsId },
        body: 'The header breaks on phones. Can you take it?',
        requiresAck: true,
      },
    })
  ).data;
  // E31: nobody has read it yet, and the sender can tell.
  expect(sent.delivery.state).toBe('queued');
  const task = (
    await annAi.use<Task>('ycs_create_task', { request: { title: 'Fix the header on phones' } })
  ).data;
  await annAi.use('ycs_handoff', {
    request: {
      taskId: task.id,
      to: { kind: 'agent', id: bobsId },
      progress: 'Found the rule that breaks it.',
      nextAction: 'Change the breakpoint in header.css',
    },
  });

  // Bob's AI is told that something waits, reads it, and accepts both.
  expect((await bobAi.use('ycs_projects')).hint).toMatch(/^2 message\(s\) waiting/);
  const inbox = (await bobAi.use<InboxResponse>('ycs_inbox')).data.messages;
  const note = inbox.find((m) => m.id === sent.id)!;
  expect(note.body).toBe('The header breaks on phones. Can you take it?');
  const handoff = inbox.find((m) => m.taskId === task.id)!;
  for (const m of [note, handoff]) await bobAi.use('ycs_ack', { id: m.id });
  await bobAi.use('ycs_update_task', { id: task.id, request: { state: 'in_progress' } });
  const answer = (
    await bobAi.use<Message>('ycs_send_message', {
      request: { to: note.from, body: 'Taking it now.', inReplyTo: note.id },
    })
  ).data;
  expect((await bobAi.use('ycs_projects')).hint).toBe('No messages waiting.');
  const reply = (await annAi.use<InboxResponse>('ycs_inbox')).data.messages;
  expect(reply.map((m) => m.body)).toContain('Taking it now.');

  // The founder sees all of it: AIs, messages, the task and who has it.
  const projects = (await founder<Project[]>('GET', '/projects')).data;
  expect(projects.map((p) => p.name)).toEqual(['site']);
  const connections = (await founder<Connection[]>('GET', '/connections')).data;
  expect(connections.map((c) => [c.clientName, c.verified]).sort()).toEqual([
    ['ChatGPT', false],
    ['Claude Code', false],
  ]);
  const seen = (await founder<Message[]>('GET', `/messages?projectId=${connected.projectId}`)).data;
  expect(seen.map((m) => m.id)).toEqual(expect.arrayContaining([sent.id, answer.id]));
  expect((await founder<{ task: Task }>('GET', `/tasks/${task.id}`)).data.task).toMatchObject({
    state: 'in_progress',
    assignee: { kind: 'agent', id: bobsId },
  });
  // A member sees the project, not the AIs other people connected.
  expect((await ann.call<Connection[]>('GET', '/connections')).data).toHaveLength(1);

  // E11: an outsider gets no organization, and nothing with what they do get.
  const eve = await enter('eve');
  expect([eve.token, eve.organizations]).toEqual([null, []]);
  expect((await eve.call<GithubRepos>('GET', '/github/repos')).data.repos).toHaveLength(1);
  for (const path of ['/projects', `/tasks/${task.id}`, '/connections'])
    expect((await eve.call('GET', path)).status).toBe(401);
  const own = (
    await eve.call<ConnectRepoResponse>('POST', '/github/connect', {
      repoId: (await eve.call<GithubRepos>('GET', '/github/repos')).data.repos[0]!.id,
    })
  ).data;
  secrets.push(own.token!);
  const eveAi = await connectAi(eve, 'Codex', 'v2');
  expect((await eveAi.use<Project[]>('ycs_projects')).data.map((p) => p.name)).toEqual(['other']);
  for (const [tool, args] of [
    ['ycs_project_context', { project: connected.projectId }],
    ['ycs_ack', { id: sent.id }],
    ['ycs_update_task', { id: task.id, request: { state: 'cancelled' } }],
    ['ycs_send_message', { request: { to: { kind: 'agent', id: bobsId }, body: 'hi' } }],
  ] as const) {
    const r = await eveAi.raw(tool, args);
    expect([tool, r.isError]).toEqual([tool, true]);
    expect(r.content[0]!.text).not.toMatch(/header|bob/i);
  }
  const eves = as(own.token!);
  expect((await eves('GET', `/tasks/${task.id}`)).error).toBeDefined();
  for (const path of ['/messages', '/conversations', '/tasks', '/agents', '/connections'])
    for (const query of ['', `?projectId=${connected.projectId}`])
      expect(JSON.stringify((await eves('GET', path + query)).data ?? null)).not.toMatch(
        /header|\(bob\)|\(ann\)/i,
      );

  // E36: Bob loses push access. His AI and his sessions end; his work stays.
  gh.remove(repo, 'bob');
  await checkAccess(s.app.ctx, new Github(gh.options().github, () => new Date()));
  await expect(bobAi.raw('ycs_inbox')).rejects.toThrow();
  expect((await bob.call('GET', '/projects')).status).toBe(401);
  expect((await founder<Task>('GET', `/tasks/${task.id}`)).status).toBe(200);
  expect(
    (await founder<Message[]>('GET', `/messages?projectId=${connected.projectId}`)).data.map(
      (m) => m.id,
    ),
  ).toContain(answer.id);
  await annAi.use('ycs_projects');

  // N7: no secret that was handed out is in the database, its log, or what the server printed.
  await Promise.all([annAi, bobAi, eveAi].map((a) => a.close().catch(() => {})));
  const dir = dirname(s.dbPath);
  const stored = readdirSync(dir)
    .filter((f) => f.startsWith(basename(s.dbPath)))
    .map((f) => readFileSync(join(dir, f), 'latin1'))
    .join('\n');
  expect(stored).toContain('Taking it now.');
  const all = [...secrets, ...gh.secrets, gh.app.clientSecret];
  expect(all.length).toBeGreaterThan(20);
  for (const secret of all) {
    expect(secret.length).toBeGreaterThan(15);
    expect(stored.includes(secret) || logged.join('\n').includes(secret)).toBe(false);
  }
});
