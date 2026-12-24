/**
 * Accept what people type and tidy it, without guessing where it gives access or sends something:
 * a scheme somebody wrote is never changed, and nothing but this computer is ever given http.
 */
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i;

export function tidyServerUrl(typed: string): string {
  // Only beside a dot, colon or slash: between two words it could mean either of two hosts.
  let s = typed.trim().replace(/\s*([:/.])\s*/g, '$1');
  // Chrome would encode a space into the host and call it an address.
  if (!s || /\s/.test(s)) return s;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `${LOCAL.test(s) ? 'http' : 'https'}://${s}`;
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return s;
  }
  // Left as it is, to be refused: the part before @ reads like the server and is not.
  if (url.username || url.password) return s;
  const path = url.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '');
  return `${url.protocol}//${url.host}${path}/v1`;
}

export function serverUrlProblem(value: string): string | null {
  if (!value) return 'Enter the server’s address';
  if (/\s/.test(value.trim())) return 'Remove the space';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'This is not an address';
  }
  if (url.username || url.password) return 'Remove the part before @';
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'Start with https://';
  if (url.protocol === 'http:' && !LOCAL.test(url.host)) return 'Use https://';
  if (!url.hostname.includes('.') && !LOCAL.test(url.host)) return 'Missing a dot';
  return null;
}

export const tidyHandle = (typed: string) => typed.trim().replace(/^@+/, '').toLowerCase();

/** A handle or a short name, as the protocol's `Slug` takes it. */
export function slugProblem(value: string): string | null {
  if (value.length < 2) return 'At least 2 characters';
  if (value.length > 64) return 'At most 64 characters';
  return /^[a-z0-9][a-z0-9-]*$/.test(value) ? null : 'Letters, numbers and dashes only';
}

export const tidySlug = (typed: string) => tidyHandle(typed).replace(/[\s_]+/g, '-');

/** A GitHub address becomes owner/name. Anything else stays as it was typed, trimmed. */
export function tidyRepository(typed: string): string {
  const s = typed.trim();
  const m =
    /^(?:(?:https?:\/\/|ssh:\/\/git@)?(?:www\.)?github\.com\/|git@github\.com:)([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/?#].*)?$/i.exec(
      s,
    );
  return m ? `${m[1]}/${m[2]}` : s;
}

export function pathsProblem(typed: string): string | null {
  const paths = splitPaths(typed);
  if (!paths.length) return 'Name a file or a folder';
  const outside = paths.find(
    (p) => /^[/~]|^[A-Za-z]:[\\/]/.test(p) || p.split(/[\\/]/).includes('..'),
  );
  return outside ? `${outside} is outside the repository` : null;
}

/** Paths separated by commas, spaces or lines. Shown to the person as separate items. */
export const splitPaths = (typed: string): string[] => [
  ...new Set(
    typed
      .split(/[\s,]+/)
      .map((p) => p.replace(/^(\.\/)+/, ''))
      .filter(Boolean),
  ),
];
