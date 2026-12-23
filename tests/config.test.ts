import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../packages/backend/src/config';

describe('demo versus live data separation', () => {
  it('uses separate database files for live and demo modes', () => {
    const live = loadConfig({});
    const demo = loadConfig({ YCS_DATA_MODE: 'demo' });
    expect(live.dataMode).toBe('live');
    expect(demo.dataMode).toBe('demo');
    expect(live.dbPath).toMatch(/data\/ycs\.sqlite$/);
    expect(demo.dbPath).toMatch(/data\/demo\.sqlite$/);
    expect(live.dbPath).not.toBe(demo.dbPath);
  });

  it('refuses to bind to non-loopback interfaces (no auth in v0.1)', () => {
    expect(() => loadConfig({ YCS_HOST: '0.0.0.0' })).toThrow(/YCS_AUTH=required/);
    expect(loadConfig({ YCS_HOST: '0.0.0.0', YCS_AUTH: 'required' }).host).toBe('0.0.0.0');
    expect(() => loadConfig({ YCS_AUTH: 'yes' })).toThrow(/YCS_AUTH/);
    expect(loadConfig({ YCS_HOST: 'localhost' }).host).toBe('localhost');
  });

  it('only allows the local dashboard origin by default', () => {
    expect(loadConfig({}).allowedOrigins).toEqual([
      'http://localhost:3317',
      'http://127.0.0.1:3317',
    ]);
  });
});

describe('settings that would otherwise be misread', () => {
  it.each([
    [{ YCS_DATA_MODE: 'Demo' }, /YCS_DATA_MODE must be/], // would have opened the live database
    [{ YCS_ISOLATED: 'true' }, /YCS_ISOLATED must be/], // likewise
    [{ YCS_TRUST_PROXY: 'yes' }, /YCS_TRUST_PROXY must be/],
    [{ YCS_PORT: 'abc' }, /YCS_PORT must be/],
    [{ YCS_PORT: '43170000' }, /YCS_PORT must be/],
    [{ YCS_PORT: '80.5' }, /YCS_PORT must be/],
  ])('refuses %o', (env, message) => {
    expect(() => loadConfig(env)).toThrow(message);
  });

  it('treats an empty variable as unset', () => {
    const empty = loadConfig({ YCS_DB: '', YCS_PORT: '', YCS_HOST: '', YCS_DATA_MODE: '' });
    // SQLite would open '' as a temporary database that vanishes on exit.
    expect(empty).toEqual(loadConfig({}));
    expect(empty.port).toBe(4317);
    expect(loadConfig({ YCS_PORT: '0' }).port).toBe(0);
  });
});

describe('sign-in with GitHub', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ycs-config-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const key = join(dir, 'key.pem');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  writeFileSync(key, privateKey.export({ type: 'pkcs1', format: 'pem' }));
  const env = {
    YCS_AUTH: 'required',
    YCS_GITHUB_APP_ID: '1',
    YCS_GITHUB_APP_SLUG: 'agentycs',
    YCS_GITHUB_CLIENT_ID: 'id',
    YCS_GITHUB_CLIENT_SECRET: 'secret',
    YCS_GITHUB_PRIVATE_KEY_FILE: key,
  };

  it('is off by default and on with all settings', () => {
    expect(loadConfig({ YCS_AUTH: 'required' }).github).toBeUndefined();
    expect(loadConfig(env).github).toMatchObject({ appId: '1', slug: 'agentycs' });
  });

  it('names what is missing or unreadable instead of starting half configured', () => {
    expect(() => loadConfig({ ...env, YCS_GITHUB_CLIENT_SECRET: '' })).toThrow(
      /YCS_GITHUB_CLIENT_SECRET/,
    );
    expect(() => loadConfig({ ...env, YCS_AUTH: 'off' })).toThrow(/YCS_AUTH=required/);
    expect(() => loadConfig({ ...env, YCS_GITHUB_PRIVATE_KEY_FILE: join(dir, 'none') })).toThrow(
      /not a readable PEM/,
    );
  });

  it('accepts one form of public address and serves its host', () => {
    const c = loadConfig({ YCS_PUBLIC_URL: 'https://ycs.example.com', YCS_PUBLIC_HOSTS: 'other' });
    expect(c.publicHosts).toEqual(['other', 'ycs.example.com']);
    expect(loadConfig({ YCS_PUBLIC_URL: 'http://127.0.0.1:4317' }).publicUrl).toBeDefined();
    for (const bad of [
      'https://a.example/',
      'https://a.example/x',
      'http://a.example',
      'a.example',
    ])
      expect(() => loadConfig({ YCS_PUBLIC_URL: bad }), bad).toThrow(/YCS_PUBLIC_URL/);
  });
});
