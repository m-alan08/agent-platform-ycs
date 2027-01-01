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
