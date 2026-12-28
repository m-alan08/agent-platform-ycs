/** Channels as they are drawn: what stands where, what is said about it, and who is meant. */
import type {
  AgentQuestion,
  Channel,
  ChannelPerson,
  ChannelPost,
  ChannelsView,
  ChatListItem,
  ChatNamed,
  PostAuthor,
  PostEvent,
  PostMention,
} from '@ycs/protocol';
import { someOf } from './chats';

// --- the sidebar

/** Once a project has two, every project stands with its own. */
export const isGrouped = (view: ChannelsView) => view.projects.some((p) => p.channels.length > 1);

/** What a channel is called: a project with one is that one. */
export const channelName = (c: Pick<Channel, 'name' | 'projectName' | 'auto'>, grouped: boolean) =>
  c.auto && !grouped ? c.projectName : c.name;

export interface ChannelGroup {
  id: string;
  /** None while every project has one. */
  title: string | undefined;
  rows: Array<{ channel: Channel; name: string }>;
}

export function groupsOf(view: ChannelsView): ChannelGroup[] {
  const grouped = isGrouped(view);
  return view.projects
    .filter((p) => p.channels.length)
    .map((p) => ({
      id: p.id,
      title: grouped ? p.name : undefined,
      rows: [...p.channels]
        .sort((a, b) => Number(b.auto) - Number(a.auto))
        .map((channel) => ({ channel, name: channelName(channel, grouped) })),
    }));
}

export const channelsIn = (view: ChannelsView | undefined) =>
  view?.projects.flatMap((p) => p.channels) ?? [];

/** The sidebar with what another answer said about one channel. */
export const withChannel = (view: ChannelsView, c: Channel): ChannelsView => ({
  ...view,
  projects: view.projects.map((p) =>
    p.id === c.projectId
      ? {
          ...p,
          channels: p.channels.some((x) => x.id === c.id)
            ? p.channels
                .filter((x) => x.id !== c.id || !c.archived)
                .map((x) => (x.id === c.id ? c : x))
            : c.archived
              ? p.channels
              : [...p.channels, c],
        }
      : p,
  ),
});

type Ai = ChannelPerson['ais'][number];
/** It would answer if somebody asked now, but for its limit. */
export const isConnected = (a: Ai) => a.connection === 'online' && !a.out;

export const aiState = (a: Ai) =>
  a.out
    ? `${a.name}, signed out`
    : a.connection !== 'online'
      ? `${a.name}, not connected`
      : a.usage === 'limited'
        ? `${a.name}, at its limit`
        : a.name;

/** Who has chats here and is not on the team (any more): their chats stay within reach. */
export const others = (
  team: ChannelPerson[],
  people: Array<{ id: string; name: string }>,
  me: string | undefined,
) => {
  const there = new Set([me, ...team.map((p) => p.id)]);
  return people.filter((p) => !there.has(p.id) && there.add(p.id));
};

const HUES = 6;
/** One of the colours, always the same for a person, and another one for each of a small team. */
export function hueOf(id: string, team: readonly string[]): number {
  const at = [...team].sort().indexOf(id);
  if (at >= 0) return at % HUES;
  let n = 0;
  for (const c of id) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  return n % HUES;
}

/** The first letter as people see it, also of an emoji or a letter with a sign on it. */
export const initial = (name: string) => {
  const [first] = new Intl.Segmenter().segment(name.trim());
  return (first?.segment ?? '?').toUpperCase();
};

// --- a post

export const authorName = (a: PostAuthor) =>
  a.kind === 'ai' && a.owner ? `${a.owner.name}’s ${a.name}` : a.name;

export const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

const dayKey = (iso: string) => new Date(iso).toDateString();
export const sameDay = (a: string, b: string) => dayKey(a) === dayKey(b);

export function dayOf(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const before = new Date(now);
  before.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return 'Today';
  if (d.toDateString() === before.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, {
    ...{ weekday: 'long', month: 'long', day: 'numeric' },
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}

const TOGETHER_MS = 5 * 60_000;
const SHORT = 400;

/** The same person goes on: their name is not said again. */
export const goesOn = (before: ChannelPost | undefined, p: ChannelPost) =>
  !!before &&
  before.author.id === p.author.id &&
  !before.event &&
  !p.event &&
  !before.deleted &&
  !p.deleted &&
  !before.replies &&
  p.body.length <= SHORT &&
  sameDay(before.at, p.at) &&
  Date.parse(p.at) - Date.parse(before.at) < TOGETHER_MS;

export interface Line {
  post: ChannelPost;
  /** Said above it. */
  day: string | undefined;
  fresh: boolean;
  goesOn: boolean;
}

/** `read`: up to there it was read before. The first later one of somebody else begins what is new. */
export function linesOf(posts: ChannelPost[], read: number | undefined, now = new Date()): Line[] {
  const first = read === undefined ? undefined : posts.find((p) => p.seq > read && !p.mine);
  return posts.map((post, i) => {
    const before = posts[i - 1];
    const day = !before || !sameDay(before.at, post.at) ? dayOf(post.at, now) : undefined;
    const fresh = post === first;
    return { post, day, fresh, goesOn: !fresh && goesOn(before, post) };
  });
}

export type LabelTone = 'warn' | 'info' | 'neutral' | 'ok' | 'accent';

/** What kind of news it is. None for a type that this page does not know. */
export function labelOf(
  e: PostEvent | undefined,
  me: string | undefined,
): { text: string; tone: LabelTone } | null {
  switch (e?.type) {
    case 'clash':
      return { text: 'Same lines', tone: 'warn' };
    case 'handoff':
      return { text: 'Handoff', tone: 'info' };
    case 'review':
      return { text: 'Review', tone: 'neutral' };
    case 'pull_request':
    case 'done':
      return { text: 'Done', tone: 'ok' };
    case 'question': {
      const asked = e.about[1]?.author;
      const owner = asked?.owner ?? e.question?.toOwner;
      const whose = !owner ? 'an' : owner.id === me ? 'your' : `${owner.name}’s`;
      return { text: `Asks ${whose} ${asked?.name ?? 'AI'}`, tone: 'accent' };
    }
    default:
      return null;
  }
}

const REVIEWED: Record<string, string> = {
  approved: 'Approved',
  changes: 'Changes wanted',
  commented: 'Commented',
  cancelled: 'Cancelled',
};
const ASKED: Partial<Record<AgentQuestion['state'], string>> = {
  allowed: 'Answering',
  dismissed: 'Dismissed',
  expired: 'Not answered',
};

/** How it ended, and who decided. */
export function outcomeOf(e: PostEvent | undefined): string | null {
  const by = e?.settled?.by;
  switch (e?.type) {
    case 'clash':
      if (by) return `Settled by ${by}`;
      return e.state === 'over' ? 'Over' : e.state === 'settled' ? 'Went on by itself' : null;
    case 'review':
      return REVIEWED[e.state] ?? null;
    case 'question': {
      const q = e.question;
      if (!q) return e.state === 'gone' ? 'Not there any more' : null;
      if (q.taken) return 'Taken into their own chat';
      if (q.state === 'not_sent') return `Not sent. ${q.reason ?? ''}`.trim();
      if (q.state === 'dismissed' && by) return `Dismissed by ${by}`;
      if (q.state === 'answered') return by ? `Allowed by ${by}` : null;
      return ASKED[q.state] ?? (e.waits ? null : `Waiting for ${q.toOwner?.name ?? 'a teammate'}`);
    }
    default:
      return null;
  }
}

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** The name of a thread: what it is about. */
export function threadTitle(head: ChannelPost | undefined): string {
  const e = head?.event;
  if (e?.type === 'clash')
    return e.files?.length ? `Same lines in ${someOf(e.files.map(fileName))}` : 'Same lines';
  if (e?.type === 'pull_request' && e.pullRequest) return `Pull request ${e.pullRequest.number}`;
  if (e?.type === 'handoff') return 'Handoff';
  if (e?.type === 'review') return 'Review';
  if (e?.type === 'question') return 'Question';
  return 'Thread';
}

/** The chat of this person that waits for their word. */
export const waitingChat = (e: PostEvent, me: string | undefined): ChatNamed | undefined =>
  e.type === 'clash' && e.waits ? e.about.find((a) => a.author.owner?.id === me)?.chat : undefined;

export const repliesText = (n: number) => `${n} ${n === 1 ? 'reply' : 'replies'}`;

// --- what has been fetched

export interface Kept {
  /** Oldest first, without a gap. */
  posts: ChannelPost[];
  /** There are older ones. */
  more: boolean;
}

/**
 * What is on the screen with the newest page. `end`: the reader is there, so older pages go; they
 * come again, as they are then, when somebody scrolls up. Null: too much came since for the two to meet.
 */
export function withNewest(kept: Kept | undefined, page: Kept, end: boolean): Kept | null {
  const from = page.posts[0]?.seq;
  if (!kept?.posts.length || end || from === undefined || !page.more) return page;
  const older = kept.posts.filter((p) => p.seq < from);
  if (older.length === kept.posts.length) return null;
  return older.length ? { posts: [...older, ...page.posts], more: kept.more } : page;
}

/** A page that ends before `before`, in the place of what stood there. */
export function withPage(kept: Kept, page: Kept, before: number): Kept {
  const after = kept.posts.filter((p) => p.seq >= before);
  const from = page.posts[0]?.seq ?? 0;
  const older = page.more ? kept.posts.filter((p) => p.seq < from) : [];
  return {
    posts: [...older, ...page.posts, ...after],
    more: older.length ? kept.more : page.more,
  };
}

/** One post as it is now. A new one goes to its place. */
export function withPost(kept: Kept, post: ChannelPost): Kept {
  const there = kept.posts.some((p) => p.id === post.id);
  const posts = there
    ? kept.posts.map((p) => (p.id === post.id ? post : p))
    : [...kept.posts, post].sort((a, b) => a.seq - b.seq);
  return { ...kept, posts };
}

// --- "@"

export interface Someone {
  key: string;
  /** What is written after the "@". */
  name: string;
  /** Which of their chats. */
  title?: string;
  mention: PostMention;
  author: PostAuthor;
}

/** People, then the chats of their AIs in this project. */
export function someonesOf(
  team: ChannelPerson[],
  chats: ChatListItem[],
  projectId: string,
  me: string | undefined,
): Someone[] {
  const people = team
    .filter((p) => p.id !== me && (p.projectIds?.includes(projectId) ?? true))
    .map((p) => ({
      key: p.id,
      name: p.name,
      mention: { personId: p.id },
      author: { kind: 'person' as const, id: p.id, name: p.name },
    }));
  const ais = chats
    .filter((c) => c.projectId === projectId)
    .flatMap((c) => {
      const owner = team.find((p) => p.id === c.ownerId);
      const agentId = c.agentId ?? c.status.agentId;
      const ai = owner?.ais.find((a) => a.id === agentId) ?? owner?.ais[0];
      if (!owner || !ai) return [];
      const author: PostAuthor = {
        ...{ kind: 'ai', id: ai.id, name: ai.name, provider: ai.provider },
        ...(ai.app ? { app: ai.app } : {}),
        owner: { id: owner.id, name: owner.name },
      };
      const mention = { chatId: c.id, agentId: ai.id };
      return [{ key: c.id, name: authorName(author), title: c.title, mention, author }];
    });
  return [...people, ...ais];
}

/** "@" and what was typed since, right before the cursor. Names have spaces. */
export function typedAt(text: string, cursor: number): { from: number; typed: string } | null {
  const m = /(?:^|[\s([{"'])@([^@\n]{0,60})$/.exec(text.slice(0, cursor));
  return m ? { from: cursor - m[1]!.length - 1, typed: m[1]! } : null;
}

const plain = (s: string) =>
  s.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[’‘`]/g, "'").toLowerCase();
const OFFERED = 50;

export function offered(all: Someone[], typed: string): Someone[] {
  const q = plain(typed);
  if (/^\s/.test(q)) return [];
  const starts = (s: string) => plain(s).startsWith(q);
  const has = (s: Someone) => plain(`${s.name} ${s.title ?? ''}`).includes(q);
  const found = all.filter(has);
  return [...found.filter((s) => starts(s.name)), ...found.filter((s) => !starts(s.name))].slice(
    0,
    OFFERED,
  );
}

/** A name in the text that means somebody. */
export interface Picked {
  from: number;
  /** With the "@". */
  text: string;
  mention: PostMention;
}
export interface Draft {
  text: string;
  picked: Picked[];
}
export const NOTHING: Draft = { text: '', picked: [] };

/**
 * The text was changed. Names that moved are moved, and one that was changed means nobody. `cursor`:
 * where it stands now. What is behind it was not touched, which tells two of the same name apart.
 */
export function rewritten(d: Draft, text: string, cursor?: number): Draft {
  const shorter = Math.min(d.text.length, text.length);
  const behind = cursor === undefined ? '' : text.slice(cursor);
  let tail = behind.length <= shorter && d.text.endsWith(behind) ? behind.length : 0;
  let head = 0;
  while (head < shorter - tail && d.text[head] === text[head]) head++;
  while (tail < shorter - head && d.text.at(-1 - tail) === text.at(-1 - tail)) tail++;
  const end = d.text.length - tail;
  const by = text.length - d.text.length;
  return {
    text,
    picked: d.picked.flatMap((p) => {
      const from = p.from + p.text.length <= head ? p.from : p.from >= end ? p.from + by : -1;
      if (from < 0 || !text.startsWith(p.text, from)) return [];
      // More letters right behind it make it another word.
      return /^[\p{L}\p{N}]/u.test(text.slice(from + p.text.length)) ? [] : [{ ...p, from }];
    }),
  };
}

/** The name in the place of what was typed, and where the cursor stands then. */
export function withSomeone(d: Draft, cursor: number, s: Pick<Someone, 'name' | 'mention'>) {
  const at = typedAt(d.text, cursor);
  if (!at) return { draft: d, at: cursor };
  const rest = d.text.slice(cursor);
  const name = `@${s.name}`;
  const space = /^\s/.test(rest) ? '' : ' ';
  const next = rewritten(d, `${d.text.slice(0, at.from)}${name}${space}${rest}`);
  const picked = [...next.picked, { from: at.from, text: name, mention: s.mention }];
  return {
    draft: { ...next, picked: picked.sort((a, b) => a.from - b.from) },
    at: at.from + name.length + 1,
  };
}

/** Each once, as the server takes them. */
export const MOST_MENTIONS = 10;
export const mentionsOf = (d: Draft): PostMention[] => [
  ...new Map(d.picked.map((p) => [JSON.stringify(p.mention), p.mention])).values(),
];

/** A post to be changed: who is meant in it still is, as long as the name stays. */
export function draftOf(post: ChannelPost, team: ChannelPerson[]): Draft {
  let after = 0;
  const picked: Picked[] = [];
  const all = (post.mentions ?? []).map(({ name, mention }) => {
    const owner =
      'agentId' in mention && team.find((p) => p.ais.some((a) => a.id === mention.agentId));
    return { text: `@${owner ? `${owner.name}’s ${name}` : name}`, name, mention };
  });
  for (const m of all) {
    let text = m.text;
    let from = post.body.indexOf(text, after);
    if (from < 0) from = post.body.indexOf(text);
    if (from < 0 && 'agentId' in m.mention) {
      // Its person has another name by now.
      const named = new RegExp(
        `@[^@\\n]{1,60}’s ${m.name.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')}`,
        'u',
      );
      const found = named.exec(post.body);
      if (found) [from, text] = [found.index, found[0]];
    }
    if (from < 0) continue;
    after = from + text.length;
    picked.push({ from, text, mention: m.mention });
  }
  return { text: post.body, picked };
}

/** What was sent comes back above what has been written since. */
export const together = (back: Draft, now: Draft): Draft =>
  now.text
    ? {
        text: `${back.text}\n${now.text}`,
        picked: [
          ...back.picked,
          ...now.picked.map((p) => ({ ...p, from: p.from + back.text.length + 1 })),
        ],
      }
    : back;

// --- on its way

export interface Sent {
  /** The same one each time it is tried. */
  key: string;
  draft: Draft;
  at: string;
  tellAis?: boolean;
  /** The newest number that was there before it. */
  after: number;
  failed: boolean;
}

/** The server has it, whatever became of its reply. */
export const isThere = (s: Sent, posts: ChannelPost[]) =>
  posts.some((p) => p.mine && p.seq > s.after && p.body.trim() === s.draft.text.trim());

/** It said no, and why. Anything else may work the next time. */
export const isRefused = (e: { status?: number | undefined }) =>
  !!e.status && e.status >= 400 && e.status < 500 && e.status !== 408;

// --- news

/** By channel: what waits for this person, and how much of it is told of in its own way. */
export interface Loud {
  forYou: Map<string, number>;
  /** Questions, and chats that wait. */
  asked: Map<string, number>;
  /** Those that were told of before their channel said so. */
  ahead: Map<string, number>;
}
export function loudOf(
  view: ChannelsView,
  questions: AgentQuestion[],
  chats: ChatListItem[],
  me: string | undefined,
): Loud {
  const channels = channelsIn(view);
  const asked = new Map<string, number>();
  const count = (projectId: string, id?: string) => {
    const at = id ?? channels.find((c) => c.auto && c.projectId === projectId)?.id;
    if (at) asked.set(at, (asked.get(at) ?? 0) + 1);
  };
  for (const q of questions) count(q.projectId, q.post?.channelId);
  for (const c of chats) if (c.ownerId === me && c.status.paused) count(c.projectId);
  return { forYou: new Map(channels.map((c) => [c.id, c.forYou])), asked, ahead: new Map() };
}

/** The channels in which more waits for this person than before, but for what tells of itself. */
export function louder(before: Loud, now: Loud, channels: Channel[]) {
  const ahead = new Map<string, number>();
  const news = channels.filter((c) => {
    const more = c.forYou - (before.forYou.get(c.id) ?? 0);
    const asked = (now.asked.get(c.id) ?? 0) - (before.asked.get(c.id) ?? 0);
    const told = Math.max(0, (before.ahead.get(c.id) ?? 0) + asked);
    ahead.set(c.id, Math.max(0, told - Math.max(0, more)));
    return more > told;
  });
  return { news, told: { ...now, ahead } };
}
