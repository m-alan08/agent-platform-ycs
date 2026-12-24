/**
 * Loaded into a stand-in cloud computer (fake-docker.mjs) before its own program. The list of
 * repositories is found through the OS account, which in a real container belongs to one person.
 * Here all of them share the account of whoever runs the tests, whose real list stays untouched.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setRepoAllowlistFileForTests } from '../../packages/client/src/runtime/repo';

setRepoAllowlistFileForTests(join(homedir(), '.config', 'ycs', 'repositories.json'));
