import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { addMember, createWorkspace, issueCredential, revokeCredential } from '../../storage/src';
import { newId } from '@ycs/protocol';
import { startServer } from '../../backend/test/helpers';
import { diagnose } from '../src/diagnose';
import { setTrustFileForTests, trustServer } from '../src/node';

let s: Awaited<ReturnType<typeof startServer>> | undefined;
let dir = '';
afterEach(async () => {
  await s?.close().catch(() => {});
  s?.cleanup();
  s = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  setTrustFileForTests(null);
});
const byStep = (cs: Array<{ step: string; status: string; hint?: string; detail: string }>) =>
  Object.fromEntries(cs.map((c) => [c.step, c]));

describe('ycs diagnose', () => {
  it('passes against a healthy auth server and explains a revoked credential', async () => {
    s = await startServer(undefined, undefined, { auth: 'required' });
    const db = s.app.db;
    const now = new Date().toISOString();
    const { human, agentCred } = db.tx(() => {
      const ws = createWorkspace(db, 'pilot', 'Pilot', now);
      const devId = newId('developer');
      db.run(
        'INSERT INTO developers (id, handle, doc) VALUES (?, ?, ?)',
        devId,
        'alan',
        JSON.stringify({
          schemaVersion: 1,
          id: devId,
          handle: 'alan',
          displayName: 'Alan',
          createdAt: now,
        }),
      );
      addMember(db, ws.id, devId, 'owner', now);
      const human = issueCredential(db, {
        kind: 'human',
        workspaceId: ws.id,
        developerId: devId,
        label: 'synthetic',
        nowIso: now,
      });
      return { human, agentCred: { workspaceId: ws.id, developerId: devId } };
    });
    // Register an agent with the developer credential to obtain a real agent credential.
    await s.call(
      'POST',
      '/projects',
      { slug: 'p1', name: 'P1', repositories: [] },
      { Authorization: `Bearer ${human.token}` },
    );
    const reg = await s.call<{ credential: { id: string; token: string } }>(
      'POST',
      '/agents/register',
      {
        agent: { agentKey: 'k:a', provider: 'codex', displayName: 'A', origin: 'test_client' },
        developer: { handle: 'alan' },
        session: { project: 'p1' },
      },
      { Authorization: `Bearer ${human.token}` },
    );
    const ok = byStep(
      await diagnose({
        apiUrl: s.url,
        apiUrlSource: 'test',
        humanToken: human.token,
        agentToken: reg.data.credential.token,
      }),
    );
    for (const step of [
      'server url',
      'transport',
      'trusted server',
      'reachable',
      'protocol',
      'auth mode',
      'developer credential',
      'agent credential',
      'live updates',
    ])
      expect(ok[step]?.status, step).toBe('ok');
    expect(ok['agent credential']!.detail).toMatch(/agent k:a in pilot/);

    revokeCredential(
      db,
      {
        kind: 'human',
        credentialId: 'admin',
        workspaceId: agentCred.workspaceId,
        developerId: agentCred.developerId,
        role: 'owner',
        agentId: null,
        projectScope: null,
      },
      reg.data.credential.id,
      now,
    );
    const revoked = byStep(
      await diagnose({
        apiUrl: s.url,
        apiUrlSource: 'test',
        humanToken: human.token,
        agentToken: reg.data.credential.token,
      }),
    );
    expect(revoked['agent credential']!.status).toBe('fail');
    expect(revoked['agent credential']!.hint).toMatch(/Revoked/);
  });

  it('explains a stopped local server', async () => {
    s = await startServer();
    const url = s.url;
    await s.close();
    const r = byStep(await diagnose({ apiUrl: url, apiUrlSource: 'test' }));
    expect(r.reachable!.status).toBe('fail');
    expect(r.reachable!.hint).toMatch(/is the backend running/);
  });

  it('gives tailnet-specific hints without contacting the network', async () => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-diag-'));
    const env = { YCS_CREDENTIALS_FILE: join(dir, 'credentials.json') } as NodeJS.ProcessEnv;
    setTrustFileForTests(join(dir, 'trusted-servers.json'));
    const url = 'https://ycs-host.example-tailnet.ts.net/v1';
    // Untrusted: credentials are never sent; DNS failure points at Tailscale/MagicDNS.
    const nx = Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
    const a = byStep(
      await diagnose({
        apiUrl: url,
        apiUrlSource: 'test',
        humanToken: 'ycs_h_synthetic',
        env,
        lookupImpl: async () => {
          throw nx;
        },
      }),
    );
    expect(a['trusted server']!.status).toBe('fail');
    expect(a.dns!.hint).toMatch(/MagicDNS/);
    // Trusted, resolves, but TLS fails.
    trustServer(url);
    const tls = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'ERR_TLS_CERT_ALTNAME_INVALID' },
    });
    const b = byStep(
      await diagnose({
        apiUrl: url,
        apiUrlSource: 'test',
        env,
        lookupImpl: async () => ({ address: '100.64.0.10' }),
        fetchImpl: (async () => {
          throw tls;
        }) as unknown as typeof fetch,
      }),
    );
    expect(b['trusted server']!.status).toBe('ok');
    expect(b.reachable!.hint).toMatch(/HTTPS certificates enabled/);
  });
});
