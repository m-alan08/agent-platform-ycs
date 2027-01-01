/**
 * The GitHub App's requests (REST 2026-03-10). A person's token is used while they sign in and
 * then dropped; everything later is asked with the app's own key.
 */
import { createHash, sign } from 'node:crypto';
import type { ChatPullRequest } from '@ycs/protocol';
import { z } from 'zod';
import type { AppOptions } from '../app';

export const GITHUB_WEB = 'https://github.com';
const GITHUB_API = 'https://api.github.com';
const TIMEOUT_MS = 10_000;
const PER_PAGE = 100;

/** Never carries a token, a code or a query string: it is logged. */
export class GithubError extends Error {
  /** `status` is null when GitHub did not answer, or not in the way it documents. */
  constructor(
    readonly status: number | null,
    what: string,
  ) {
    super(`GitHub: ${what}`);
  }
}

const Account = z.object({ id: z.number().int().positive(), login: z.string().min(1) });
const Repository = z.object({
  id: z.number().int().positive(),
  full_name: z.string(),
  private: z.boolean(),
  owner: Account,
  default_branch: z.string().min(1).optional(),
});
const PullRequest = z.object({
  number: z.number().int(),
  html_url: z.string(),
  state: z.enum(['open', 'closed']),
  /** Only when one is read by its number. */
  merged: z.boolean().optional(),
  merged_at: z.string().nullish(),
  /** Not in a list. */
  additions: z.number().int().optional(),
  deletions: z.number().int().optional(),
  head: z.object({ sha: z.string() }),
  /** Null while GitHub works it out. Not in a list. */
  mergeable: z.boolean().nullish(),
});
const CheckRuns = z.object({
  check_runs: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullish(),
      output: z.object({ title: z.string().nullish(), summary: z.string().nullish() }).nullish(),
    }),
  ),
});
const ReviewComments = z.array(
  z.object({
    id: z.number().int(),
    in_reply_to_id: z.number().int().nullish(),
    user: z.object({ login: z.string() }).nullable(),
    body: z.string(),
    path: z.string().nullish(),
    line: z.number().int().nullish(),
  }),
);
const Issue = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  html_url: z.string(),
  state: z.string(),
  body: z.string().nullish(),
  /** GitHub lists pull requests among the issues, with this. */
  pull_request: z.unknown().optional(),
});
/** How many pages of open issues are read: the newest three hundred. */
const ISSUE_PAGES = 3;
/** A check that ended in one of these needs somebody. `cancelled` and `skipped` do not. */
const FAILED = new Set(['failure', 'timed_out', 'action_required', 'startup_failure']);
const Permissions = z.object({ push: z.boolean(), admin: z.boolean() });

export interface GithubUser {
  id: number;
  login: string;
  name: string | null;
}
export interface GithubRepository {
  id: number;
  fullName: string;
  private: boolean;
  defaultBranch: string;
  ownerId: number;
  ownerLogin: string;
}
export interface Rights {
  push: boolean;
  admin: boolean;
}
export interface Collaborator {
  id: number;
  login: string;
  rights: Rights;
  bot: boolean;
}
/** A repository the app may look at, with a token that reaches only that one. */
export interface OpenedRepository extends GithubRepository {
  installationId: number;
  token: string;
}

const repositoryOf = (r: z.infer<typeof Repository>): GithubRepository => ({
  id: r.id,
  fullName: r.full_name,
  private: r.private,
  defaultBranch: r.default_branch ?? 'main',
  ownerId: r.owner.id,
  ownerLogin: r.owner.login,
});
export interface GithubPullRequest extends ChatPullRequest {
  /** What its branch is at, or was when it was closed. */
  commit: string;
}
/** What GitHub says of an open pull request beyond its state. All of the text is other people's. */
export interface PullRequestNeeds {
  /** None: the commit has no checks, or the app may not read them. */
  checks?: {
    state: NonNullable<ChatPullRequest['checks']>['state'];
    /** What the check says of itself, if anything: a title and the start of its summary. */
    failing: Array<{ name: string; says: string }>;
    /** Some are still running. */
    running: boolean;
  };
  /** Review comments in threads whose last word is not one of `own`. */
  comments: Array<{
    id: number;
    author: string;
    path: string | null;
    line: number | null;
    body: string;
  }>;
}
/** An issue of a repository. Title and text are other people's. */
export interface GithubIssue {
  number: number;
  title: string;
  url: string;
  body: string;
  open: boolean;
}
const issueOf = (i: z.infer<typeof Issue>): GithubIssue => ({
  number: i.number,
  title: i.title,
  url: i.html_url,
  body: i.body ?? '',
  open: i.state === 'open',
});
/** The installation was not given the right that was asked for, or not yet. */
export const lacksRight = (e: unknown) =>
  e instanceof GithubError && (e.status === 422 || e.status === 403);
const pullRequestOf = (p: z.infer<typeof PullRequest>): GithubPullRequest => ({
  number: p.number,
  url: p.html_url,
  state: p.state === 'open' ? 'open' : p.merged || p.merged_at ? 'merged' : 'closed',
  commit: p.head.sha,
  // Absent while GitHub has not worked it out.
  ...(p.state === 'open' && typeof p.mergeable === 'boolean' ? { conflicts: !p.mergeable } : {}),
  ...(p.additions === undefined ? {} : { additions: p.additions }),
  ...(p.deletions === undefined ? {} : { deletions: p.deletions }),
});
const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
const repoPath = (fullName: string) =>
  `/repos/${fullName.split('/').map(encodeURIComponent).join('/')}`;

const Created = z.object({
  id: z.number().int().positive(),
  slug: z.string().min(1),
  client_id: z.string().min(1),
  /** In GitHub's example but not in its description, so it may be missing. */
  client_secret: z.string().min(1).nullish(),
  pem: z.string().min(1),
});
/** The App that was just made from our manifest. The code works once, for an hour. */
export async function appFromManifest(code: string, apiUrl = GITHUB_API) {
  const { body } = await ask(
    `${apiUrl}/app-manifests/${encodeURIComponent(code)}/conversions`,
    Created,
    { body: {}, what: 'POST /app-manifests/…/conversions' }, // the code is a secret
  );
  return body;
}

export class Github {
  private readonly web: string;
  private readonly api: string;
  private readonly stopped = new AbortController();

  constructor(
    private readonly app: NonNullable<AppOptions['github']>,
    private readonly now: () => Date,
  ) {
    this.web = app.webUrl ?? GITHUB_WEB;
    this.api = app.apiUrl ?? GITHUB_API;
  }

  /** Requests under way fail at once. */
  stop() {
    this.stopped.abort();
  }
  get stopping() {
    return this.stopped.signal.aborted;
  }

  get installUrl() {
    return `${this.web}/apps/${encodeURIComponent(this.app.slug)}/installations/new`;
  }

  authorizeUrl(o: { state: string; verifier: string; redirectUri: string }): string {
    const query = new URLSearchParams({
      client_id: this.app.clientId,
      redirect_uri: o.redirectUri,
      state: o.state,
      code_challenge: challengeOf(o.verifier),
      code_challenge_method: 'S256',
    });
    return `${this.web}/login/oauth/authorize?${query}`;
  }

  async userToken(o: { code: string; verifier: string; redirectUri: string }): Promise<string> {
    const { body } = await this.request(
      `${this.web}/login/oauth/access_token`,
      // A refused code is an answer with status 200 and an `error` instead of the token.
      z.object({ access_token: z.string().min(1) }),
      {
        body: {
          client_id: this.app.clientId,
          client_secret: this.app.clientSecret,
          code: o.code,
          redirect_uri: o.redirectUri,
          code_verifier: o.verifier,
        },
      },
    );
    return body.access_token;
  }

  async user(token: string): Promise<GithubUser> {
    const { body } = await this.request(
      `${this.api}/user`,
      Account.extend({ name: z.string().nullish() }),
      { token },
    );
    return { id: body.id, login: body.login, name: body.name ?? null };
  }

  /** Every repository the app is installed on that this person has been given access to. */
  async userRepositories(
    token: string,
  ): Promise<Array<GithubRepository & Rights & { installationId: number }>> {
    const installations = await this.pages(
      `${this.api}/user/installations`,
      z.object({
        installations: z.array(
          z.object({ id: z.number().int(), suspended_at: z.string().nullish() }),
        ),
      }),
      (b) => b.installations,
      token,
    );
    const lists = await Promise.all(
      installations
        .filter((i) => !i.suspended_at)
        .map(async (i) => {
          const repos = await this.pages(
            `${this.api}/user/installations/${i.id}/repositories`,
            z.object({ repositories: z.array(Repository.extend({ permissions: Permissions })) }),
            (b) => b.repositories,
            token,
          );
          return repos.map((r) => ({
            ...repositoryOf(r),
            push: r.permissions.push,
            admin: r.permissions.admin,
            installationId: i.id,
          }));
        }),
    );
    return lists.flat();
  }

  /**
   * A repository by its numeric id. It keeps that through a rename or a move to another account,
   * and `installationId` is only where it was last seen. Fails when the app is not installed on it.
   */
  async open(repo: {
    id: number;
    fullName: string;
    installationId: number;
  }): Promise<OpenedRepository> {
    try {
      return await this.openIn(repo.installationId, repo.id);
    } catch (e) {
      // Gone, or without this repository: the app may have been installed again since.
      if (!(e instanceof GithubError && (e.status === 404 || e.status === 422))) throw e;
    }
    const { body } = await this.request(
      `${this.api}${repoPath(repo.fullName)}/installation`,
      z.object({ id: z.number().int() }),
      { token: this.appToken() },
    );
    return this.openIn(body.id, repo.id);
  }

  private async openIn(installationId: number, repoId: number): Promise<OpenedRepository> {
    const { body } = await this.request(
      `${this.api}/app/installations/${installationId}/access_tokens`,
      z.object({ token: z.string().min(1) }),
      {
        token: this.appToken(),
        body: { repository_ids: [repoId], permissions: { metadata: 'read' } },
      },
    );
    const list = await this.request(
      `${this.api}/installation/repositories`,
      z.object({ repositories: z.array(Repository) }),
      { token: body.token },
    );
    const found = list.body.repositories.find((r) => r.id === repoId);
    if (!found) throw new GithubError(404, 'repository not visible to the app');
    return { ...repositoryOf(found), installationId, token: body.token };
  }

  /** (1.16.0) A token for this one repository with these rights, for at most an hour. */
  async tokenFor(repo: OpenedRepository, permissions: Record<string, 'read' | 'write'>) {
    const { body } = await this.request(
      `${this.api}/app/installations/${repo.installationId}/access_tokens`,
      z.object({ token: z.string().min(1) }),
      { token: this.appToken(), body: { repository_ids: [repo.id], permissions } },
    );
    return body.token;
  }

  /** Where git finds it. The token goes separately. */
  gitUrl(repo: GithubRepository): string {
    return `${this.web}/${repo.fullName}.git`;
  }

  /** (1.22.0) The names of all files on the default branch. Of a very large one, as many as GitHub lists. */
  async filesOf(repo: OpenedRepository): Promise<string[]> {
    const token = await this.tokenFor(repo, { contents: 'read' });
    const { body } = await this.request(
      `${this.api}${repoPath(repo.fullName)}/git/trees/${encodeURIComponent(repo.defaultBranch)}?recursive=1`,
      z.object({ tree: z.array(z.object({ path: z.string(), type: z.string() })) }),
      { token },
    );
    return body.tree.flatMap((t) => (t.type === 'blob' ? [t.path] : []));
  }

  /** Opens one, or finds the one that is open for this branch already. */
  async openPullRequest(
    repo: OpenedRepository,
    o: { head: string; title: string; body: string },
  ): Promise<GithubPullRequest> {
    const token = await this.tokenFor(repo, { contents: 'read', pull_requests: 'write' });
    const pulls = `${this.api}${repoPath(repo.fullName)}/pulls`;
    try {
      const { body } = await this.request(pulls, PullRequest, {
        token,
        body: { title: o.title, body: o.body, head: o.head, base: repo.defaultBranch },
      });
      return pullRequestOf(body);
    } catch (e) {
      if (!(e instanceof GithubError && e.status === 422)) throw e;
      const query = new URLSearchParams({ head: `${repo.ownerLogin}:${o.head}`, state: 'open' });
      const { body } = await this.request(`${pulls}?${query}`, z.array(PullRequest), { token });
      if (!body[0]) throw e;
      return pullRequestOf(body[0]);
    }
  }

  async pullRequest(repo: OpenedRepository, number: number): Promise<GithubPullRequest> {
    const token = await this.tokenFor(repo, { pull_requests: 'read' });
    const { body } = await this.request(
      `${this.api}${repoPath(repo.fullName)}/pulls/${number}`,
      PullRequest,
      { token },
    );
    return pullRequestOf(body);
  }

  /**
   * The open issues of a repository, newest first, without its pull requests. Needs the app's right
   * to read issues (`issues: read`): without it this fails in a way that `lacksRight` knows.
   */
  async issuesOf(repo: OpenedRepository): Promise<GithubIssue[]> {
    const token = await this.tokenFor(repo, { issues: 'read' });
    const all = await this.pages(
      `${this.api}${repoPath(repo.fullName)}/issues`,
      z.array(Issue),
      (b) => b,
      token,
      ISSUE_PAGES,
    );
    return all.filter((i) => i.pull_request === undefined).map(issueOf);
  }

  /** One issue by its number, open or not. Null: there is none, or it is a pull request. */
  async issue(repo: OpenedRepository, number: number): Promise<GithubIssue | null> {
    const token = await this.tokenFor(repo, { issues: 'read' });
    try {
      const { body } = await this.request(
        `${this.api}${repoPath(repo.fullName)}/issues/${number}`,
        Issue,
        { token },
      );
      return body.pull_request === undefined ? issueOf(body) : null;
    } catch (e) {
      // 410: it was deleted.
      if (e instanceof GithubError && (e.status === 404 || e.status === 410)) return null;
      throw e;
    }
  }

  /**
   * The checks of a commit and the review comments of a pull request that nobody of `own` (logins)
   * answered. Checks need the app's right to read them (`checks: read`); without it there are none
   * here, and the rest is as good as before. GitHub's REST does not say whether a thread was
   * resolved, so a resolved one without an answer still counts.
   */
  async needsOf(
    repo: OpenedRepository,
    number: number,
    commit: string,
    own: string[],
  ): Promise<PullRequestNeeds> {
    const path = `${this.api}${repoPath(repo.fullName)}`;
    let token: string;
    let checks: PullRequestNeeds['checks'];
    try {
      token = await this.tokenFor(repo, { pull_requests: 'read', checks: 'read' });
      const runs = await this.pages(
        `${path}/commits/${encodeURIComponent(commit)}/check-runs`,
        CheckRuns,
        (b) => b.check_runs,
        token,
      );
      const failing = runs
        .filter((r) => r.status === 'completed' && FAILED.has(r.conclusion ?? ''))
        .map((r) => ({
          name: r.name,
          says: [r.output?.title, r.output?.summary].filter(Boolean).join('\n'),
        }));
      const running = runs.some((r) => r.status !== 'completed');
      if (runs.length)
        checks = {
          state: failing.length ? 'failing' : running ? 'running' : 'passing',
          failing,
          running,
        };
    } catch (e) {
      // The installation was not given that right, or not yet.
      if (!(e instanceof GithubError && (e.status === 422 || e.status === 403))) throw e;
      token = await this.tokenFor(repo, { pull_requests: 'read' });
    }
    const all = await this.pages(
      `${path}/pulls/${number}/comments`,
      ReviewComments,
      (b) => b,
      token,
    );
    const mine = new Set([...own, `${this.app.slug}[bot]`].map((l) => l.toLowerCase()));
    // A thread is its first comment and the answers to that one.
    const last = new Map<number, (typeof all)[number]>();
    for (const c of all) last.set(c.in_reply_to_id ?? c.id, c);
    const open = new Set(
      [...last].flatMap(([thread, c]) =>
        mine.has((c.user?.login ?? '').toLowerCase()) ? [] : [thread],
      ),
    );
    const comments = all
      .filter(
        (c) => open.has(c.in_reply_to_id ?? c.id) && !mine.has((c.user?.login ?? '').toLowerCase()),
      )
      .map((c) => ({
        id: c.id,
        author: c.user?.login ?? 'somebody',
        path: c.path ?? null,
        line: c.line ?? null,
        body: c.body,
      }));
    return { ...(checks ? { checks } : {}), comments };
  }

  /**
   * What people may do in a repository, by numeric user id. GitHub documents the list for an app
   * that reads metadata, but also asks for write access; if it refuses, `known` are asked one by one.
   */
  async rightsIn(
    repo: OpenedRepository,
    known: Array<{ id: number; login: string }>,
  ): Promise<Map<number, Rights>> {
    try {
      return new Map((await this.collaborators(repo)).map((p) => [p.id, p.rights]));
    } catch (e) {
      if (!(e instanceof GithubError && e.status === 403)) throw e;
    }
    const people = new Map<number, Rights>();
    for (const who of known) people.set(who.id, await this.rightsOf(repo, who));
    return people;
  }

  /** Everybody with access. Somebody who has not accepted GitHub's invitation is not among them. */
  async collaborators(repo: OpenedRepository): Promise<Collaborator[]> {
    const people = await this.pages(
      `${this.api}${repoPath(repo.fullName)}/collaborators`,
      z.array(
        z.object({
          ...{ id: z.number().int(), login: z.string(), permissions: Permissions },
          type: z.string().optional(),
        }),
      ),
      (b) => b,
      repo.token,
    );
    return people.map(({ id, login, type, permissions }) => ({
      ...{ id, login, rights: permissions },
      bot: type === 'Bot' || login.endsWith('[bot]'),
    }));
  }

  /** What one person may do in a repository now. A login can pass to somebody else, an id cannot. */
  async rightsOf(repo: OpenedRepository, person: { id: number; login: string }): Promise<Rights> {
    try {
      const { body } = await this.request(
        `${this.api}${repoPath(repo.fullName)}/collaborators/${encodeURIComponent(person.login)}/permission`,
        z.object({
          permission: z.string(),
          user: z.object({ id: z.number().int() }).nullable(),
        }),
        { token: repo.token },
      );
      const known = body.user?.id === person.id;
      const admin = known && body.permission === 'admin';
      return { admin, push: admin || (known && body.permission === 'write') };
    } catch (e) {
      if (e instanceof GithubError && e.status === 404) return { push: false, admin: false };
      throw e;
    }
  }

  /** Signs in as the app itself, for at most ten minutes. */
  private appToken(): string {
    const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const at = Math.floor(this.now().getTime() / 1000);
    const data = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({
      iat: at - 60, // GitHub's clock may be behind ours
      exp: at + 8 * 60,
      iss: this.app.appId,
    })}`;
    return `${data}.${sign('RSA-SHA256', Buffer.from(data), this.app.privateKey).toString('base64url')}`;
  }

  private async pages<B, T>(
    url: string,
    schema: z.ZodType<B>,
    itemsOf: (body: B) => T[],
    token: string,
    /** At most so many pages. */
    most = Infinity,
  ): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; ; page++) {
      const { body, more } = await this.request(
        `${url}?per_page=${PER_PAGE}&page=${page}`,
        schema,
        { token },
      );
      const items = itemsOf(body);
      all.push(...items);
      if (!items.length || (!more && items.length < PER_PAGE) || page >= most) return all;
    }
  }

  private request<T>(url: string, schema: z.ZodType<T>, o: { token?: string; body?: object }) {
    return ask(url, schema, { ...o, stopped: this.stopped.signal });
  }
}

async function ask<T>(
  url: string,
  schema: z.ZodType<T>,
  o: { token?: string; body?: object; stopped?: AbortSignal; what?: string },
): Promise<{ body: T; more: boolean }> {
  const what = o.what ?? `${o.body ? 'POST' : 'GET'} ${new URL(url).pathname}`;
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, {
      method: o.body ? 'POST' : 'GET',
      headers: {
        // Only the sign-in address, which is not part of the API, answers a form without it.
        Accept: url.includes('/login/oauth/') ? 'application/json' : 'application/vnd.github+json',
        'User-Agent': 'agentycs',
        'X-GitHub-Api-Version': '2026-03-10',
        ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}),
        ...(o.body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(o.body ? { body: JSON.stringify(o.body) } : {}),
      signal: AbortSignal.any([...(o.stopped ? [o.stopped] : []), AbortSignal.timeout(TIMEOUT_MS)]),
    });
    text = await res.text();
  } catch {
    throw new GithubError(null, `no answer to ${what}`);
  }
  if (!res.ok) throw new GithubError(res.status, `${res.status} for ${what}`);
  try {
    return {
      body: schema.parse(JSON.parse(text)),
      more: /rel="next"/.test(res.headers.get('link') ?? ''),
    };
  } catch {
    // Not the parser's own message: it can quote the answer, and that may hold a token.
    throw new GithubError(null, `unexpected answer to ${what}`);
  }
}
