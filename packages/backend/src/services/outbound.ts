/**
 * The one way this server writes to somebody else's: a push service of a browser's maker, or
 * Slack. A short wait, no redirect followed, and nothing of the answer but its status is kept.
 * Tests put a stand-in here.
 */
export type Post = (
  url: string,
  init: { headers: Record<string, string>; body: string | Uint8Array },
) => Promise<{ status: number }>;

const WAIT_MS = 10_000;

export const post: Post = async (url, init) => {
  const res = await fetch(url, {
    method: 'POST',
    headers: init.headers,
    body: init.body as BodyInit,
    redirect: 'error',
    signal: AbortSignal.timeout(WAIT_MS),
  });
  // Read to its end, so that the connection is free again. What it says is nobody's to keep.
  await res.arrayBuffer().catch(() => {});
  return { status: res.status };
};
