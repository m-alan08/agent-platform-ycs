/**
 * The folder of this person's own settings on this computer: the servers they trust, their consent
 * to managed runs (and what is kept beside it) and the repositories that runs may use. It is found
 * through the OS account (os.userInfo), not $HOME: that is an environment variable which a launch
 * configuration could set.
 */
import { userInfo } from 'node:os';
import { join } from 'node:path';

let forTests: string | null = null;

/**
 * In-process tests only, and like `setTrustFileForTests` not reachable through environment variables
 * or files. There is no way back to the real folder: a test that reached its time limit still runs
 * after everything it had set was undone, and must not find the person's own files then.
 */
export function setUserFolderForTests(path: string): void {
  forTests = path;
}

export const userFolder = (): string => forTests ?? join(userInfo().homedir, '.config', 'ycs');
