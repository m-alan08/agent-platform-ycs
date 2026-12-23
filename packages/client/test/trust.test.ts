import { chmodSync, existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  agentCredential,
  isTrustedServer,
  listTrustedServers,
  normalizeServer,
  setTrustFileForTests,
  trustFile,
  trustServer,
  untrustServer,
} from '../src/node';

let dir = '';
afterEach(() => {
  setTrustFileForTests(null);
  if (dir) rmSync(dir, { recursive: true, force: true });
});
const setup = () => {
  dir = mkdtempSync(join(tmpdir(), 'ycs-trust-'));
  setTrustFileForTests(join(dir, 'trust', 'trusted-servers.json'));
  return {} as NodeJS.ProcessEnv;
};
const SERVER = 'https://ycs-host.example-tailnet.ts.net/v1';
const AGENT = 'ycs_a_synthetic_agent_token_abcdefghijklmnopqrstuvwxyz';

describe('trusted servers', () => {
  it('trusts loopback implicitly and https servers only when a human recorded them', () => {
    setup();
    expect(isTrustedServer('http://127.0.0.1:4317/v1')).toBe(true);
    expect(isTrustedServer(SERVER)).toBe(false);
    trustServer(`${SERVER}/`);
    expect(listTrustedServers()).toEqual([SERVER]);
    expect(statSync(trustFile()).mode & 0o777).toBe(0o600);
    expect(isTrustedServer(SERVER)).toBe(true);
    // Exact match only: another host or path on the same domain is not trusted.
    expect(isTrustedServer('https://evil.example-tailnet.ts.net/v1')).toBe(false);
    expect(isTrustedServer('https://ycs-host.example-tailnet.ts.net/other')).toBe(false);
    expect(() => trustServer('http://ycs-host.example-tailnet.ts.net/v1')).toThrow(/only https/);
    expect(() => normalizeServer('https://user:pw@host/v1')).toThrow(/credentials/);
    untrustServer(SERVER);
    expect(isTrustedServer(SERVER)).toBe(false);
  });

  it('does not write the list when there is nothing to remove', () => {
    setup();
    untrustServer('http://127.0.0.1:4317/v1');
    untrustServer(SERVER);
    expect(existsSync(trustFile())).toBe(false);
  });

  it('gives provider processes only agent credentials, only for trusted servers', () => {
    const env = setup();
    const session = join(dir, 'session.json');
    writeFileSync(session, JSON.stringify({ apiUrl: SERVER, agentKey: 'k', token: AGENT }), {
      mode: 0o600,
    });
    expect(() => agentCredential({ apiUrl: SERVER, sessionFile: session, env })).toThrow(
      /not a trusted YCS server/,
    );
    trustServer(SERVER);
    expect(agentCredential({ apiUrl: SERVER, sessionFile: session, env }).token).toBe(AGENT);
    // A session written for another server contributes nothing.
    expect(
      agentCredential({ apiUrl: 'http://127.0.0.1:4317/v1', sessionFile: session, env }).token,
    ).toBeUndefined();
    // Developer credentials are refused for provider processes.
    expect(() =>
      agentCredential({
        apiUrl: SERVER,
        env: { ...env, YCS_TOKEN: 'ycs_h_synthetic_dev_token_abcdefghijklmnopqrstuvwxyz' },
      }),
    ).toThrow(/agent credential/);
    // A readable-by-others session file holding a credential is refused.
    chmodSync(session, 0o644);
    expect(() => agentCredential({ apiUrl: SERVER, sessionFile: session, env })).toThrow(/0600/);
  });
});

describe('redirects', () => {
  it('never follows a redirect, so a token cannot leak to another origin', async () => {
    const { createServer } = await import('node:http');
    const { YcsClient } = await import('../src/index');
    const seen: Array<string | undefined> = [];
    const target = createServer((req, res) => {
      seen.push(req.headers.authorization);
      res.end('{"data":{}}');
    });
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
    const tport = (target.address() as { port: number }).port;
    const redirector = createServer((_req, res) => {
      res.writeHead(307, { Location: `http://localhost:${tport}/v1/me` });
      res.end();
    });
    await new Promise<void>((r) => redirector.listen(0, '127.0.0.1', r));
    const rport = (redirector.address() as { port: number }).port;
    try {
      const c = new YcsClient({
        baseUrl: `http://127.0.0.1:${rport}/v1`,
        token: 'ycs_a_synthetic_agent_token_abcdefghijklmnopqrstuvwxyz',
        retries: 0,
      });
      await expect(c.me()).rejects.toThrow();
      expect(seen).toEqual([]);
    } finally {
      redirector.close();
      target.close();
    }
  });
});
