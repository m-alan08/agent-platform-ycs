/**
 * (1.19.0) What the person of this computer agreed to about their own setup, in the app's own dialogs
 * or at a terminal, never on a page. The worker reads it here and believes nobody else: a server or a
 * page that was taken over can turn none of it on.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type ConsentExecutor, consentFile } from '../consent';

/**
 * `setup`: it answers with their settings, skills and connectors. `unasked`: modes that ask nothing.
 * `trust:<project>/<repository>:<hash>`: what this repository brings, as it is now, may run.
 */
export type OwnRight = 'setup' | 'unasked' | `trust:${string}`;
type Agreed = Partial<Record<ConsentExecutor, Partial<Record<OwnRight, boolean>>>>;

export const agreedFile = () => join(dirname(consentFile()), 'own-setup.json');

function load(): Agreed {
  try {
    return existsSync(agreedFile())
      ? (JSON.parse(readFileSync(agreedFile(), 'utf8')) as Agreed)
      : {};
  } catch {
    return {}; // unreadable: nothing is agreed to
  }
}

/** Undefined: they were not asked. */
export const agreedTo = (ai: ConsentExecutor, what: OwnRight): boolean | undefined =>
  load()[ai]?.[what];

export function recordAgreed(ai: ConsentExecutor, what: OwnRight, yes: boolean): void {
  const all = load();
  const file = agreedFile();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const next = `${file}.${process.pid}`;
  writeFileSync(
    next,
    `${JSON.stringify({ ...all, [ai]: { ...all[ai], [what]: yes } }, null, 2)}\n`,
    {
      mode: 0o600,
    },
  );
  renameSync(next, file);
}

/** Together with the consent for its account. */
export function forgetAgreed(ai: ConsentExecutor): void {
  const all = load();
  if (!all[ai]) return;
  delete all[ai];
  writeFileSync(agreedFile(), `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
}

/** Something to agree to that came up while it worked. */
export interface OwnQuestion {
  right: OwnRight;
  /** For the text of the question. */
  repository?: string;
  files?: string[];
}

/** Waits until it is decided. False when nobody does. */
export async function untilAgreed(
  ai: ConsentExecutor,
  right: OwnRight,
  signal: AbortSignal,
): Promise<boolean> {
  while (!signal.aborted) {
    const yes = agreedTo(ai, right);
    if (yes !== undefined) return yes;
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}
