/**
 * Loaded into a stand-in cloud computer (fake-docker.mjs) before its own program. The settings of its
 * person are found through the OS account, which in a real container belongs to one person. Here all
 * of them share the account of whoever runs the tests, whose real settings stay untouched.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setUserFolderForTests } from '../../packages/client/src/user-folder';

setUserFolderForTests(join(homedir(), '.config', 'ycs'));
