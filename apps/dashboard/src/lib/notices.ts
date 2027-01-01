/**
 * Notices of the system, for a question that comes while no window of the dashboard is looked at, and
 * for a chat that is ready or needs its person while they look at something else.
 * The browser is asked once, on a click. What it or the person refuses is not asked for again.
 */
import type { ChatListItem } from '@ycs/protocol';
import { theApp } from './desktop';
import { type BlockingRow, noticesFor } from './need-notices';

const ON = 'ycs.notices';
/** The questions somebody was told of, or had before their eyes, in any window. */
const KNOWN = 'ycs.noticed';
const KEPT = 200;

export type Notices = 'on' | 'off' | 'refused' | 'impossible';

export function noticesNow(): Notices {
  if (typeof Notification === 'undefined' || !window.isSecureContext) return 'impossible';
  if (Notification.permission === 'denied') return 'refused';
  // Who installed the app gets them, until they say no. macOS asks them once.
  const on = localStorage.getItem(ON) ?? (theApp() ? '1' : '0');
  return Notification.permission === 'granted' && on === '1' ? 'on' : 'off';
}

/** Never asked for so far: the only time the button stands beside the questions. */
export const neverAsked = () =>
  !theApp() && noticesNow() === 'off' && localStorage.getItem(ON) === null;

export async function switchNotices(on: boolean): Promise<Notices> {
  // Also when the question is closed without an answer: it does not come back by itself.
  localStorage.setItem(ON, '0');
  if (on && (await Notification.requestPermission()) === 'granted') localStorage.setItem(ON, '1');
  return noticesNow();
}

const known = (): string[] => {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(KNOWN) ?? '[]');
    return Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

const front = (n: Notification) => {
  void theApp()?.front?.();
  window.focus();
  n.close();
};

/** One window at a time, so that two of them never tell of the same question. */
const alone = (fn: () => void) =>
  navigator.locks ? navigator.locks.request(KNOWN, fn).then(() => {}) : Promise.resolve(fn());

/** Rows of "Needs you" that keep somebody waiting: once in all windows, while none is looked at. */
export function needNotice(rows: BlockingRow[], open: (href: string) => void) {
  return alone(() => {
    const before = known();
    const focused = !document.hidden && document.hasFocus();
    const { notify, told } = noticesFor(rows, before, { focused, on: noticesNow() === 'on' });
    if (told.length === before.length) return;
    localStorage.setItem(KNOWN, JSON.stringify(told.slice(-KEPT)));
    for (const r of notify)
      try {
        const n = new Notification(r.title, { body: r.body, tag: r.key });
        n.onclick = () => (front(n), open(r.href));
      } catch {
        // Some phones have notices only for installed apps. The count in the title is there.
      }
  });
}

export type News = 'ready' | 'failed' | 'asks';

const newsOf = (c: ChatListItem): News | 'busy' | null => {
  const { state, asks: asked, paused } = c.status;
  if (asked || paused) return 'asks';
  if (state === 'queued' || state === 'working') return 'busy';
  if (state === 'done') return 'ready';
  return state === 'stopped' ? null : 'failed';
};
/** How each chat of this person stands. One that is answered in the AI's own app is that app's to tell. */
export const standing = (chats: ChatListItem[], me: string) =>
  new Map(chats.filter((c) => c.ownerId === me && !c.from).map((c) => [c.id, newsOf(c)]));

/** What has come since: an answer that ended, or a question. */
export const cameSince = (before: ReturnType<typeof standing>, now: ReturnType<typeof standing>) =>
  [...now].flatMap(([id, is]) => {
    const was = before.get(id);
    const news = is === 'asks' ? was !== 'asks' : was === 'busy' || was === 'asks';
    return is && is !== 'busy' && was !== undefined && news ? [{ id, is }] : [];
  });

const SAYS: Record<News, string> = {
  ready: 'Answer ready',
  failed: 'No answer',
  asks: 'Needs your answer',
};
/** More than this at once are one notice. */
const TOGETHER = 3;

/** What to say: the chat's name and how it stands, never what is written in it. */
export const wordsOf = (news: Array<{ id: string; is: News; title: string }>) =>
  news.length > TOGETHER
    ? [
        {
          title: `${news.length} chats ${news.every((n) => n.is === 'ready') ? 'are ready' : 'have news'}`,
          body: '',
          id: news[0]!.id,
        },
      ]
    : news.map((n) => ({ title: n.title, body: SAYS[n.is], id: n.id }));

/** Once in all windows, and only for chats that nobody looks at. */
export function chatNotice(
  news: Array<{ id: string; is: News; title: string; at: string }>,
  open: (id: string) => void,
) {
  return alone(() => {
    const before = known();
    const key = (n: (typeof news)[number]) => `${n.id}:${n.is}:${n.at}`;
    const fresh = news.filter((n) => !before.includes(key(n)));
    if (!fresh.length) return;
    localStorage.setItem(KNOWN, JSON.stringify([...before, ...fresh.map(key)].slice(-KEPT)));
    if (noticesNow() !== 'on') return;
    for (const w of wordsOf(fresh))
      try {
        const n = new Notification(w.title, { body: w.body, tag: w.id });
        n.onclick = () => (front(n), open(w.id));
      } catch {
        // As above.
      }
  });
}

/** What to say of channels: which one, never what is written in it. */
export const wordsOfChannels = (news: Array<{ id: string; name: string; forYou: number }>) =>
  news.length > TOGETHER
    ? [{ title: `${news.length} channels have news for you`, body: '', id: news[0]!.id }]
    : news.map((n) => ({ title: `# ${n.name}`, body: `${n.forYou} for you`, id: n.id }));

const MINUTE_MS = 60_000;

/** Something in a channel waits for this person, mentions them or answers them. Once in all windows. */
export function channelNotice(
  news: Array<{ id: string; name: string; forYou: number }>,
  open: (id: string) => void,
) {
  return alone(() => {
    const before = known();
    // Read and told of again later, the same number is news again.
    const key = (n: (typeof news)[number]) =>
      `${n.id}:${n.forYou}:${Math.floor(Date.now() / MINUTE_MS)}`;
    const fresh = news.filter((n) => !before.includes(key(n)));
    if (!fresh.length) return;
    localStorage.setItem(KNOWN, JSON.stringify([...before, ...fresh.map(key)].slice(-KEPT)));
    if (noticesNow() !== 'on') return;
    for (const w of wordsOfChannels(fresh))
      try {
        const n = new Notification(w.title, { body: w.body, tag: w.id });
        n.onclick = () => (front(n), open(w.id));
      } catch {
        // As above.
      }
  });
}

/** A window that has this chat before somebody's eyes says so to the others. */
export const looksAt = (path: string, id: string, what: 'chats' | 'channels' = 'chats') =>
  path === `/${what}/${id}` && !document.hidden && document.hasFocus();
