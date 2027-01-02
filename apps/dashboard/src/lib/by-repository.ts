import type { ChatListItem } from '@ycs/protocol';

export interface ChatGroup {
  id: string;
  /** Empty: the repository is not known here. */
  name: string;
  chats: ChatListItem[];
}

/**
 * Chats under the repository they work in, the repository with the newest chat first, each in the
 * order it came in. One group while they are all of one repository: nothing needs telling apart.
 */
export function byRepository(
  chats: ChatListItem[],
  nameOf: (projectId: string) => string | undefined,
): ChatGroup[] {
  const groups = new Map<string, ChatGroup>();
  for (const c of chats) {
    const g = groups.get(c.projectId) ?? {
      id: c.projectId,
      name: nameOf(c.projectId) ?? '',
      chats: [],
    };
    g.chats.push(c);
    groups.set(c.projectId, g);
  }
  return [...groups.values()];
}

/** How many of a repository's chats stand there before "Show all". */
export const FEW = 5;

/**
 * Work that is over: its pull request is merged or closed and nothing about it waits. Such a chat
 * leaves the list for the fold at its end, as in Claude Code and Cursor, and comes back when it is
 * written to again (new work has no pull request yet).
 */
export const isAway = (c: ChatListItem, open: string) =>
  // Or its person kept another chat of its set: it stays readable there.
  (!!c.landed || c.kept === false) &&
  !waitsOnOthers(c, open) &&
  !c.pinned &&
  !c.unread &&
  open !== `/chats/${c.id}` &&
  (c.status.state === 'done' || c.status.state === 'stopped');

/** What the fold of such chats is called: only work with a pull request is "merged". */
export const awayLabel = (chats: ChatListItem[]) =>
  chats.every((c) => c.landed) ? 'Merged' : chats.some((c) => c.landed) ? 'Put away' : 'Not kept';

/**
 * It is another person's turn: a teammate has its handover, or what its AI asked theirs, and has
 * not decided. Nothing in it is for its own person to do and no AI is at work, so it stands in a
 * fold of its own. Not while it asks, failed or has news: that is its person's turn again.
 */
export const waitsOnOthers = (c: ChatListItem, open: string) =>
  !!c.waitsFor &&
  !c.pinned &&
  !c.unread &&
  open !== `/chats/${c.id}` &&
  (c.status.state === 'done' || c.status.state === 'stopped');

/** Under such a chat, and in it. */
export const waitingLine = (c: Pick<ChatListItem, 'waitsFor'>) =>
  c.waitsFor ? `Waiting on ${c.waitsFor.name}` : null;
