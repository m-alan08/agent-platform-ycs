/** The few words for what a chat's person lets teammates have. */
import type { ChatGuest, ChatListItem, LearnedLine } from '@ycs/protocol';

/** Under the chat's name, for its owner: who is let in and for what. */
export const letInLine = (g: ChatGuest): string =>
  `${g.name} can read${g.write ? ' and write' : ''}`;

/** In place of the box for writing, for somebody who is not the chat's owner. */
export function writesHere(chat: Pick<ChatListItem, 'guest' | 'ownerName'>): string | null {
  if (chat.guest === 'write') return null;
  return `Only ${chat.ownerName} can write here.`;
}

/** Who added a line and when, as one quiet line. `old`: the owner is asked to look at it. */
export const learnedBy = (
  l: Pick<LearnedLine, 'by' | 'at' | 'old'>,
  day: (iso: string) => string,
) => `${l.by.name} · ${day(l.at)}${l.old ? ' · old' : ''}`;

/** A line as it may be added: one line, not empty. */
export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
