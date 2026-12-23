/**
 * Every test starts with the per-user files (trusted servers, run consent, repository allowlist)
 * pointed at a throwaway directory. They are found through the OS account, deliberately not
 * through $HOME, so a test that forgets its own override would otherwise use the real ones.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach } from 'vitest';
import { setTrustFileForTests } from '../../packages/client/src/node';
import { setConsentFileForTests } from '../../packages/client/src/runtime/consent';
import { setRepoAllowlistFileForTests } from '../../packages/client/src/runtime/repo';

const dir = mkdtempSync(join(tmpdir(), 'ycs-user-state-'));
const isolate = () => {
  setTrustFileForTests(join(dir, 'trusted-servers.json'));
  setConsentFileForTests(join(dir, 'runtime-consent.json'));
  setRepoAllowlistFileForTests(join(dir, 'repositories.json'));
};
isolate();
beforeEach(isolate);
afterAll(() => rmSync(dir, { recursive: true, force: true }));
