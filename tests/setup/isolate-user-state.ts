/**
 * The per-user files (trusted servers, run consent, repository allowlist) are in a throwaway folder
 * for as long as tests run. They are found through the OS account, deliberately not through $HOME, so
 * a test without a file of its own would otherwise use the real ones. The same goes for what a test
 * still does after its time limit, when its `afterEach` has already put its own files away.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach } from 'vitest';
import { setTrustFileForTests } from '../../packages/client/src/node';
import { setConsentFile } from '../../packages/client/src/runtime/consent';
import { setRepoAllowlistFile } from '../../packages/client/src/runtime/repo';
import { setUserFolderForTests } from '../../packages/client/src/user-folder';

const dir = mkdtempSync(join(tmpdir(), 'ycs-user-state-'));
setUserFolderForTests(dir);
// Not the file that the test before had set for itself.
beforeEach(() => {
  setTrustFileForTests(null);
  setConsentFile(null);
  setRepoAllowlistFile(null);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
