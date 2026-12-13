/**
 * Connection diagnostics for a founder's machine (`ycs diagnose`). Each step reports ok / warn /
 * fail with a concrete hint. Credentials are only sent after the server is confirmed trusted.
 */
import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { PROTOCOL_VERSION } from '@ycs/protocol';
import { YcsClient } from './index';
import { isLoopback, isTrustedServer } from './node';

export type Check = { step: string; status: 'ok' | 'warn' | 'fail'; detail: string; hint?: string };

export interface DiagnoseInput {
  apiUrl: string;
  apiUrlSource: string;
  humanToken?: string;
  agentToken?: string;
  sessionFile?: string;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  /** Injectable for tests (no real DNS queries). */
  lookupImpl?: (host: string) => Promise<{ address: string }>;
}

const TAILNET = /\.ts\.net$/i;

function networkHint(code: string | undefined, host: string): string {
  const ts = TAILNET.test(host);
  switch (code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return ts
        ? 'Name not resolved: is Tailscale running and logged in on this machine, with MagicDNS enabled for the tailnet?'
        : 'Name not resolved: check the server URL.';
    case 'ECONNREFUSED':
      return ts
        ? 'Reached the host but nothing listens: on the server, check `tailscale serve status` and that the YCS backend runs.'
        : 'Nothing listens there: is the backend running (pnpm dev / pnpm --filter @ycs/backend start)?';
    case 'ETIMEDOUT':
    case 'UND_ERR_CONNECT_TIMEOUT':
      return ts
        ? 'Timed out: the server may be offline, or the tailnet policy may not allow your device to reach it.'
        : 'Timed out: is the server reachable from this network?';
    default:
      if (code?.startsWith('ERR_TLS') || code?.includes('CERT'))
        return 'TLS failed: use the https://<machine>.<tailnet>.ts.net name (not an IP), with HTTPS certificates enabled for the tailnet.';
      return 'See the error above.';
  }
}

export async function diagnose(i: DiagnoseInput): Promise<Check[]> {
  const out: Check[] = [];
  const f = i.fetchImpl ?? fetch;
  const env = i.env ?? process.env;
  let url: URL;
  try {
    url = new URL(i.apiUrl);
  } catch {
    return [{ step: 'server url', status: 'fail', detail: `invalid URL "${i.apiUrl}"` }];
  }
  out.push({ step: 'server url', status: 'ok', detail: `${i.apiUrl} (from ${i.apiUrlSource})` });

  const loop = isLoopback(i.apiUrl);
  if (!loop && url.protocol !== 'https:')
    out.push({
      step: 'transport',
      status: 'fail',
      detail: 'remote server over plain http',
      hint: 'Shared servers must use https (e.g. tailscale serve).',
    });
  else out.push({ step: 'transport', status: 'ok', detail: loop ? 'loopback' : 'https' });

  const trusted = isTrustedServer(i.apiUrl, env);
  out.push(
    trusted
      ? {
          step: 'trusted server',
          status: 'ok',
          detail: loop ? 'loopback is always trusted' : 'recorded by a human on this machine',
        }
      : {
          step: 'trusted server',
          status: 'fail',
          detail: 'not trusted on this machine; credentials will not be sent',
          hint: '`pnpm ycs login --server <url> …` or `pnpm ycs trust add <url>`, after confirming the URL with your team.',
        },
  );

  if (!loop) {
    try {
      const a = await (i.lookupImpl ?? lookup)(url.hostname);
      out.push({ step: 'dns', status: 'ok', detail: `${url.hostname} → ${a.address}` });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      out.push({
        step: 'dns',
        status: 'fail',
        detail: `${url.hostname}: ${code}`,
        hint: networkHint(code, url.hostname),
      });
      return out;
    }
  }

  let health: { protocolVersion: string; auth?: string } | undefined;
  try {
    const t0 = Date.now();
    const r = await f(`${i.apiUrl.replace(/\/$/, '')}/health`, {
      signal: AbortSignal.timeout(5000),
    });
    const ms = Date.now() - t0;
    const body = (await r.json()) as { data?: { protocolVersion: string; auth?: string } };
    health = body.data;
    out.push({
      step: 'reachable',
      status: r.ok ? 'ok' : 'fail',
      detail: `GET /health → ${r.status} in ${ms} ms`,
      ...(r.status === 403
        ? {
            hint: `The server rejected the Host "${url.host}": add it to YCS_PUBLIC_HOSTS on the server.`,
          }
        : r.status === 502 || r.status === 504
          ? { hint: 'The TLS proxy answered but the YCS backend behind it is not running.' }
          : r.status === 429
            ? {
                hint: 'Too many failed logins from this address; wait 10 minutes and check your credential.',
              }
            : {}),
    });
    const date = r.headers.get('date');
    if (date) {
      const skew = Math.abs(Date.parse(date) - Date.now()) / 1000;
      out.push(
        skew > 120
          ? {
              step: 'clock',
              status: 'warn',
              detail: `clock differs from the server by ${Math.round(skew)} s`,
              hint: 'Enable automatic time sync; timestamps and staleness depend on it.',
            }
          : { step: 'clock', status: 'ok', detail: `skew ${Math.round(skew)} s` },
      );
    }
  } catch (e) {
    const err = e as Error & { cause?: { code?: string } };
    const code = err.cause?.code ?? (err.name === 'TimeoutError' ? 'ETIMEDOUT' : undefined);
    out.push({
      step: 'reachable',
      status: 'fail',
      detail: `${err.message}${code ? ` (${code})` : ''}`,
      hint: networkHint(code, url.hostname),
    });
    return out;
  }
  if (health) {
    const [sMaj, sMin] = health.protocolVersion.split('.').map(Number);
    const [cMaj, cMin] = PROTOCOL_VERSION.split('.').map(Number);
    out.push(
      sMaj !== cMaj
        ? {
            step: 'protocol',
            status: 'fail',
            detail: `server ${health.protocolVersion}, client ${PROTOCOL_VERSION}`,
            hint: 'Major versions differ: update the older side.',
          }
        : (sMin ?? 0) < (cMin ?? 0)
          ? {
              step: 'protocol',
              status: 'warn',
              detail: `server ${health.protocolVersion} is older than client ${PROTOCOL_VERSION}`,
              hint: 'Newer commands may be unavailable until the server updates.',
            }
          : {
              step: 'protocol',
              status: 'ok',
              detail: `server ${health.protocolVersion}, client ${PROTOCOL_VERSION}`,
            },
    );
    out.push(
      !loop && health.auth !== 'required'
        ? {
            step: 'auth mode',
            status: 'fail',
            detail: 'remote server without authentication',
            hint: 'A shared server must run with YCS_AUTH=required.',
          }
        : { step: 'auth mode', status: 'ok', detail: health.auth ?? 'off' },
    );
  }
  if (!trusted) return out;

  const who = async (label: string, token: string | undefined, expect: 'human' | 'agent') => {
    if (!token) {
      if (health?.auth === 'required')
        out.push({
          step: label,
          status: expect === 'human' ? 'warn' : 'warn',
          detail: 'none for this server',
          hint:
            expect === 'human'
              ? '`pnpm ycs login --server <url> --invite <code> …`'
              : '`pnpm ycs register …` in this worktree',
        });
      return;
    }
    try {
      const me = await new YcsClient({ baseUrl: i.apiUrl, token, fetch: f, retries: 0 }).me();
      const ok = expect === 'agent' ? !!me.agent : !!me.developer && !me.agent;
      out.push({
        step: label,
        status: ok ? 'ok' : 'fail',
        detail: me.agent
          ? `agent ${me.agent.agentKey} in ${me.workspace?.slug ?? '?'} (${me.projects.length} project(s))`
          : `@${me.developer?.handle} (${me.role}) in ${me.workspace?.slug ?? '?'}`,
      });
    } catch (e) {
      out.push({
        step: label,
        status: 'fail',
        detail: (e as Error).message,
        hint: 'Revoked, expired workspace membership, or a credential for another server. Log in or register again.',
      });
    }
  };
  if (health?.auth === 'required') {
    await who('developer credential', i.humanToken, 'human');
    await who('agent credential', i.agentToken, 'agent');
    const t = i.agentToken ?? i.humanToken;
    if (t)
      try {
        await new YcsClient({ baseUrl: i.apiUrl, token: t, fetch: f, retries: 0 }).streamTicket();
        out.push({ step: 'live updates', status: 'ok', detail: 'stream ticket issued' });
      } catch (e) {
        out.push({ step: 'live updates', status: 'fail', detail: (e as Error).message });
      }
  }
  if (i.sessionFile && existsSync(i.sessionFile)) {
    const mode = statSync(i.sessionFile).mode & 0o777;
    const holdsCredential = /"token"\s*:/.test(readFileSync(i.sessionFile, 'utf8'));
    if (mode & 0o077)
      out.push({
        step: 'session file',
        status: holdsCredential ? 'fail' : 'warn',
        detail: `${i.sessionFile} is mode ${mode.toString(8)}${holdsCredential ? ' and holds a credential' : ' (no credential stored)'}`,
        hint: `chmod 600 ${i.sessionFile}`,
      });
    else
      out.push({
        step: 'session file',
        status: 'ok',
        detail: `${i.sessionFile} (0${mode.toString(8)})`,
      });
  }
  return out;
}
