/** Sign-in with GitHub, organizations by repository, and the check that access still exists. */
import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  type Developer,
  type LinkGithubResponse,
  type StartSessionResponse,
  APP_LINK,
  AppSignInRequest,
  ExchangeCodeRequest,
  SwitchOrganizationRequest,
} from '@ycs/protocol';
import {
  AppError,
  authenticate,
  conflict,
  doc,
  forbidden,
  hashSecret,
  isKnownCredential,
  iso,
  membershipsOf,
  unauthorized,
} from '@ycs/storage';
import { FailureLimiter } from '../auth-http';
import type { AppModule, ModuleDeps } from '../module';
import { CHECK_EVERY_MS, checkAccess } from './access';
import { Github, GithubError } from './github';
import { privateHeaders, sendPage } from './page';
import { issueRoutes } from './issues';
import { checkPullRequests, pushRoutes } from './pushes';
import {
  type Caller,
  completeSignIn,
  connectRepo,
  exchangeCode,
  identityOf,
  listRepos,
  newLoginSecret,
  peekLoginSecret,
  switchOrganization,
  takeLoginSecret,
} from './service';
import {
  cookieOf,
  dashboardSession,
  endWebSession,
  keepInCookie,
  principalOfSession,
  setCookie,
  startWebSession,
} from './session';

const START = '/auth/github/start';
const CALLBACK = '/auth/github/callback';
/** Sign-ins one address may start in ten minutes. An office shares an address. */
const MAX_STARTS = 100;
/**
 * The dashboard, which then uses the cookie (1.16.0), or the approval page of a connected AI app:
 * anything else could send people elsewhere. Without it, a dashboard of before 1.16 gets a code.
 */
const DASHBOARD = '/';
const RETURN_TO = /^\/(connect(\/[A-Za-z0-9_-]+)+)?$/;

export function identityModule(deps: ModuleDeps): AppModule {
  const { ctx, opts, route, me, publicUrl, clientIp, limiter } = deps;
  const github = new Github(opts.github, ctx.now);
  const starts = new FailureLimiter(MAX_STARTS);
  const dashboard = (opts.dashboardUrl ?? opts.allowedOrigins[0] ?? publicUrl()).replace(/\/$/, '');
  const secure = () => publicUrl().startsWith('https:');
  const redirectUri = () => publicUrl() + CALLBACK;

  // --- pages

  const retry = (returnTo: string | null) => ({
    href: returnTo ? `${START}?return=${encodeURIComponent(returnTo)}` : START,
    label: 'Sign in with GitHub',
  });
  const startAgain = (res: ServerResponse) =>
    sendPage(res, 400, {
      title: 'Please start again',
      text: 'This sign-in is not valid any more. It may be older than ten minutes, already used, or started in another browser.',
      link: retry(DASHBOARD),
    });
  const redirect = (res: ServerResponse, to: string) => {
    privateHeaders(res);
    res.writeHead(303, { Location: to }).end();
  };
  /** One cookie per sign-in, so that two tabs do not get in each other's way. */
  const cookieFor = (state: string) => `ycs_signin_${hashSecret(state).slice(0, 12)}`;

  function start(req: IncomingMessage, res: ServerResponse, query: URLSearchParams) {
    const ip = clientIp(req);
    if (starts.blocked(ip))
      return sendPage(res, 429, {
        title: 'Too many sign-ins',
        text: 'Too many sign-ins were started from this network. Wait ten minutes and try again.',
        link: retry(DASHBOARD),
      });
    starts.fail(ip);
    const asked = query.get('return');
    const returnTo = asked && asked.length <= 200 && RETURN_TO.test(asked) ? asked : null;
    const app = query.get('app');
    if (app !== null && !/^[A-Za-z0-9_-]{43}$/.test(app)) return startAgain(res);
    const permission = query.get('link');
    const link = permission ? takeLoginSecret(ctx, 'link', permission) : undefined;
    if (permission && !link)
      return sendPage(res, 400, {
        title: 'Please start again',
        text: 'This link was already used or is older than ten minutes. Link your GitHub account again from the settings.',
        link: { href: dashboard, label: 'Back to Agentycs' },
      });
    // The cookie holds the PKCE verifier. It ties the sign-in to this browser, and the server
    // keeps no more than its hash.
    const verifier = randomBytes(32).toString('base64url');
    const state = newLoginSecret(ctx, 'signin', {
      browser: hashSecret(verifier),
      returnTo,
      linkTo: link?.developerId ?? null,
      ...(app ? { app } : {}),
    });
    setCookie(res, {
      name: cookieFor(state),
      value: verifier,
      maxAgeSeconds: 600,
      secure: secure(),
      path: '/auth/github',
    });
    const authorize = github.authorizeUrl({ state, verifier, redirectUri: redirectUri() });
    if (!link) return redirect(res, authorize);
    // Said before GitHub is asked, which may not show a page of its own: somebody could send the
    // address to another person to have that person's GitHub account linked to themselves.
    const { handle } = doc<Developer>(
      ctx.db.get('SELECT doc FROM developers WHERE id = ?', link.developerId),
    )!;
    sendPage(res, 200, {
      title: `Link your GitHub account to “${handle}”?`,
      text: `The Agentycs account “${handle}” will get access to everything your GitHub account can push to. Continue only if “${handle}” is you and you asked for this. Otherwise close this page.`,
      link: { href: authorize, label: 'Continue to GitHub' },
    });
  }

  async function callback(req: IncomingMessage, res: ServerResponse, query: URLSearchParams) {
    const state = query.get('state') ?? '';
    const name = cookieFor(state);
    const verifier = cookieOf(req, name);
    const begun = takeLoginSecret(ctx, 'signin', state);
    if (!begun || !verifier || hashSecret(verifier) !== begun.browser) {
      limiter.fail(clientIp(req));
      return startAgain(res);
    }
    setCookie(res, { name, value: '', maxAgeSeconds: 0, secure: secure(), path: '/auth/github' });
    const again = begun.linkTo
      ? { href: dashboard, label: 'Back to Agentycs' }
      : begun.app
        ? undefined // the app starts the next try, with a new secret
        : retry(begun.returnTo);
    const code = query.get('code');
    if (!code)
      return sendPage(res, 200, {
        title: 'Sign-in cancelled',
        text: 'GitHub did not sign you in, so nothing changed here.',
        ...(again ? { link: again } : {}),
      });
    let developerId: string;
    try {
      const token = await github.userToken({ code, verifier, redirectUri: redirectUri() });
      const [user, repos] = await Promise.all([github.user(token), github.userRepositories(token)]);
      developerId = completeSignIn(ctx, user, repos, begun.linkTo);
    } catch (e) {
      if (e instanceof AppError)
        return sendPage(res, e.status, {
          title: 'Not linked',
          text: e.message,
          ...(again ? { link: again } : {}),
        });
      if (!(e instanceof GithubError)) throw e;
      console.warn(`[ycs] sign-in failed: ${e.message}`);
      return sendPage(res, 502, {
        title: 'GitHub did not answer',
        text: 'The sign-in could not be completed, and nothing changed here. Try again in a minute.',
        ...(again ? { link: again } : {}),
      });
    }
    if (begun.app) {
      // This browser is only the way there: it is not signed in itself.
      const own = newLoginSecret(ctx, 'app', { developerId, secret: begun.app });
      const href = `${APP_LINK}#${own}`;
      res.setHeader('Refresh', `0; url=${href}`);
      return sendPage(res, 200, {
        title: 'Back to the app',
        code: own,
        link: { href, label: 'Open Agentycs' },
      });
    }
    startWebSession(ctx, req, res, { developerId, secure: secure() });
    if (begun.returnTo === DASHBOARD) return redirect(res, `${dashboard}/#signed-in`);
    if (begun.returnTo) return redirect(res, publicUrl() + begun.returnTo);
    // In the fragment, which browsers send to no server and so ends up in no log.
    redirect(res, `${dashboard}/connect#code=${newLoginSecret(ctx, 'exchange', { developerId })}`);
  }

  // --- /v1

  const sessionOf = (raw: IncomingMessage) => dashboardSession(ctx, raw, opts.allowedOrigins);

  /** The caller of a route that somebody without an organization may use too. */
  function callerOf(raw: IncomingMessage): Caller {
    const session = sessionOf(raw);
    if (session) {
      const joined = membershipsOf(ctx.db, session.developerId).length > 0;
      const principal = joined || session.credentialId ? principalOfSession(ctx, session) : null;
      return { developerId: session.developerId, principal, setupToken: null };
    }
    const token = /^Bearer (\S+)$/.exec(raw.headers.authorization ?? '')?.[1] ?? '';
    const setup = peekLoginSecret(ctx, 'setup', token);
    if (setup) return { developerId: setup.developerId, principal: null, setupToken: token };
    let principal;
    try {
      principal = authenticate(ctx.db, token, iso(ctx));
    } catch (e) {
      if (token && !isKnownCredential(ctx.db, token)) limiter.fail(clientIp(raw));
      throw e;
    }
    if (principal.kind !== 'human') throw forbidden('only a person can connect repositories');
    return { developerId: principal.developerId, principal, setupToken: null };
  }

  route(
    'POST',
    '/auth/github/exchange',
    ({ body, raw }) => {
      const req = ExchangeCodeRequest.parse(body);
      const out = exchangeCode(ctx, req.code, req.workspaceId);
      if (out) return out;
      limiter.fail(clientIp(raw));
      throw unauthorized('This sign-in code was already used or has expired. Sign in again.');
    },
    { public: true },
  );
  route(
    'POST',
    '/auth/app',
    ({ body, raw, res }): StartSessionResponse => {
      const req = AppSignInRequest.parse(body);
      const begun = takeLoginSecret(ctx, 'app', req.code);
      // Whoever got hold of the code alone has nothing, and has used it up.
      const secret = createHash('sha256').update(req.verifier).digest('base64url');
      if (!begun || begun.secret !== secret) {
        limiter.fail(clientIp(raw));
        throw unauthorized('That code was already used or has expired. Sign in again.');
      }
      startWebSession(ctx, raw, res, {
        developerId: begun.developerId,
        secure: secure(),
        app: true,
      });
      return { cookie: true };
    },
    { public: true },
  );
  route('POST', '/auth/github/link', (): LinkGithubResponse => {
    const p = me();
    if (p.kind !== 'human') throw forbidden('only a person can link a GitHub account');
    if (identityOf(ctx, p.developerId))
      throw conflict('A GitHub account is already linked to you.');
    const permission = newLoginSecret(ctx, 'link', { developerId: p.developerId });
    return { url: `${publicUrl()}${START}?link=${permission}` };
  });
  route('POST', '/auth/switch', ({ body, raw }) =>
    keepInCookie(
      ctx,
      sessionOf(raw),
      switchOrganization(ctx, me(), SwitchOrganizationRequest.parse(body).workspaceId),
    ),
  );
  // Only a sign-in with GitHub becomes a cookie: it ends after 12 hours and can be repeated. A key
  // from an invite lasts until it is revoked, and the person may have no other way back in.
  route('POST', '/auth/session', ({ raw, res }): StartSessionResponse => {
    const p = me();
    const own = ctx.db.get<{ source: string; expires_at: string | null }>(
      'SELECT source, expires_at FROM credentials WHERE id = ?',
      p.credentialId,
    )!;
    if (own.source !== 'github' || !own.expires_at) return { cookie: false };
    if (!sessionOf(raw))
      startWebSession(ctx, raw, res, {
        developerId: p.developerId,
        credentialId: p.credentialId,
        expiresAt: own.expires_at,
        secure: secure(),
      });
    return { cookie: true };
  });
  // Also for somebody without an organization, and for a session that has already ended.
  route(
    'DELETE',
    '/auth/session',
    ({ raw, res }) => {
      sessionOf(raw); // refuses another site
      endWebSession(ctx, raw, res, secure());
      return { ok: true };
    },
    { public: true },
  );
  route('GET', '/github/repos', ({ raw }) => listRepos(ctx, github, callerOf(raw).developerId), {
    public: true,
  });
  route(
    'POST',
    '/github/connect',
    ({ body, raw }) =>
      connectRepo(ctx, github, () => callerOf(raw), body).then(
        (connected) => keepInCookie(ctx, sessionOf(raw), connected),
        (e: unknown) => {
          if (!(e instanceof GithubError)) throw e;
          console.warn(`[ycs] connecting a repository failed: ${e.message}`);
          throw new AppError(
            'internal_error',
            'GitHub did not answer. Try again in a minute.',
            502,
          );
        },
      ),
    { public: true },
  );

  pushRoutes(deps, github);
  issueRoutes(deps, github);

  // --- the access check

  let checking = false;
  /** By itself: however long GitHub takes for this, access is checked in time. */
  let asking = false;
  const turn = new Map<string, number>();
  const timer = setInterval(() => {
    if (!asking) {
      asking = true;
      checkPullRequests(ctx, github, turn, deps.opts.managedRuns === 'on')
        .catch((e: unknown) => console.error('[ycs] pull requests', e))
        .finally(() => (asking = false));
    }
    if (checking) return;
    checking = true;
    checkAccess(ctx, github)
      .catch((e: unknown) => console.error('[ycs] access check failed', e))
      .finally(() => (checking = false));
  }, CHECK_EVERY_MS);
  timer.unref();

  return {
    github,
    async http(req, res, url) {
      if (url.pathname !== START && url.pathname !== CALLBACK) return false;
      if (req.method !== 'GET') {
        res.writeHead(405, { Allow: 'GET' }).end();
        return true;
      }
      if (url.pathname === START) start(req, res, url.searchParams);
      else await callback(req, res, url.searchParams);
      return true;
    },
    close() {
      clearInterval(timer);
      github.stop();
    },
  };
}
