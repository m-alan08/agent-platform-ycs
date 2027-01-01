/** What the scripts with real AIs share. */

/** Looks again and again until there is something. */
export async function until<T>(
  what: string,
  f: () => Promise<T | undefined | false> | T | undefined | false,
  ms = 150_000,
): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const v = await f();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`waited too long: ${what}`);
}

/** In one line, in quotes. */
export const short = (t: string, n = 140) => `"${t.replace(/\s+/g, ' ').trim().slice(0, n)}"`;
