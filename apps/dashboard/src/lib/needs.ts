/**
 * What waits for the person among their own chats, for the top of the sidebar: each chat once, the
 * most pressing first. What goes on by itself (working, waiting for a limit) is not here.
 */
import type { ChatListItem, ChatPullRequest, PartOf } from '@ycs/protocol';
import { api } from './api';

export type Why =
  /**
   * Its AI asks its person something: in the middle of an answer, or with an answer to "Keep this
   * pull request green" that changed nothing (`askedBack`).
   */
  | 'asks'
  /** It stopped for a teammate's work on the same lines. */
  | 'paused'
  /**
   * Its AI has to be signed in or installed again. A chat that only waits for a computer to be turned
   * on is not here: that is most new chats of somebody away from it, and the chat says so itself.
   */
  | 'blocked'
  | 'failed'
  /** Its pull request has failing checks, review comments without an answer, or a conflict. */
  | 'pr'
  /** A teammate's AI wrote, answered, or works on the same thing. */
  | 'news'
  /** Its answer came while the person looked elsewhere. */
  | 'ready';

const ORDER: Why[] = ['asks', 'paused', 'blocked', 'failed', 'pr', 'news', 'ready'];

/** Asked by the server to fix its pull request, its AI changed nothing: its answer waits. */
export const askedBack = (c: ChatListItem) => c.status.state === 'done' && !!c.pullRequest?.asksYou;

export function whyOf(c: ChatListItem, finished: ReadonlySet<string>): Why | null {
  const s = c.status;
  if (s.asks || askedBack(c)) return 'asks';
  if (s.paused) return 'paused';
  if (s.computer === 'signed_out' || s.state === 'unavailable') return 'blocked';
  if (s.state === 'failed' || s.computer === 'failed') return 'failed';
  // Not while its AI is at it already, or waits for something itself.
  if (c.pullRequest && (s.state === 'done' || s.state === 'stopped') && prNeeds(c.pullRequest))
    return 'pr';
  if (c.unread) return 'news';
  // An answer that is there while a teammate has the next step is not the person's turn.
  return finished.has(c.id) && s.state === 'done' && !c.waitsFor ? 'ready' : null;
}

const few = (names: string[]) =>
  names.slice(0, 2).join(', ') + (names.length > 2 ? ` and ${names.length - 2} more` : '');

/** What an open pull request waits for, in a few words. Null: nothing, as far as GitHub said. */
export function prNeeds(pr: ChatPullRequest): string | null {
  if (pr.state !== 'open') return null;
  const failing = pr.checks?.state === 'failing' ? pr.checks.failing : null;
  const all = [
    failing && (failing.length ? `Checks fail: ${few(failing)}` : 'Checks fail'),
    pr.comments
      ? pr.comments === 1
        ? '1 review comment'
        : `${pr.comments} review comments`
      : null,
    pr.conflicts ? 'Conflicts' : null,
    pr.asksYou ? 'Asked you instead of changing it' : null,
  ].filter(Boolean);
  return all.length ? all.join(' · ') : null;
}

/** How it stands, also when it needs nobody. Null: GitHub said nothing of its checks. */
export const prLine = (pr: ChatPullRequest): string | null =>
  prNeeds(pr) ??
  (pr.state !== 'open' || !pr.checks
    ? null
    : pr.checks.state === 'running'
      ? 'Checks running'
      : 'Checks pass');

export const needsOf = (chats: ChatListItem[], me: string, finished: ReadonlySet<string>) =>
  chats
    .filter((c) => c.ownerId === me)
    .flatMap((chat) => {
      const why = whyOf(chat, finished);
      return why ? [{ chat, why }] : [];
    })
    .sort((a, b) => ORDER.indexOf(a.why) - ORDER.indexOf(b.why));

/** Under the title, where the mark alone does not say it. */
export const WHY: Record<Why, string | null> = {
  asks: null, // its question stands there
  paused: null,
  blocked: null, // the chat's own sentence
  failed: 'Could not answer',
  pr: null, // what its pull request needs
  news: 'News from a teammate’s AI',
  ready: 'Answer ready',
};

// --- answers that came while the person looked elsewhere: this browser only

const key = (me: string) => `ycs.finished:${api.baseUrl}:${me}`;
const KEPT = 50;

export function finishedFor(me: string): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(key(me)) ?? '[]');
    return Array.isArray(kept) ? kept.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function keepFinished(me: string, ids: string[]) {
  try {
    localStorage.setItem(key(me), JSON.stringify(ids.slice(-KEPT)));
  } catch {
    /* no room, or switched off: it holds as long as the page */
  }
}

/** Those still to be told of: not opened since, still there, and not at work again. */
export const stillFinished = (ids: string[], chats: ChatListItem[], open: string | null) =>
  ids.filter((id) => id !== open && chats.find((c) => c.id === id)?.status.state === 'done');

/**
 * What it really wants to run, next to a title that may be the AI's own words for it. Null when the title
 * says it already, and for a change of a file, which is read in the chat.
 */
export function wanted(p: Pick<PartOf<'ask'>, 'about' | 'title' | 'detail'>): string | null {
  const all = p.about === 'tool' ? (p.detail ?? '').trim() : '';
  return !all || /^[-+]/.test(all) || p.title.includes(all) ? null : all;
}
