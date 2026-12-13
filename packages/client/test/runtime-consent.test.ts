import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  hasConsent,
  recordConsent,
  revokeConsent,
  setConsentFileForTests,
} from '../src/runtime/consent';

const run = promisify(execFile);
const CLI = join(__dirname, '..', 'bin', 'ycs.mjs');
let dir: string | undefined;
afterEach(() => {
  setConsentFileForTests(null);
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('managed-run consent', () => {
  it('is per executor, private, and revocable', () => {
    dir = mkdtempSync(join(tmpdir(), 'ycs-consent-'));
    const f = join(dir, 'runtime-consent.json');
    setConsentFileForTests(f);
    expect(hasConsent('claude')).toBe(false);
    recordConsent('claude');
    expect(hasConsent('claude')).toBe(true);
    expect(hasConsent('codex')).toBe(false); // consent to one provider is not consent to another
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(f, 'utf8')).claude.version).toBe(1);
    revokeConsent('claude');
    expect(hasConsent('claude')).toBe(false);
    expect(existsSync(f)).toBe(false);
  });

  it('cannot be given without an interactive terminal (refused before anything is written)', async () => {
    const r = await run(process.execPath, [CLI, 'runtime', 'consent', '--executor', 'claude'], {
      env: { ...process.env, YCS_API_URL: 'http://127.0.0.1:9/v1' },
    }).catch((e: { stderr: string; code: number }) => e);
    expect((r as { code: number }).code).not.toBe(0);
    expect((r as { stderr: string }).stderr).toMatch(/person at an interactive terminal/);
  });
});
