/** Who is in a channel, and the way to it for somebody who is not. */
import type { ChannelPerson } from '@ycs/protocol';

/** Everybody of its project. Whoever has no list of projects is in all of them. */
export const peopleIn = (team: ChannelPerson[], projectId: string) =>
  team.filter((p) => p.projectIds?.includes(projectId) ?? true);

export const peopleText = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;

export const isChannelPath = (path: string) => /^\/channels\/[^/]+/.test(path);

/** Where somebody goes on after signing in: a link to one channel or chat leads there. */
export const backTo = (path: string, search = ''): string | undefined =>
  isChannelPath(path) || /^\/chats\/[^/]+/.test(path) ? path + search : undefined;

/** How long one move to another organization counts, so that two windows do not send each other about. */
const MOVED_MS = 15_000;
const MOVED = 'ycs.moved';

/** Whether this window may change the organization for a channel now. Says yes once in a while. */
export function mayMove(now = Date.now()): boolean {
  try {
    if (now - Number(sessionStorage.getItem(MOVED) ?? 0) < MOVED_MS) return false;
    sessionStorage.setItem(MOVED, String(now));
    return true;
  } catch {
    return false; // it could not be remembered
  }
}
