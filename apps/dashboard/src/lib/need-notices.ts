/**
 * Which rows of "Needs you" are worth a notice of the system while the window is not looked at:
 * only those that keep somebody from going on. A teammate's AI asks, a teammate hands work over, the
 * person's own AI asks them, or it stopped for a teammate's work on the same lines. Not an answer
 * that is ready, and not news: those wait without harm.
 */
import type { AgentQuestion, ChatHandover, ChatListItem } from '@ycs/protocol';
import { asks, placeOf } from './chats';
import { whyOf } from './needs';

export interface BlockingRow {
  /** One per thing that waits: the same again is never told twice. */
  key: string;
  title: string;
  /** Nothing that the row itself does not show. */
  body: string;
  /** Where a click on it goes. */
  href: string;
}

const NONE: ReadonlySet<string> = new Set();
const SHOWN = 200;

export function blockingRows(now: {
  me: string;
  questions?: AgentQuestion[];
  handovers?: ChatHandover[];
  chats?: ChatListItem[];
}): BlockingRow[] {
  return [
    ...(now.questions ?? []).map((q) => ({
      key: q.id,
      title: asks(q, true),
      body: q.text.slice(0, SHOWN),
      href: placeOf(q),
    })),
    ...(now.handovers ?? []).map((h) => ({
      key: h.id,
      title: `${h.from.name} hands over`,
      body: h.title.slice(0, SHOWN),
      // There is no chat before it is taken: the row with "Take" is in the sidebar of every page.
      href: '/',
    })),
    ...(now.chats ?? []).flatMap((c) => {
      const why = c.ownerId === now.me ? whyOf(c, NONE) : null;
      return why === 'asks' || why === 'paused'
        ? [
            {
              key: `${c.id}:asks:${c.updatedAt}`,
              title: c.title,
              // The chat's name and that it waits, never what is written in it.
              body: why === 'asks' ? 'Needs your answer' : 'Stopped for a teammate’s work',
              href: `/chats/${c.id}`,
            },
          ]
        : [];
    }),
  ];
}

/**
 * What to tell now, and what counts as told from here on. Each row once: also one that came while
 * the window was looked at, or while notices were off, is not told later.
 */
export function noticesFor(
  rows: BlockingRow[],
  told: readonly string[],
  window: { focused: boolean; on: boolean },
): { notify: BlockingRow[]; told: string[] } {
  const before = new Set(told);
  const fresh = rows.filter(
    (r, i) => !before.has(r.key) && rows.findIndex((x) => x.key === r.key) === i,
  );
  return {
    notify: window.focused || !window.on ? [] : fresh,
    told: [...told, ...fresh.map((r) => r.key)],
  };
}
