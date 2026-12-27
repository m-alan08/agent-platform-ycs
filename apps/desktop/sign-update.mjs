/**
 * node sign-update.mjs [zip] [version]    signs release/Agentycs.zip for the button "Update"
 *
 * AGENTYCS_UPDATE_KEY is the private key (PEM, Ed25519). Its public half is in src/update-key.ts.
 */
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { UPDATE_KEY, signedText } from './src/update-key.ts';

const here = dirname(fileURLToPath(import.meta.url));

export async function signUpdate(zip, version, secret, known) {
  let key;
  try {
    key = createPrivateKey(secret);
  } catch {
    // Its own words might repeat some of it.
    throw new Error('AGENTYCS_UPDATE_KEY is not a private key');
  }
  const plain = (k) => createPublicKey(k).export({ type: 'spki', format: 'pem' });
  if (!known) throw new Error('src/update-key.ts has no key yet');
  if (key.asymmetricKeyType !== 'ed25519' || plain(key) !== plain(known))
    throw new Error('AGENTYCS_UPDATE_KEY does not belong to the key in src/update-key.ts');
  const sum = createHash('sha256');
  await pipeline(createReadStream(zip), sum);
  const sha256 = sum.digest('hex');
  const signature = sign(null, globalThis.Buffer.from(signedText(version, sha256)), key).toString(
    'base64',
  );
  writeFileSync(`${zip}.sig`, `${sha256}\n${signature}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { version } = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
  const [zip = join(here, 'release', 'Agentycs.zip'), v = version] = process.argv.slice(2);
  try {
    await signUpdate(zip, v, process.env.AGENTYCS_UPDATE_KEY ?? '', UPDATE_KEY);
  } catch (e) {
    console.error(`sign-update: ${e.message}`);
    process.exitCode = 1;
  }
}
