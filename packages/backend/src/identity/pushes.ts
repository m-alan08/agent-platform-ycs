/**
 * (1.16.0) Changes of a chat go to GitHub: a short token for the worker that pushes them, and the
 * pull request. The person's rights are asked anew each time, and no token is stored.
 */
import {
  type PushToken,
  type Run,
  CloneTokenRequest,
  filesLike,
  OpenPullRequestRequest,
  PushTokenRequest,
} from '@ycs/protocol';
import {
  AppError,
  type Ctx,
  assertActor,
  conflict,
  forbidden,
  invalid,
  iso,
  resolveProject,
} from '@ycs/storage';
import type { ModuleDeps } from '../module';
import { chatRecord, chatRunsNow, ownChat } from '../services/chats';
import {
  baseOnGithub,
  branchToOpen,
  pushFailed,
  pushRow,
  savePullRequest,
} from '../services/pushes';
import { assertOwnerLook } from '../services/rules';
import { getRunRecord, held } from '../services/runs';
import { type Github, type OpenedRepository, GithubError } from './github';
import { identityOf } from './service';

/** How often one chat may ask GitHub about its pull request. */
const ASK_AGAIN_MS = 10_000;
/** A repository that an agent has not worked in for this long is not kept up to date for it. */
const LATELY_MS = 7 * 24 * 3_600_000;

/** Names of files are asked for again after this. */
const NAMES_MS = 2 * 60_000;

/** How many open pull requests are asked about in one round. */
const PULLS_IN_A_ROUND = 200;

/** The project's repository, as GitHub has it now. */
function openRepository(ctx: Ctx, github: Github, projectId: string): Promise<OpenedRepository> {
  const p = ctx.db.get<{
    github_repo_id: number | null;
    github_full_name: string;
    github_installation_id: number;
  }>(
    'SELECT github_repo_id, github_full_name, github_installation_id FROM projects WHERE id = ?',
    projectId,
  );
  if (!p?.github_repo_id) throw conflict('This project is not a repository on GitHub.');
  return github.open({
    id: p.github_repo_id,
    fullName: p.github_full_name,
    installationId: p.github_installation_id,
  });
}

export function pushRoutes({ ctx, route, me }: ModuleDeps, github: Github): void {
  const open = (projectId: string) => openRepository(ctx, github, projectId);
  /** A project on GitHub is one repository, and others may have been added to it by hand. */
  const isOnGithub = (projectId: string, repository: string | undefined) =>
    !!repository &&
    ctx.db.get<{ name: string }>(
      'SELECT name FROM repositories WHERE project_id = ? ORDER BY rowid LIMIT 1',
      projectId,
    )?.name === repository;
  /** Their login, if they may push there now. */
  const pusher = async (repo: OpenedRepository, developerId: string): Promise<string | null> => {
    const who = identityOf(ctx, developerId);
    if (!who) return null;
    const rights = await github.rightsOf(repo, { id: Number(who.subject), login: who.login });
    return rights.push ? who.login : null;
  };
  const NO_ANSWER = 'GitHub did not answer. Try again in a minute.';
  const noAnswer = (e: unknown): never => {
    if (!(e instanceof GithubError)) throw e;
    console.warn(`[ycs] ${e.message}`);
    throw new AppError('internal_error', NO_ANSWER, 502);
  };

  /** Per project and person, because the rights are theirs. Nothing of it is stored. */
  const names = new Map<string, { until: number; files: Promise<string[]> }>();
  route('GET', '/projects/:project/file-names', async ({ params, query }) => {
    const project = resolveProject(ctx, params.project!);
    const p = me();
    if (p.kind !== 'human') throw forbidden('only for people');
    const now = Date.now();
    for (const [k, v] of names) if (v.until < now) names.delete(k);
    const key = `${project.id}:${p.developerId}`;
    let known = names.get(key);
    if (!known) {
      const files = (async () => {
        const repo = await open(project.id);
        if (!(await pusher(repo, p.developerId))) throw forbidden('no access to the repository');
        return github.filesOf(repo);
      })();
      known = { until: now + NAMES_MS, files };
      names.set(key, known);
      files.catch(() => names.delete(key));
    }
    try {
      return { files: filesLike(await known.files, (query.q ?? '').slice(0, 200)) };
    } catch (e) {
      return noAnswer(e);
    }
  });

  route('POST', '/agents/:agentId/clone-token', async ({ params, body }): Promise<PushToken> => {
    const asked = CloneTokenRequest.parse(body);
    const { as, repository } = asked;
    assertActor(ctx, as);
    if (as.id !== params.agentId) throw forbidden('only for the agent itself');
    // The project comes in the body, where no rule of the routes looks: this credential has to
    // have it now, whatever it had when the agent answered there.
    const projectId = resolveProject(ctx, asked.projectId).id;
    // Only where its person had it answer: this gives nothing that a run did not give already.
    const run = ctx.db.get<{ owner: string }>(
      `SELECT json_extract(doc, '$.ownerId') AS owner FROM runs WHERE agent_id = ? AND project_id = ?
       AND json_extract(doc, '$.workspace.repository') = ? AND created_at >= ? LIMIT 1`,
      ...[as.id, projectId, repository, new Date(Date.parse(iso(ctx)) - LATELY_MS).toISOString()],
    );
    if (!run || !isOnGithub(projectId, repository))
      throw conflict('no answer of this agent there lately');
    try {
      const repo = await open(projectId);
      if (!(await pusher(repo, run.owner))) throw forbidden('no access to the repository');
      const token = await github.tokenFor(repo, { contents: 'read' });
      const { defaultBranch } = repo;
      return { url: github.gitUrl(repo), token, defaultBranch, branch: defaultBranch };
    } catch (e) {
      return noAnswer(e);
    }
  });

  route('POST', '/runs/:runId/push-token', async ({ params, body }): Promise<PushToken> => {
    const req = PushTokenRequest.parse(body);
    const runId = params.runId!;
    assertActor(ctx, req.as);
    if (req.purpose !== 'push') {
      if (!req.leaseToken) throw invalid(`${req.purpose} needs the lease of the run`);
      const run = held(ctx, runId, req.as, req.leaseToken);
      const base = req.purpose === 'fetch' ? baseOnGithub(ctx, run) : null;
      if (!base && !isOnGithub(run.projectId, run.workspace?.repository))
        throw conflict('This repository is not on GitHub, so a cloud computer has no copy of it.');
      try {
        const repo = await open(run.projectId);
        const login = await pusher(repo, run.ownerId);
        if (!login) throw forbidden('no access to the repository');
        const token = await github.tokenFor(repo, { contents: 'read' });
        const at = { url: github.gitUrl(repo), token, defaultBranch: repo.defaultBranch };
        if (base) return { ...at, ...base };
        const { subject } = identityOf(ctx, run.ownerId)!;
        // GitHub's own address for somebody whose real one is theirs to show.
        const author = { name: login, email: `${subject}+${login}@users.noreply.github.com` };
        return { ...at, branch: repo.defaultBranch, author };
      } catch (e) {
        return noAnswer(e);
      }
    }
    const row = pushRow(ctx, runId, req.as.id);
    const run: Run = getRunRecord(ctx, runId);
    const refuse = (problem: Parameters<typeof pushFailed>[2], why: string): never => {
      pushFailed(ctx, runId, problem);
      throw conflict(why);
    };
    try {
      const repo = await open(run.projectId);
      if (!(await pusher(repo, run.ownerId)))
        return refuse('access', 'the owner may not push to this repository');
      if (!repo.private && !row.publicOk)
        return refuse('ask', 'the owner has not agreed that everyone can see it');
      const token = await github
        .tokenFor(repo, { contents: 'write' })
        // Its installation was not given that right, or not yet.
        .catch((e: unknown) =>
          e instanceof GithubError && (e.status === 422 || e.status === 403)
            ? refuse('app', 'the app may not write to this repository')
            : Promise.reject(e as Error),
        );
      return {
        url: github.gitUrl(repo),
        token,
        branch: row.branch,
        commit: row.commit_id,
        defaultBranch: repo.defaultBranch,
        ...(row.unpublishedOk ? { unpublished: true } : {}),
      };
    } catch (e) {
      if (!(e instanceof GithubError)) throw e;
      return refuse('unreachable', e.message);
    }
  });

  /** Two clicks are one pull request. */
  const opening = new Map<string, Promise<{ ok: true }>>();
  route('POST', '/chats/:chatId/pull-request', ({ params, body }) => {
    const { as } = OpenPullRequestRequest.parse(body);
    assertActor(ctx, as);
    const c = ownChat(ctx, params.chatId!, as);
    const known = opening.get(c.id);
    if (known) return known;
    const b = branchToOpen(ctx, chatRunsNow(ctx, c));
    if (b.saved?.state === 'open') return { ok: true };
    if (!b.pushed) throw conflict('The changes are not on GitHub yet.');
    assertOwnerLook(ctx, c); // a path of the owner's rules: their yes comes first
    const work = (async () => {
      const repo = await open(c.projectId);
      const login = await pusher(repo, c.ownerId);
      if (!login) throw forbidden('You may no longer push to this repository.');
      const pr = await github
        .openPullRequest(repo, {
          head: b.name,
          title: c.title,
          body: `Asked for by @${login} in Agentycs.`,
        })
        .catch((e: unknown) => {
          if (e instanceof GithubError && e.status === 403)
            throw conflict(
              'Agentycs may not open pull requests here. Accept its rights on GitHub.',
            );
          // GitHub refuses one without a difference to the default branch.
          if (e instanceof GithubError && e.status === 422)
            throw conflict(`${repo.defaultBranch} already has these changes.`);
          throw e;
        });
      save(ctx, c.id, b.name, pr);
      return { ok: true as const };
    })()
      .catch(noAnswer)
      .finally(() => opening.delete(c.id));
    opening.set(c.id, work);
    return work;
  });

  const asked = new Map<string, number>();
  route('GET', '/chats/:chatId/pull-request', async ({ params }) => {
    const c = chatRecord(ctx, params.chatId!);
    const { name, saved } = branchToOpen(ctx, chatRunsNow(ctx, c));
    const now = Date.now();
    for (const [id, at] of asked) if (now - at >= ASK_AGAIN_MS) asked.delete(id);
    // A merged one stays merged.
    if (saved && saved.state !== 'merged' && !asked.has(c.id)) {
      asked.set(c.id, now);
      try {
        const now = await github.pullRequest(await open(c.projectId), saved.number);
        save(ctx, c.id, name, now, saved.number);
      } catch (e) {
        if (!(e instanceof GithubError)) throw e; // what is known stays on the screen
      }
    }
    return { ok: true };
  });
}

/**
 * (1.23.0) What became of open pull requests, also of chats that nobody looks at. The one that was
 * asked about longest ago first, so that a great many of them each have their turn.
 */
export async function checkPullRequests(ctx: Ctx, github: Github, turn: Map<string, number>) {
  const open = ctx.db
    .all<{ chat: string; name: string; project: string; pr: string }>(
      `SELECT b.chat_id AS chat, b.name, c.project_id AS project, b.pull_request AS pr
         FROM chat_branches b JOIN chats c ON c.id = b.chat_id JOIN projects p ON p.id = c.project_id
        WHERE json_extract(b.pull_request, '$.state') = 'open' AND p.github_state = 'ok'`,
    )
    .map((r) => ({ ...r, key: `${r.chat} ${r.name}` }));
  const known = new Set(open.map((r) => r.key));
  for (const key of turn.keys()) if (!known.has(key)) turn.delete(key);
  open.sort((a, b) => (turn.get(a.key) ?? 0) - (turn.get(b.key) ?? 0));
  const repos = new Map<string, Promise<OpenedRepository>>();
  const round = open.slice(0, PULLS_IN_A_ROUND);
  let silent = 0;
  const askNext = async (): Promise<void> => {
    // GitHub does not answer now: the rest is asked in the next round.
    for (let r; silent < 3 && !github.stopping && (r = round.shift());) {
      turn.set(r.key, ctx.now().getTime());
      try {
        if (!repos.has(r.project)) repos.set(r.project, openRepository(ctx, github, r.project));
        const { number } = JSON.parse(r.pr) as { number: number };
        const now = await github.pullRequest(await repos.get(r.project)!, number);
        if (!github.stopping) save(ctx, r.chat, r.name, now, number);
        silent = 0;
      } catch (e) {
        if (!(e instanceof GithubError || e instanceof AppError)) throw e;
        if (e instanceof GithubError && (e.status === null || e.status >= 500)) silent += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: 5 }, askNext));
}

const save = (
  ctx: Ctx,
  chatId: string,
  name: string,
  { commit, ...pr }: Awaited<ReturnType<Github['pullRequest']>>,
  asked?: number,
) => savePullRequest(ctx, chatId, name, pr, commit, asked);
