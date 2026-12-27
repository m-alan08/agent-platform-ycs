/**
 * (1.21.0) Whether this computer has the internet. Without it, the programs of the AIs fail with words
 * of their own that help nobody, such as "plan model not specified".
 */
import { lookup } from 'node:dns/promises';

const PLACES = ['api.anthropic.com', 'chatgpt.com', 'www.googleapis.com', 'api.x.ai'];
const LOOK_MS = 2_000;

export const NO_INTERNET = 'Your computer has no internet.';

/** Any doubt is a yes: then the program's own words stay. */
export async function online(
  find: (host: string) => Promise<unknown> = lookup,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  // Behind a company's proxy only that one knows the names of the internet.
  if (env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy) return true;
  let limit: NodeJS.Timeout | undefined;
  const late = new Promise<boolean>((r) => (limit = setTimeout(() => r(true), LOOK_MS)));
  const any = Promise.any(PLACES.map((p) => find(p))).then(
    () => true,
    () => false,
  );
  return Promise.race([any, late]).finally(() => clearTimeout(limit));
}
