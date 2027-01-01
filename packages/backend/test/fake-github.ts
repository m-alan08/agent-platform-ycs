/**
 * A GitHub to test against: the sign-in pages and the few REST endpoints the platform uses, with
 * the documented shapes, paging and refusals (REST 2026-03-10). People, repositories and
 * permissions can be changed at any time. A repository with a folder of its own (`serve`) also speaks
 * git, by git's own server. Nothing here reaches the network.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { SignInResponse } from '@ycs/protocol';

export type FakeRole = 'admin' | 'maintain' | 'push' | 'triage' | 'pull';
export interface FakeAccount {
  id: number;
  login: string;
  name: string | null;
}
export interface FakeRepo {
  id: number;
  name: string;
  owner: FakeAccount;
  private: boolean;
  /** Whether the GitHub App may look at it. */
  installed: boolean;
  /** Account id → role. */
  people: Map<number, FakeRole>;
  defaultBranch: string;
  /** Names of its files, where no `dir` has them. */
  files?: string[];
  /** The bare repository that git pushes to. */
  dir?: string;
  pulls: FakePull[];
  /** Read only by an installation with `issues: read`. Pull requests are listed among them. */
  issues: FakeIssue[];
}
export interface FakeIssue {
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
}
export interface FakePull {
  number: number;
  title: string;
  body: string;
  head: string;
  base: string;
  state: 'open' | 'merged' | 'closed';
  /** Check runs of its newest commit. Read only by an installation with `checks: read`. */
  checks?: Array<{
    name: string;
    status: 'queued' | 'in_progress' | 'completed';
    conclusion?: string;
    output?: { title?: string; summary?: string };
  }>;
  /** Review comments, oldest first. `replyTo`: the id of the comment its thread begins with. */
  comments?: Array<{
    id: number;
    login: string;
    body: string;
    path?: string;
    line?: number;
    replyTo?: number;
  }>;
  /** False: it conflicts with its base. Null: GitHub has not worked it out. */
  mergeable?: boolean | null;
}
interface Installation {
  id: number;
  /** What its owner agreed to. */
  rights: Record<string, string>;
  account: FakeAccount;
  suspended: boolean;
}
/** An HTTP status to answer with, or `drop` to hang up without one. */
export type FakeFailure = number | 'drop';

const rights = (role: FakeRole | undefined) => ({
  admin: role === 'admin',
  maintain: role === 'admin' || role === 'maintain',
  push: role === 'admin' || role === 'maintain' || role === 'push',
  triage: !!role && role !== 'pull',
  pull: !!role,
});
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

export class FakeGithub {
  readonly app = {
    appId: '4711',
    slug: 'agentycs-test',
    clientId: 'Iv1.fake',
    clientSecret: 'fake-client-secret-value',
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
  /** Who is signed in to GitHub in a browser that does not say (see `signIn`). */
  browser: FakeAccount | null = null;
  /** Whether people press "Cancel" on the authorization page. */
  cancels = false;
  /** Lets a request fail, or wait for a promise: `fail = (what) => (what.includes('/collaborators') ? 500 : undefined)`. */
  fail: (what: string) => FakeFailure | undefined | Promise<undefined> = () => undefined;
  /** Answers the collaborator list as if it were empty or cut off, for as long as it is set. */
  collaboratorsShown: number | null = null;
  /** What the last app was asked to be, and whether GitHub tells its client secret (1.16.0). */
  manifest: Record<string, unknown> | null = null;
  tellsSecret = true;
  /** Every request so far, as "GET /path". */
  readonly requests: string[] = [];
  /** Every secret handed out, to check that none is stored or logged. */
  readonly secrets: string[] = [];

  private nextId = 1000;
  private origin = '';
  private readonly accounts: FakeAccount[] = [];
  private readonly repos: FakeRepo[] = [];
  private readonly oldNames = new Map<string, FakeRepo>();
  private readonly installations: Installation[] = [];
  private readonly codes = new Map<
    string,
    { person: FakeAccount; challenge: string; redirectUri: string }
  >();
  private readonly manifestCodes = new Set<string>();
  private readonly userTokens = new Map<string, FakeAccount>();
  private readonly appTokens = new Map<
    string,
    { installation: Installation; repos: number[]; rights: Record<string, string> }
  >();
  private readonly server = createServer((req, res) => void this.answer(req, res));

  async start(): Promise<this> {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }
  close(): Promise<void> {
    return new Promise((r) => {
      this.server.close(() => r());
      this.server.closeAllConnections();
    });
  }
  get url() {
    return this.origin;
  }
  /** Options for `createApp` (and `startServer`) that make this the GitHub people sign in with. */
  options(dashboardUrl = 'http://localhost:3317') {
    return {
      auth: 'required' as const,
      github: { ...this.app, webUrl: this.origin, apiUrl: `${this.origin}/api` },
      dashboardUrl,
    };
  }

  /** Options for a server whose app is still to be made on its setup page. */
  setup(keysFile: string) {
    return { keysFile, webUrl: this.origin, apiUrl: `${this.origin}/api` };
  }

  // --- the world

  /** A person or an organization; the same login gives the same account. */
  account(login: string, name: string | null = null): FakeAccount {
    let a = this.accounts.find((x) => x.login === login);
    if (!a) this.accounts.push((a = { id: this.nextId++, login, name }));
    return a;
  }
  /** A repository "owner/name" the app is installed on. A person who owns one is its admin. */
  repo(
    fullName: string,
    people: Record<string, FakeRole> = {},
    o: { private?: boolean; installed?: boolean } = {},
  ): FakeRepo {
    const [owner, name] = fullName.split('/') as [string, string];
    const repo: FakeRepo = {
      id: this.nextId++,
      name,
      owner: this.account(owner),
      private: o.private ?? true,
      installed: o.installed ?? true,
      people: new Map(),
      defaultBranch: 'main',
      pulls: [],
      issues: [],
    };
    for (const [login, role] of Object.entries(people)) this.allow(repo, login, role);
    this.repos.push(repo);
    if (repo.installed) this.install(repo.owner);
    return repo;
  }
  /** An issue of the repository, open unless it says otherwise. */
  issue(
    repo: FakeRepo,
    title: string,
    body: string | null = null,
    state: FakeIssue['state'] = 'open',
  ) {
    const issue: FakeIssue = { number: this.nextId++, title, body, state };
    repo.issues.push(issue);
    return issue;
  }
  allow(repo: FakeRepo, login: string, role: FakeRole) {
    repo.people.set(this.account(login).id, role);
  }
  remove(repo: FakeRepo, login: string) {
    repo.people.delete(this.account(login).id);
  }
  rename(repo: FakeRepo, name: string) {
    this.oldNames.set(this.fullName(repo), repo);
    repo.name = name;
  }
  /** The app has to be installed on the new account to go on seeing it. */
  transfer(repo: FakeRepo, owner: string, o: { installed?: boolean } = {}) {
    this.oldNames.set(this.fullName(repo), repo);
    repo.owner = this.account(owner);
    repo.installed = o.installed ?? true;
    if (repo.installed) this.install(repo.owner);
  }
  install(account: FakeAccount): Installation {
    let i = this.installations.find((x) => x.account === account);
    if (!i)
      this.installations.push(
        (i = {
          ...{ id: this.nextId++, account, suspended: false },
          rights: { metadata: 'read', contents: 'write', pull_requests: 'write' },
        }),
      );
    return i;
  }
  uninstall(login: string) {
    const at = this.installations.findIndex((x) => x.account.login === login);
    if (at >= 0) this.installations.splice(at, 1);
  }

  /** Let git push to and fetch from this repository, which is kept in `dir`. */
  serve(repo: FakeRepo, dir: string) {
    execFileSync('git', ['init', '-q', '--bare', '-b', repo.defaultBranch, dir]);
    execFileSync('git', ['config', 'http.receivepack', 'true'], { cwd: dir });
    repo.dir = dir;
  }
  /** What the server gives a computer to get this repository with. */
  readToken(repo: FakeRepo): string {
    const token = this.secret('ghs');
    const installation = this.installations.find((i) => i.account === repo.owner)!;
    this.appTokens.set(token, { installation, repos: [repo.id], rights: { contents: 'read' } });
    return token;
  }

  // --- HTTP

  private fullName = (r: FakeRepo) => `${r.owner.login}/${r.name}`;
  private visible = (i: Installation) =>
    this.repos.filter((r) => r.installed && r.owner === i.account);
  private secret(prefix: string) {
    const s = `${prefix}_${randomBytes(24).toString('hex')}`;
    this.secrets.push(s);
    return s;
  }
  private repoJson = (r: FakeRepo) => ({
    id: r.id,
    name: r.name,
    full_name: this.fullName(r),
    private: r.private,
    owner: { id: r.owner.id, login: r.owner.login },
    default_branch: r.defaultBranch,
  });

  private headOf = (r: FakeRepo, branch: string): string | null => {
    try {
      const ref = `refs/heads/${branch}`;
      return execFileSync('git', ['rev-parse', '--verify', '-q', ref], { cwd: r.dir })
        .toString()
        .trim();
    } catch {
      return null;
    }
  };
  private pullJson = (r: FakeRepo, p: FakePull) => ({
    number: p.number,
    html_url: `${this.origin}/${this.fullName(r)}/pull/${p.number}`,
    state: p.state === 'open' ? 'open' : 'closed',
    merged_at: p.state === 'merged' ? new Date().toISOString() : null,
    head: { ref: p.head, sha: this.headOf(r, p.head) ?? '0'.repeat(40) },
    ...{ additions: 64, deletions: 9 },
    mergeable: p.mergeable === undefined ? true : p.mergeable,
  });

  /** `git-http-backend`, for whoever has a token with the right to do that. */
  private git(req: IncomingMessage, res: ServerResponse, url: URL, repo: FakeRepo, sent: Buffer) {
    const [, password] = Buffer.from(
      req.headers.authorization?.slice('Basic '.length) ?? '',
      'base64',
    )
      .toString()
      .split(':');
    const token = this.appTokens.get(password ?? '');
    const push = /receive-pack/.test(url.href);
    const right = token?.repos.includes(repo.id) && token.rights.contents;
    if (!right || (push && right !== 'write'))
      return void res.writeHead(token ? 403 : 401, { 'WWW-Authenticate': 'Basic' }).end();
    const cgi = spawn('git', ['http-backend'], {
      env: {
        PATH: process.env.PATH,
        GIT_PROJECT_ROOT: repo.dir,
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: url.pathname.slice(`/${this.fullName(repo)}.git`.length),
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: req.method,
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        CONTENT_LENGTH: String(sent.length),
        HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '',
        GIT_PROTOCOL: String(req.headers['git-protocol'] ?? ''),
        REMOTE_USER: 'app',
      },
    });
    const out: Buffer[] = [];
    cgi.stdout.on('data', (b: Buffer) => out.push(b));
    cgi.once('close', () => {
      const all = Buffer.concat(out);
      const end = all.indexOf('\r\n\r\n');
      const headers = Object.fromEntries(
        all
          .subarray(0, end)
          .toString()
          .split('\r\n')
          .map((l) => l.split(/: (.*)/s).slice(0, 2) as [string, string]),
      );
      res.writeHead(Number.parseInt(headers.Status ?? '200', 10), headers);
      res.end(all.subarray(end + 4));
    });
    cgi.stdin.on('error', () => {}); // it may answer without reading
    cgi.stdin.end(sent);
  }

  private pulls(
    what: string,
    repo: FakeRepo,
    url: URL,
    body: Record<string, unknown>,
    rights: Record<string, string>,
  ) {
    const [method, rest] = [what.split(' ')[0], /\/pulls\/?(\d*)$/.exec(url.pathname)![1]];
    if (!rights.pull_requests || (method === 'POST' && rights.pull_requests !== 'write'))
      return { status: 403, body: { message: 'Resource not accessible by integration' } };
    if (rest) {
      const p = repo.pulls.find((x) => x.number === Number(rest));
      return p ? { status: 200, body: this.pullJson(repo, p) } : { status: 404, body: {} };
    }
    if (method === 'GET') {
      const head = url.searchParams.get('head')?.split(':')[1];
      const open = repo.pulls.filter((p) => p.state === 'open' && p.head === head);
      return { status: 200, body: open.map((p) => this.pullJson(repo, p)) };
    }
    const { title, head, base } = body as unknown as FakePull;
    const count = () =>
      Number(
        execFileSync('git', ['rev-list', '--count', `${base}..${head}`], {
          cwd: repo.dir,
        }).toString(),
      );
    if (
      repo.pulls.some((p) => p.state === 'open' && p.head === head) ||
      !this.headOf(repo, head) ||
      !count()
    )
      return { status: 422, body: { message: 'Validation Failed' } };
    const p = {
      ...{ title, head, base },
      body: String(body.body),
      number: this.nextId++,
      state: 'open' as const,
    };
    repo.pulls.push(p);
    return { status: 201, body: this.pullJson(repo, p) };
  }

  private async answer(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', this.origin);
    const what = `${req.method} ${url.pathname}`;
    this.requests.push(what);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const failure = await this.fail(what);
    if (failure === 'drop') return void req.socket.destroy();
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    if (failure) return send(failure, { message: 'made to fail' });
    const served = this.repos.find(
      (r) => r.dir && url.pathname.startsWith(`/${this.fullName(r)}.git/`),
    );
    if (served) return this.git(req, res, url, served, Buffer.concat(chunks));
    const refuse = (status: number, message: string) => send(status, { message });
    if (/^POST (\/organizations\/[^/]+)?\/settings\/apps\/new$/.test(what))
      return this.register(res, url, new URLSearchParams(Buffer.concat(chunks).toString()));
    const body = chunks.length
      ? (JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>)
      : {};
    /** One page, with the Link header GitHub sends while there are more. */
    const page = <T>(items: T[], wrap: (page: T[]) => unknown) => {
      const size = Math.min(Number(url.searchParams.get('per_page') ?? 30), 100);
      const n = Number(url.searchParams.get('page') ?? 1);
      const next = new URL(url);
      next.searchParams.set('page', String(n + 1));
      send(200, wrap(items.slice((n - 1) * size, n * size)), {
        ...(n * size < items.length ? { Link: `<${next}>; rel="next"` } : {}),
      });
    };

    if (/^GET \/apps\/[^/]+\/installations\/new$/.test(what)) return this.pick(req, res);
    if (url.pathname === '/login/oauth/authorize') return this.authorize(req, res, url);
    if (what === 'POST /login/oauth/access_token') return send(200, this.exchange(body));
    if (!url.pathname.startsWith('/api/')) return refuse(404, 'Not Found');
    const path = url.pathname.slice('/api'.length);
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';

    const made = /^POST \/api\/app-manifests\/([^/]+)\/conversions$/.exec(what);
    if (made) {
      if (!this.manifestCodes.delete(made[1]!)) return refuse(404, 'Not Found');
      const { appId, slug, clientId, clientSecret, privateKey } = this.app;
      return send(201, {
        id: Number(appId),
        slug,
        client_id: clientId,
        ...(this.tellsSecret ? { client_secret: clientSecret } : {}),
        webhook_secret: null,
        pem: privateKey,
      });
    }

    // As the app itself.
    const mint = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path);
    const find = /^\/repos\/([^/]+\/[^/]+)\/installation$/.exec(path);
    if (mint || find) {
      if (!this.isApp(bearer)) return refuse(401, 'A JSON web token could not be decoded');
      if (find) {
        const name = decodeURIComponent(find[1]!);
        const moved = this.oldNames.get(name);
        if (moved)
          return send(
            301,
            { message: 'Moved Permanently' },
            { Location: `${this.origin}/api/repos/${this.fullName(moved)}/installation` },
          );
        const repo = this.repos.find((r) => this.fullName(r) === name);
        const at = this.installations.find((i) => repo && this.visible(i).includes(repo));
        return at ? send(200, { id: at.id }) : refuse(404, 'Not Found');
      }
      const installation = this.installations.find((i) => i.id === Number(mint![1]));
      if (!installation) return refuse(404, 'Not Found');
      if (installation.suspended) return refuse(403, 'This installation has been suspended');
      const may = this.visible(installation).map((r) => r.id);
      const wanted = (body.repository_ids as number[] | undefined) ?? may;
      if (!wanted.every((id) => may.includes(id)))
        return refuse(422, 'There is at least one repository that does not exist');
      const rights =
        (body.permissions as Record<string, string> | undefined) ?? installation.rights;
      for (const [k, v] of Object.entries(rights))
        if (installation.rights[k] !== v && installation.rights[k] !== 'write')
          return refuse(422, 'The permissions requested are not granted to this installation.');
      const token = this.secret('ghs');
      this.appTokens.set(token, { installation, repos: wanted, rights });
      return send(201, { token, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    }

    // As a person who is signing in.
    const person = this.userTokens.get(bearer);
    if (path === '/user' || path.startsWith('/user/')) {
      if (!person) return refuse(401, 'Bad credentials');
      if (path === '/user') return send(200, person);
      const mine = (i: Installation) => this.visible(i).filter((r) => r.people.has(person.id));
      if (path === '/user/installations')
        return page(
          this.installations.filter((i) => mine(i).length),
          (x) => ({
            total_count: x.length,
            installations: x.map((i) => ({
              id: i.id,
              account: i.account,
              suspended_at: i.suspended ? new Date().toISOString() : null,
            })),
          }),
        );
      const at = /^\/user\/installations\/(\d+)\/repositories$/.exec(path);
      const installation = this.installations.find((i) => i.id === Number(at?.[1]));
      if (!installation) return refuse(404, 'Not Found');
      return page(mine(installation), (x) => ({
        total_count: x.length,
        repositories: x.map((r) => ({
          ...this.repoJson(r),
          permissions: rights(r.people.get(person.id)),
        })),
      }));
    }

    // As an installation.
    const token = this.appTokens.get(bearer);
    if (!token || !this.installations.includes(token.installation))
      return refuse(401, 'Bad credentials');
    const may = this.visible(token.installation).filter((r) => token.repos.includes(r.id));
    if (path === '/installation/repositories')
      return page(may, (x) => ({ total_count: may.length, repositories: x.map(this.repoJson) }));
    const more =
      /^\/repos\/([^/]+\/[^/]+)\/(?:commits\/([^/]+)\/check-runs|pulls\/(\d+)\/comments)$/.exec(
        path,
      );
    const about = more && may.find((r) => this.fullName(r) === decodeURIComponent(more[1]!));
    if (about) {
      const no = () => refuse(403, 'Resource not accessible by integration');
      if (more[2]) {
        if (!token.rights.checks) return no();
        const runs = about.pulls.find((p) => this.headOf(about, p.head) === more[2])?.checks ?? [];
        return page(runs, (x) => ({
          total_count: runs.length,
          check_runs: x.map((c, i) => ({
            ...{ id: i + 1, name: c.name, status: c.status, conclusion: c.conclusion ?? null },
            output: { title: c.output?.title ?? null, summary: c.output?.summary ?? null },
          })),
        }));
      }
      if (!token.rights.pull_requests) return no();
      const pull = about.pulls.find((p) => p.number === Number(more[3]));
      if (!pull) return refuse(404, 'Not Found');
      return page(pull.comments ?? [], (x) =>
        x.map((c) => ({
          ...{ id: c.id, body: c.body, user: { login: c.login, id: this.account(c.login).id } },
          ...{ path: c.path ?? 'a.txt', line: c.line ?? null },
          ...(c.replyTo ? { in_reply_to_id: c.replyTo } : {}),
        })),
      );
    }
    const issued = /^\/repos\/([^/]+\/[^/]+)\/issues(?:\/(\d+))?$/.exec(path);
    const has = issued && may.find((r) => this.fullName(r) === decodeURIComponent(issued[1]!));
    if (has && req.method === 'GET') {
      if (!token.rights.issues) return refuse(403, 'Resource not accessible by integration');
      const at = (n: number) => `${this.origin}/${this.fullName(has)}/issues/${n}`;
      const json = (i: FakeIssue) => ({
        ...{ number: i.number, title: i.title, body: i.body, state: i.state },
        html_url: at(i.number),
      });
      // As GitHub does: every pull request is an issue too, and says so.
      const all = [
        ...has.issues.map(json),
        ...has.pulls.map((p) => ({
          ...{ number: p.number, title: p.title, body: p.body },
          state: p.state === 'open' ? 'open' : 'closed',
          html_url: `${this.origin}/${this.fullName(has)}/pull/${p.number}`,
          pull_request: { url: `${this.origin}/api/repos/${this.fullName(has)}/pulls/${p.number}` },
        })),
      ].sort((a, b) => b.number - a.number);
      if (issued[2]) {
        const one = all.find((i) => i.number === Number(issued[2]));
        return one ? send(200, one) : refuse(404, 'Not Found');
      }
      const state = url.searchParams.get('state') ?? 'open';
      return page(
        all.filter((i) => state === 'all' || i.state === state),
        (x) => x,
      );
    }
    const pulled = /^\/repos\/([^/]+\/[^/]+)\/pulls(?:\/\d+)?$/.exec(path);
    const of = pulled && may.find((r) => this.fullName(r) === decodeURIComponent(pulled[1]!));
    if (of) {
      const r = this.pulls(what, of, url, body, token.rights);
      return send(r.status, r.body);
    }
    const tree = /^\/repos\/([^/]+\/[^/]+)\/git\/trees\/([^/]+)$/.exec(path);
    const inIt = tree && may.find((r) => this.fullName(r) === decodeURIComponent(tree[1]!));
    if (inIt) {
      if (!token.rights.contents) return refuse(403, 'Resource not accessible by integration');
      const paths =
        inIt.files ??
        execFileSync('git', ['ls-tree', '-r', '--name-only', '-z', inIt.defaultBranch], {
          cwd: inIt.dir,
        })
          .toString()
          .split('\0')
          .filter(Boolean);
      return send(200, {
        tree: [{ path: 'src', type: 'tree' }, ...paths.map((p) => ({ path: p, type: 'blob' }))],
        truncated: false,
      });
    }
    const at = /^\/repos\/([^/]+\/[^/]+)\/collaborators(?:\/([^/]+)\/permission)?$/.exec(path);
    const repo = at && may.find((r) => this.fullName(r) === decodeURIComponent(at[1]!));
    if (!repo) return refuse(404, 'Not Found');
    if (!at[2]) {
      const all = [...repo.people].slice(0, this.collaboratorsShown ?? undefined);
      return page(all, (x) =>
        x.map(([id, role]) => ({
          id,
          login: this.accounts.find((a) => a.id === id)!.login,
          type: /\[bot\]$/.test(this.accounts.find((a) => a.id === id)!.login) ? 'Bot' : 'User',
          permissions: rights(role),
          role_name: role,
        })),
      );
    }
    const asked = this.accounts.find((a) => a.login === decodeURIComponent(at[2]!));
    if (!asked) return refuse(404, 'Not Found');
    const r = rights(repo.people.get(asked.id));
    const read = r.pull || !repo.private;
    return send(200, {
      permission: r.admin ? 'admin' : r.push ? 'write' : read ? 'read' : 'none',
      role_name: repo.people.get(asked.id) ?? 'none',
      user: asked,
    });
  }

  /** The page that makes an app from a manifest; its button leads back to the server. */
  private register(res: ServerResponse, url: URL, form: URLSearchParams) {
    this.manifest = JSON.parse(form.get('manifest') ?? 'null') as Record<string, unknown>;
    const back = new URL(String(this.manifest.redirect_url));
    const code = this.secret('manifest');
    this.manifestCodes.add(code);
    back.searchParams.set('code', code);
    back.searchParams.set('state', url.searchParams.get('state') ?? '');
    this.page(res, 'Create the app', back);
  }

  private page(res: ServerResponse, label: string, to: URL) {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<h1>Fake GitHub</h1><a href="${to.href.replaceAll('&', '&amp;')}">${label}</a>`);
  }

  /** The page that installs the app; the person picks every repository they administer. */
  private pick(req: IncomingMessage, res: ServerResponse) {
    const person = this.personOf(req);
    for (const repo of this.repos)
      if (person && repo.people.get(person.id) === 'admin') {
        repo.installed = true;
        this.install(repo.owner);
      }
    const back = new URL(String(this.manifest?.setup_url));
    back.searchParams.set('installation_id', '1');
    back.searchParams.set('setup_action', 'install');
    this.page(res, 'Install', back);
  }

  private personOf(req: IncomingMessage) {
    const login = req.headers['x-fake-user'];
    return login ? this.account(String(login)) : this.browser;
  }

  private authorize(req: IncomingMessage, res: ServerResponse, url: URL) {
    const q = url.searchParams;
    const person = this.personOf(req);
    const back = new URL(q.get('redirect_uri') ?? 'about:blank');
    if (q.get('client_id') !== this.app.clientId || q.get('code_challenge_method') !== 'S256')
      return void res.writeHead(400).end('bad authorization request');
    if (!person) return void res.writeHead(401).end('nobody is signed in to the fake GitHub');
    if (this.cancels) back.searchParams.set('error', 'access_denied');
    else {
      const code = this.secret('code');
      this.codes.set(code, {
        person,
        challenge: q.get('code_challenge') ?? '',
        redirectUri: back.href,
      });
      back.searchParams.set('code', code);
    }
    back.searchParams.set('state', q.get('state') ?? '');
    res.writeHead(302, { Location: back.href }).end();
  }

  private exchange(body: Record<string, unknown>) {
    const code = this.codes.get(String(body.code));
    this.codes.delete(String(body.code));
    const challenge = createHash('sha256').update(String(body.code_verifier)).digest('base64url');
    if (body.client_id !== this.app.clientId || body.client_secret !== this.app.clientSecret)
      return { error: 'incorrect_client_credentials' };
    if (!code || code.challenge !== challenge || code.redirectUri !== body.redirect_uri)
      return { error: 'bad_verification_code' };
    const token = this.secret('ghu');
    this.userTokens.set(token, code.person);
    return { access_token: token, token_type: 'bearer', scope: '' };
  }

  private isApp(jwt: string): boolean {
    const [head, claims, signature] = jwt.split('.');
    if (!head || !claims || !signature) return false;
    const c = JSON.parse(Buffer.from(claims, 'base64url').toString()) as Record<string, unknown>;
    return (
      c.iss === this.app.appId &&
      Number(c.exp) - Number(c.iat) <= 660 &&
      verify(
        'RSA-SHA256',
        Buffer.from(`${head}.${claims}`),
        createPublicKey(publicKey.export({ type: 'spki', format: 'pem' })),
        Buffer.from(signature, 'base64url'),
      )
    );
  }
}

export const startFakeGithub = () => new FakeGithub().start();

/** A browser with cookies that does not follow redirects by itself. */
export class Browser {
  private readonly jar = new Map<string, string>();
  constructor(
    /** Who is signed in to GitHub in it. */
    readonly login: string,
  ) {}
  get cookie() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  async open(url: string, init: RequestInit = {}): Promise<Response> {
    const res = await fetch(url, {
      ...init,
      redirect: 'manual',
      headers: { ...init.headers, 'x-fake-user': this.login, Cookie: this.cookie },
    });
    for (const c of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(c)!;
      if (/max-age=0/i.test(c)) this.jar.delete(name!);
      else this.jar.set(name!, value!);
    }
    return res;
  }
  /** Follow redirects from `url` until a page, or an address `stop` accepts. */
  async follow(url: string, stop: (url: string) => boolean = () => false) {
    for (let at = url; ;) {
      if (stop(at)) return { url: at, res: null };
      const res = await this.open(at);
      const next = res.headers.get('location');
      if (res.status < 300 || res.status > 399 || !next) return { url: at, res };
      at = new URL(next, at).href;
    }
  }
}

/**
 * A person signs in with GitHub in a new browser, as far as the dashboard. `server` is the origin
 * (no /v1). `cookie` holds the web session on the server's own pages; `signIn.token` is the
 * dashboard credential, null for somebody without an organization.
 */
export async function signIn(server: string, login: string, workspaceId?: string) {
  const browser = new Browser(login);
  const end = await browser.follow(`${server}/auth/github/start`, (u) => u.includes('#code='));
  if (end.res) throw new Error(`sign-in ended at ${end.res.status}: ${await end.res.text()}`);
  const code = decodeURIComponent(end.url.split('#code=')[1]!);
  const res = await fetch(`${server}/v1/auth/github/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, ...(workspaceId ? { workspaceId } : {}) }),
  });
  const { data, error } = (await res.json()) as { data?: SignInResponse; error?: unknown };
  if (!data) throw new Error(`exchange refused: ${JSON.stringify(error)}`);
  return { ...data, browser, cookie: browser.cookie, code };
}
