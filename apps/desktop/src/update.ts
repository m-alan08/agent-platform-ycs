/** Whether there is a newer app. It is offered, never installed by itself. */
const parts = (v: string) => /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(v)?.slice(1).map(Number);

/** False for anything that is not a plain version. */
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [parts(a), parts(b)];
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i]! > y[i]!;
}

export const RELEASES = 'https://api.github.com/repos/m-alan08/agent-platform-ycs/releases/latest';

/** The newest published version, when it is newer. Null also when nobody answers. */
export async function newerVersion(
  mine: string,
  get: typeof fetch = fetch,
  address = RELEASES,
): Promise<string | null> {
  try {
    const r = await get(address, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!r.ok) return null;
    const { tag_name: tag, draft, prerelease } = (await r.json()) as Record<string, unknown>;
    if (typeof tag !== 'string' || draft || prerelease || !isNewer(tag, mine)) return null;
    return tag.replace(/^v/, '');
  } catch {
    return null;
  }
}
