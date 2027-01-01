/**
 * (1.16.0) The GitHub App with one button. Whoever runs the server opens an address from its console;
 * GitHub makes the App from our manifest and sends the browser back with a code for its keys. The
 * page exists only until that has worked.
 */
import { createPrivateKey, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { type Ctx, type Db, hashSecret, makePrivateFile } from '@ycs/storage';
import { z } from 'zod';
import type { AppOptions } from '../app';
import type { AppModule } from '../module';
import { writePrivate } from '../oauth/keys';
import { GITHUB_WEB, GithubError, appFromManifest } from './github';
import { privateHeaders, readForm, sendPage } from './page';
import { cookieOf, setCookie } from './session';

type GithubApp = NonNullable<AppOptions['github']>;
export interface GithubSetup {
  /** The App's private key and client secret. Only this account can read it. */
  keysFile: string;
  /** For tests. */
  webUrl?: string;
  apiUrl?: string;
}

const HOUR = 3_600_000;
const PAGE = '/setup';
const CREATED = '/setup/created';
const COOKIE = 'ycs_setup';
/** GitHub's own rule for the name of an account. */
const ORGANIZATION = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const SECRET = /^[\x21-\x7e]{10,200}$/;

// --- what was set up

const Public = z.object({ appId: z.string(), slug: z.string(), clientId: z.string() });
const Private = z.object({ appId: z.string(), clientSecret: z.string(), privateKey: z.string() });

export function storedGithubApp(db: Db, setup: GithubSetup): GithubApp | undefined {
  const row = db.get<{ value: string }>(
    "SELECT value FROM server_settings WHERE key = 'github_app'",
  );
  if (!row) return undefined;
  const app = Public.parse(JSON.parse(row.value));
  try {
    const keys = Private.parse(JSON.parse(readFileSync(setup.keysFile, 'utf8')));
    if (keys.appId !== app.appId) throw new Error('of another app');
    createPrivateKey(keys.privateKey);
    const warning = makePrivateFile(setup.keysFile);
    if (warning) console.warn(`[ycs] ${warning}`);
    return { ...keys, ...app, ...addresses(setup) };
  } catch {
    // Not the error's own message: it can quote the file.
    console.warn(
      `[ycs] sign-in with GitHub is off: ${setup.keysFile} is missing or not the one of this database. Put it back and restart, or make a new GitHub App.`,
    );
    return undefined;
  }
}

const addresses = ({ webUrl, apiUrl }: GithubSetup) => ({
  ...(webUrl ? { webUrl } : {}),
  ...(apiUrl ? { apiUrl } : {}),
});

function store(db: Db, setup: GithubSetup, app: GithubApp): void {
  const { appId, slug, clientId, clientSecret, privateKey } = app;
  // The file first: a row without its file would be a sign-in that cannot work.
  writePrivate(setup.keysFile, JSON.stringify({ appId, clientSecret, privateKey }), true);
  db.run(
    `INSERT INTO server_settings (key, value) VALUES ('github_app', ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    JSON.stringify({ appId, slug, clientId }),
  );
}

// --- the page

export function setupModule(o: {
  ctx: Ctx;
  setup: GithubSetup;
  publicUrl: string;
  dashboardUrl: string;
  done: (app: GithubApp) => void;
}): AppModule & { url: string } {
  const { ctx, setup, publicUrl } = o;
  const dashboard = o.dashboardUrl.replace(/\/$/, '');
  const web = setup.webUrl ?? GITHUB_WEB;
  const secure = publicUrl.startsWith('https:');
  const secret = () => randomBytes(32).toString('base64url');
  const time = () => ctx.now().getTime();

  const code = secret();
  /** Hashes, so that comparing them tells nothing about the values. Null: used. */
  let open: { code: string; until: number } | null = {
    code: hashSecret(code),
    until: time() + HOUR,
  };
  /** The one browser that opened the address, and the request it has under way at GitHub. */
  let browser: { cookie: string; until: number; state: string | null } | null = null;
  /** Made, but GitHub did not say the client secret. */
  let unfinished: Omit<GithubApp, 'clientSecret'> | null = null;

  const redirect = (res: ServerResponse, status: 303 | 307, to: string) => {
    privateHeaders(res);
    res.writeHead(status, { Location: to }).end();
  };
  const refuse = (res: ServerResponse) =>
    sendPage(res, 403, {
      title: 'Please start again',
      text: 'This address works once, for an hour, in one browser. Restart the server and open the new address it prints.',
    });

  const manifest = JSON.stringify({
    // GitHub allows 34 characters and lets people change it. It has to be unique there.
    name: `Agentycs ${new URL(publicUrl).hostname}`.slice(0, 34),
    url: dashboard,
    redirect_url: publicUrl + CREATED,
    callback_urls: [`${publicUrl}/auth/github/callback`],
    setup_url: `${dashboard}/connect`,
    setup_on_update: true,
    public: false,
    hook_attributes: { url: publicUrl, active: false },
    default_permissions: {
      ...{ metadata: 'read', contents: 'write', pull_requests: 'write' },
      // To tell a chat that the checks of its pull request failed. Never to write them.
      checks: 'read',
      // To start a chat from an issue. Never to write one.
      issues: 'read',
    },
  });
  const show = (res: ServerResponse, status = 200, problem?: string) =>
    unfinished
      ? sendPage(res, status, {
          title: 'One more value',
          text:
            problem ??
            `In the settings of “${unfinished.slug}” on GitHub, choose “Generate a new client secret”.`,
          form: {
            allow: `'self' ${web}`,
            field: { name: 'secret', label: 'Client secret', required: true, secret: true },
            button: 'Save',
          },
        })
      : sendPage(res, status, {
          title: 'Set up sign-in with GitHub',
          ...(problem ? { text: problem } : {}),
          form: {
            // The form comes here and goes on to GitHub, which needs no script.
            allow: `'self' ${web}`,
            field: { name: 'organization', label: 'GitHub organization (optional)' },
            hidden: { manifest },
            button: 'Create GitHub App',
          },
        });

  let finished = false;
  function finish(res: ServerResponse, app: GithubApp) {
    if (finished) return refuse(res); // a double click
    finished = true;
    store(ctx.db, setup, app);
    o.done(app);
    console.log(`[ycs] sign-in with GitHub is set up (app "${app.slug}")`);
    setCookie(res, { name: COOKIE, value: '', maxAgeSeconds: 0, secure, path: PAGE });
    // The next step, after which GitHub sends the browser to the dashboard.
    redirect(res, 303, `${web}/apps/${encodeURIComponent(app.slug)}/installations/new`);
  }

  /** The address from the console: it works once, and this browser goes on without it. */
  function begin(res: ServerResponse, given: string) {
    if (!open || open.until <= time() || hashSecret(given) !== open.code) return refuse(res);
    open = null;
    const cookie = secret();
    browser = { cookie: hashSecret(cookie), until: time() + HOUR, state: null };
    setCookie(res, { name: COOKIE, value: cookie, maxAgeSeconds: 3600, secure, path: PAGE });
    redirect(res, 303, publicUrl + PAGE);
  }

  async function submit(req: IncomingMessage, res: ServerResponse) {
    if (req.headers.origin !== publicUrl) return refuse(res);
    const form = await readForm(req);
    if (unfinished) {
      const clientSecret = (form.get('secret') ?? '').trim();
      if (!SECRET.test(clientSecret)) return show(res, 422, 'That is not a client secret.');
      return finish(res, { ...unfinished, clientSecret });
    }
    const organization = (form.get('organization') ?? '').trim();
    if (organization && !ORGANIZATION.test(organization))
      return show(res, 422, 'That is not the name of an organization on GitHub.');
    const state = secret();
    browser!.state = hashSecret(state);
    // 307: the browser sends the same form, and with it the manifest, on to GitHub.
    redirect(
      res,
      307,
      `${web}${organization ? `/organizations/${organization}` : ''}/settings/apps/new?state=${state}`,
    );
  }

  async function created(res: ServerResponse, query: URLSearchParams) {
    const state = browser!.state;
    browser!.state = null;
    if (!state || hashSecret(query.get('state') ?? '') !== state) return refuse(res);
    let made;
    try {
      made = await appFromManifest(query.get('code') ?? '', setup.apiUrl);
      createPrivateKey(made.pem);
    } catch (e) {
      console.warn(
        `[ycs] setting up sign-in failed: ${e instanceof GithubError ? e.message : 'unreadable key'}`,
      );
      return show(
        res,
        502,
        'GitHub did not answer. If it made an app, delete it there, then try again.',
      );
    }
    const app = {
      appId: String(made.id),
      slug: made.slug,
      clientId: made.client_id,
      privateKey: made.pem,
      ...addresses(setup),
    };
    if (made.client_secret) return finish(res, { ...app, clientSecret: made.client_secret });
    unfinished = app;
    redirect(res, 303, publicUrl + PAGE);
  }

  return {
    url: `${publicUrl}${PAGE}?code=${code}`,
    async http(req, res, url) {
      if (url.pathname !== PAGE && url.pathname !== CREATED) return false;
      if (req.method !== 'GET' && !(req.method === 'POST' && url.pathname === PAGE)) {
        res.writeHead(405, { Allow: url.pathname === PAGE ? 'GET, POST' : 'GET' }).end();
        return true;
      }
      const given = url.searchParams.get('code');
      if (url.pathname === PAGE && req.method === 'GET' && given !== null) begin(res, given);
      else if (
        !browser ||
        browser.until <= time() ||
        hashSecret(cookieOf(req, COOKIE) ?? '') !== browser.cookie
      )
        refuse(res);
      else if (url.pathname === CREATED) await created(res, url.searchParams);
      else if (req.method === 'POST') await submit(req, res);
      else show(res);
      return true;
    },
  };
}
