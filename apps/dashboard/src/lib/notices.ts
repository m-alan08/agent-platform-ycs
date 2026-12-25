/**
 * Notices of the system, for a question that comes while no window of the dashboard is looked at.
 * The browser is asked once, on a click. What it or the person refuses is not asked for again.
 */
import type { AgentQuestion } from '@ycs/protocol';
import { asks } from './chats';

const ON = 'ycs.notices';
/** The questions somebody was told of, or had before their eyes, in any window. */
const KNOWN = 'ycs.noticed';
const KEPT = 200;

export type Notices = 'on' | 'off' | 'refused' | 'impossible';

export function noticesNow(): Notices {
  if (typeof Notification === 'undefined' || !window.isSecureContext) return 'impossible';
  if (Notification.permission === 'denied') return 'refused';
  return Notification.permission === 'granted' && localStorage.getItem(ON) === '1' ? 'on' : 'off';
}

/** Never asked for so far: the only time the button stands beside the questions. */
export const neverAsked = () => noticesNow() === 'off' && localStorage.getItem(ON) === null;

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

/** One window at a time, so that two of them never tell of the same question. */
const alone = (fn: () => void) =>
  navigator.locks ? navigator.locks.request(KNOWN, fn).then(() => {}) : Promise.resolve(fn());

export function notice(questions: AgentQuestion[], open: (q: AgentQuestion) => void) {
  return alone(() => {
    const before = known();
    const news = questions.filter((q) => !before.includes(q.id));
    if (!news.length) return;
    localStorage.setItem(KNOWN, JSON.stringify([...before, ...news.map((q) => q.id)].slice(-KEPT)));
    if (!document.hidden || noticesNow() !== 'on') return;
    for (const q of news)
      try {
        const n = new Notification(asks(q, true), { body: q.text.slice(0, 200), tag: q.id });
        n.onclick = () => {
          window.focus();
          n.close();
          open(q);
        };
      } catch {
        // Some phones have notices only for installed apps. The count in the title is there.
      }
  });
}
