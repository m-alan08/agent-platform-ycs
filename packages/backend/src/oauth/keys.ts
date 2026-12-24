/** Secrets of the OAuth server: the key that signs identity tokens, and the one for its cookies. */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { dirname } from 'node:path';
import type { JWK } from 'oidc-provider';
import { makePrivateFile } from '@ycs/storage';
import { z } from 'zod';

const Keys = z.object({
  jwks: z.object({
    keys: z.array(z.looseObject({ kty: z.literal('RSA'), d: z.string() })).min(1),
  }),
  cookies: z.array(z.string().min(32)).min(1),
});
export interface OAuthKeys {
  jwks: { keys: JWK[] };
  cookies: string[];
}

const createKeys = (): OAuthKeys => ({
  jwks: {
    keys: [
      {
        ...generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' }),
        use: 'sig',
        alg: 'RS256',
      } as JWK,
    ],
  },
  cookies: [randomBytes(32).toString('base64url')],
});

/** Read the key file, or create it (0600). Without a file the keys last until the next start. */
export function loadKeys(file: string | undefined): OAuthKeys {
  if (!file) return createKeys();
  if (!existsSync(file)) writePrivate(file, JSON.stringify(createKeys()));
  const warning = makePrivateFile(file);
  if (warning) console.warn(`[ycs] ${warning}`);
  try {
    return Keys.parse(JSON.parse(readFileSync(file, 'utf8'))) as OAuthKeys;
  } catch {
    // Not the parser's own message: it can quote the file.
    throw new Error(`YCS_OAUTH_KEYS_FILE: ${file} is not a readable key file`);
  }
}

/**
 * The file appears complete or not at all, readable by this account only. Unless told so it never
 * replaces one another process just made.
 */
export function writePrivate(file: string, content: string, replace = false): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}`;
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    writeSync(fd, content);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    if (replace) renameSync(tmp, file);
    else linkSync(tmp, file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  } finally {
    rmSync(tmp, { force: true });
  }
}
