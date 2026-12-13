import { describe, expect, it } from 'vitest';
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
