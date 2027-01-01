/**
 * What the giver of a chat's work is told of it, in one line under the chat's name, and what goes
 * along when they changed what the preview showed.
 */
import type { ChatHandover, HandoverPreview } from '@ycs/protocol';

export interface Receipt {
  text: string;
  /** The handover that can still be taken back. */
  takeBack?: string;
}

/**
 * Of the newest one given from this chat. While it waits: for whom, and that it can be taken back.
 * Once decided: what the teammate did, until the chat is written in again. Nothing for one that was
 * taken back: its giver did that themselves.
 */
export function receiptOf(
  given: ChatHandover[] | undefined,
  chat: { updatedAt: string },
): Receipt | null {
  const h = given?.[0];
  if (!h) return null;
  if (h.state === 'waiting') return { text: `Waiting on ${h.to.name}`, takeBack: h.id };
  if (h.state === 'withdrawn' || (h.decidedAt ?? '') < chat.updatedAt) return null;
  return { text: h.state === 'taken' ? `${h.to.name} took it` : `${h.to.name} dismissed it` };
}

/**
 * What to send with a handover. The end of the chat only when its person changed it: otherwise the
 * server sends what the chat ends with at that moment, which is what the preview showed.
 */
export const givenWith = (
  preview: HandoverPreview | null | undefined,
  edited: { said: string; tried: string },
) => ({
  ...(preview && edited.said !== preview.said ? { said: edited.said } : {}),
  ...(edited.tried.trim() ? { tried: edited.tried.trim() } : {}),
});
