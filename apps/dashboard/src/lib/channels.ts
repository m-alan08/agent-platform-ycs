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
  CallMention,
  Project,
} from '@ycs/protocol';
import { someOf } from './chats';
import type { Standing } from './states';

// --- the sidebar

/** With several projects each one is a section, and its channels stand under its name. */
export const isGrouped = (view: ChannelsView) => view.projects.length > 1;

/** What a channel is called: alone, the project's own one is the project. */
export const channelName = (c: Pick<Channel, 'name' | 'projectName' | 'auto'>, grouped: boolean) =>
  c.auto && !grouped ? c.projectName : c.name;

export interface ChannelGroup {
  id: string;
  /** Another one than those of all others, where that can be known. */
  name: string;
  rows: Array<{ channel: Channel; name: string }>;
}

const same = (name: string) => name.toLowerCase();
/** The projects that another one is called like. */
export const namesakes = (view: ChannelsView) =>
  view.projects.filter((p) =>
    view.projects.some((o) => o.id !== p.id && same(o.name) === same(p.name)),
  );

type Known = Array<Pick<Project, 'id' | 'slug' | 'github'>>;
/** What a project is called where several stand. `known`: to tell namesakes apart. */
export function projectName(view: ChannelsView, id: string, known: Known = []) {
  const more = namesakes(view).some((p) => p.id === id) && known.find((k) => k.id === id);
  return more
    ? (more.github?.fullName ?? more.slug)
    : (view.projects.find((p) => p.id === id)?.name ?? '');
}

/** What a channel is called away from the sidebar, where no section says which project it is of. */
export const wholeName = (view: ChannelsView, c: Channel, known?: Known) =>
  isGrouped(view)
    ? `${projectName(view, c.projectId, known) || c.projectName}/${c.name}`
    : channelName(c, false);

/** In the order of the server, by name: what is new does not move them. */
export function groupsOf(view: ChannelsView, known?: Known): ChannelGroup[] {
  const grouped = isGrouped(view);
  return view.projects.map((p) => ({
    id: p.id,
    name: projectName(view, p.id, known),
    rows: [...p.channels]
      .sort((a, b) => Number(b.auto) - Number(a.auto))
      .map((channel) => ({ channel, name: channelName(channel, grouped) })),
  }));
}

/** What calls for a look. A muted channel does so only when something is for the person. */
export const hasNews = (c: Channel) => c.forYou > 0 || (c.unread && !c.muted);

/** What is new in some channels together, as it stands at one. */
export const newsOf = (channels: Channel[]) => ({
  forYou: channels.reduce((n, c) => n + c.forYou, 0),
  unread: channels.some((c) => c.unread && !c.muted),
});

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

export const FEW = 8;
/** The first ones of a long list, and those that must not be missed. */
export const fewOf = <T>(all: T[], must: (x: T) => boolean): T[] =>
  all.length > FEW ? all.filter((x, i) => i < FEW || must(x)) : all;

type Ai = ChannelPerson['ais'][number];
/** It would answer if somebody asked now, but for its limit. */
export const isConnected = (a: Ai) => a.connection === 'online' && !a.out;

const stateOf = (a: Ai) =>
  a.out
    ? 'signed out'
    : a.connection !== 'online'
      ? 'not connected'
      : a.usage === 'limited'
        ? 'at its limit'
        : undefined;
export const aiState = (a: Ai) => [a.name, stateOf(a)].filter(Boolean).join(', ');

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
/** Somebody wrote it, or it is for the reader. What the AIs do is there to be read, not to call. */
export const isNews = (p: ChannelPost) => !p.mine && (p.author.kind === 'person' || !!p.forYou);

export function linesOf(posts: ChannelPost[], read: number | undefined, now = new Date()): Line[] {
  const first = read === undefined ? undefined : posts.find((p) => p.seq > read && isNews(p));
  return posts.map((post, i) => {
    const before = posts[i - 1];
    const day = !before || !sameDay(before.at, post.at) ? dayOf(post.at, now) : undefined;
    const fresh = post === first;
    return { post, day, fresh, goesOn: !fresh && goesOn(before, post) };
  });
}

/** Several updates in a row, as one line. */
export interface Fold {
  /** Of its first one. */
  id: string;
  lines: Line[];
  text: string;
  /** The AIs, a few of them. */
  faces: PostAuthor[];
}
const MANY = 4;
const FACES = 3;
/** Something happened, and nobody has to do or say anything. */
const isUpdate = ({ event: e, ...p }: ChannelPost, me: string | undefined) =>
  !!e &&
  p.author.kind !== 'person' &&
  !e.waits &&
  !p.forYou &&
  !p.replies &&
  !(e.type === 'clash' && e.state === 'open' && e.about.some((a) => a.author.owner?.id === me));

const KINDS: Record<string, string> = {
  ...{ pull_request: 'pull requests', handoff: 'handoffs', review: 'reviews' },
  ...{ clash: 'clashes', question: 'questions', daily: 'summaries' },
};
/** One short line, also on a phone: the kind only when all are of it. */
function countOf(posts: ChannelPost[]): string {
  const [type, ...others] = new Set(posts.map((p) => p.event!.type));
  return `${posts.length} ${(!others.length && KINDS[type!]) || 'updates'}`;
}

/** The feed with its updates put together where there are many. A day, and what is new, begin anew. */
export function foldedOf(lines: Line[], me: string | undefined): Array<Line | Fold> {
  const all: Array<Line | Fold> = [];
  let run: Line[] = [];
  const end = () => {
    if (run.length < MANY) all.push(...run);
    else {
      const posts = run.map((l) => l.post);
      const faces = [...new Map(posts.map((p) => [p.author.id, p.author])).values()];
      all.push({
        ...{ id: posts[0]!.id, lines: run, text: countOf(posts) },
        faces: faces.slice(0, FACES),
      });
    }
    run = [];
  };
  for (const l of lines) {
    const update = isUpdate(l.post, me);
    if (!update || l.day || l.fresh) end();
    if (update) run.push(l);
    else all.push(l);
  }
  end();
  return all;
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

/** How something stands, for the line under its post. */
export interface Stands {
  text: string;
  /** Its mark. None where the words say all there is. */
  standing?: Standing;
  /** The AI that is at it: the mark has its colour. */
  ai?: Pick<PostAuthor, 'provider' | 'app'>;
}

/**
 * A question that was allowed. A server from 1.25.0 on says whether a computer has the answer in hand.
 * An older one does not, so the AIs of its person say it: one that is connected and has room is at it.
 * Without one it waits for that, whatever the server.
 */
function allowedOf(e: PostEvent, me: string | undefined, team: ChannelPerson[]): Stands {
  const owner = team.find((p) => p.id === e.question?.toOwner?.id);
  // Whose AIs they are is not known here: only what the server said.
  if (!owner?.ais.length) return { text: 'Answering…' };
  const asked = e.about[1]?.author.id;
  const first = (all: Ai[]) => all.find((a) => a.id === asked) ?? all[0];
  const ready = first(owner.ais.filter((a) => isConnected(a) && a.usage !== 'limited'));
  if (ready) {
    const ai = { provider: ready.provider, ...(ready.app ? { app: ready.app } : {}) };
    // (1.25.0) The server says whether a computer has it in hand. Older ones do not.
    if (e.question?.work === 'queued') return { text: 'Starting…', standing: 'waiting' };
    return { text: 'Answering…', standing: 'working', ai };
  }
  const ai = first(owner.ais)!;
  const mine = owner.id === me;
  const whose = `${mine ? 'your' : `${owner.name}’s`} ${ai.name}`;
  if (ai.out)
    return mine
      ? { text: `Answers when you sign in to ${ai.name} again`, standing: 'needs' }
      : { text: `Answers when ${owner.name} signs in to ${ai.name} again`, standing: 'waiting' };
  return {
    text: isConnected(ai)
      ? `Answers when ${whose} has room again`
      : `Answers when ${whose} is connected`,
    standing: 'waiting',
  };
}

/** (1.27.0) Another AI than the one asked is at it: which, and why. The words of a chat. */
function insteadOf(q: AgentQuestion, does: string): string | null {
  const i = q.instead;
  if (!i) return null;
  const why = i.limit ? 'reached its limit' : 'could not answer';
  return `${i.fromName} ${why}. ${i.toName} ${does}${does.endsWith('…') ? '' : '.'}`;
}

/**
 * How it stands or ended, and who decided, where the words of the post do not say it. `team`: with
 * it, a question that was allowed says whether an AI can be at it now.
 */
export function standsOf(
  e: PostEvent | undefined,
  me?: string,
  team: ChannelPerson[] = [],
): Stands | null {
  const by = e?.settled?.by;
  const said = (text: string | null | undefined, standing?: Standing): Stands | null =>
    text ? { text, ...(standing ? { standing } : {}) } : null;
  switch (e?.type) {
    case 'clash':
      if (by) return said(`Settled by ${by}`);
      return said(
        e.state === 'over'
          ? 'No longer clashes'
          : e.state === 'settled'
            ? 'Went on by itself'
            : null,
      );
    case 'question': {
      const q = e.question;
      if (!q) return said(e.state === 'gone' ? 'This chat was deleted' : null);
      if (q.taken)
        return said(`Taken into ${q.toOwner && q.toOwner.id === me ? 'your' : 'their'} own chat`);
      switch (q.state) {
        case 'not_sent':
          // The reason speaks to who asked.
          return said((q.fromOwner.id === me && q.reason) || 'Not sent', 'failed');
        case 'dismissed':
          return said(by ? `Dismissed by ${by}` : 'Dismissed');
        case 'answered':
          return said(insteadOf(q, 'answered') ?? (by && `Allowed by ${by}`));
        case 'expired':
          return said('No answer', 'failed');
        case 'allowed': {
          const stands = allowedOf(e, me, team);
          const instead = stands.standing === 'working' ? insteadOf(q, 'is answering…') : null;
          return instead ? { ...stands, text: instead } : stands;
        }
        default:
          // Who decides has the buttons.
          return e.waits ? null : said(`Waiting for ${q.toOwner?.name ?? 'a teammate'}`, 'waiting');
      }
    }
    default:
      return null;
  }
}

/** Its words alone. */
export const outcomeOf = (e: PostEvent | undefined, me?: string): string | null =>
  standsOf(e, me)?.text ?? null;

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** The name of a thread: what it is about. */
export function threadTitle(head: ChannelPost | undefined): string {
  const e = head?.event;
  if (e?.type === 'clash')
    return e.files?.length ? `Same lines in ${someOf(e.files.map(fileName))}` : 'Same lines';
  if (e?.type === 'pull_request' && e.pullRequest) return `Pull request ${e.pullRequest.number}`;
  if (e?.type === 'handoff') return 'Handoff';
  if (e?.type === 'review') return 'Review';
  if (e?.type === 'daily') return 'Yesterday';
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

/** Posts that are as they were stay the same objects, so that they are not drawn again. */
function reused(kept: Kept, page: Kept): Kept {
  const was = new Map(kept.posts.map((p) => [p.id, p]));
  const posts = page.posts.map((p) => {
    const old = was.get(p.id);
    return old && JSON.stringify(old) === JSON.stringify(p) ? old : p;
  });
  return { ...page, posts };
}

/**
 * What is on the screen with the newest page. `end`: the reader is there, so older pages go; they
 * come again, as they are then, when somebody scrolls up. Null: too much came since for the two to meet.
 */
export function withNewest(kept: Kept | undefined, now: Kept, end: boolean): Kept | null {
  const page = kept ? reused(kept, now) : now;
  const from = page.posts[0]?.seq;
  if (!kept?.posts.length || end || from === undefined || !page.more) return page;
  const older = kept.posts.filter((p) => p.seq < from);
  if (older.length === kept.posts.length) return null;
  return older.length ? { posts: [...older, ...page.posts], more: kept.more } : page;
}

/** A page that ends before `before`, in the place of what stood there. */
export function withPage(kept: Kept, now: Kept, before: number): Kept {
  const page = reused(kept, now);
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
  mention: CallMention;
  author: PostAuthor;
}

/** People, then every AI that can be asked in this project, then the chats of those AIs. */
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
  const authorOf = (owner: ChannelPerson, ai: Ai): PostAuthor => ({
    ...{ kind: 'ai', id: ai.id, name: ai.name, provider: ai.provider },
    ...(ai.app ? { app: ai.app } : {}),
    owner: { id: owner.id, name: owner.name },
  });
  // One's own first.
  const ais = [...team]
    .sort((a, b) => +(b.id === me) - +(a.id === me))
    .flatMap((owner) =>
      owner.ais
        .filter((a) => a.answersIn?.includes(projectId))
        .map((ai): Someone => {
          const author = authorOf(owner, ai);
          const state = stateOf(ai);
          return {
            ...{ key: ai.id, name: authorName(author), mention: { agentId: ai.id }, author },
            ...(state ? { title: state } : {}),
          };
        }),
    );
  const its = chats
    .filter((c) => c.projectId === projectId)
    .flatMap((c) => {
      const owner = team.find((p) => p.id === c.ownerId);
      const agentId = c.agentId ?? c.status.agentId;
      const ai = owner?.ais.find((a) => a.id === agentId) ?? owner?.ais[0];
      if (!owner || !ai) return [];
      const author = authorOf(owner, ai);
      const mention = { chatId: c.id, agentId: ai.id };
      return [{ key: c.id, name: authorName(author), title: c.title, mention, author }];
    });
  return [...people, ...ais, ...its];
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
  mention: CallMention;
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

/** This name stands in that part of the text. */
export const isUnder = (p: Picked, from: number, to: number) =>
  p.from < to && p.from + p.text.length > from;

/** The name in the place of what was typed, and where the cursor stands then. */
export function withSomeone(d: Draft, cursor: number, s: Pick<Someone, 'name' | 'mention'>) {
  const at = typedAt(d.text, cursor);
  if (!at) return { draft: d, at: cursor, end: cursor };
  const rest = d.text.slice(cursor);
  const name = `@${s.name}`;
  const space = /^\s/.test(rest) ? '' : ' ';
  // Whoever stood there before is not meant any more.
  const others = d.picked.filter((p) => !isUnder(p, at.from, cursor));
  const next = rewritten(
    { ...d, picked: others },
    `${d.text.slice(0, at.from)}${name}${space}${rest}`,
  );
  const picked = [...next.picked, { from: at.from, text: name, mention: s.mention }];
  return {
    draft: { ...next, picked: picked.sort((a, b) => a.from - b.from) },
    at: at.from + name.length + 1,
    /** Of what was written. */
    end: at.from + name.length + space.length,
  };
}

/** Each once, as the server takes them. */
export const MOST_MENTIONS = 10;
export const mentionsOf = (d: Draft): CallMention[] => [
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
  /** The channel, or the thread, it was written in. */
  place: string;
  draft: Draft;
  at: string;
  tellAis?: boolean;
  /** The newest number that was there before it. */
  after: number;
  failed: boolean;
  /** Why the server did not take it. */
  reason?: string;
}

/**
 * What is still on its way when these posts are there. The server says which one a post was sent as.
 * An older one does not: then one post stands for one of the same words, and no more.
 */
export function stillOut(all: Sent[], posts: ChannelPost[]): Sent[] {
  const used = new Map<string, number>();
  const byText = (s: Sent) => (p: ChannelPost) =>
    p.mine &&
    !p.clientMessageId &&
    p.seq > s.after &&
    !used.has(p.id) &&
    p.body.trim() === s.draft.text.trim();
  const out = all.filter((s) => {
    const there = posts.find((p) => p.clientMessageId === s.key) ?? posts.find(byText(s));
    if (there) used.set(there.id, there.seq);
    return !there;
  });
  if (out.length === all.length) return all;
  // Those posts are not the next one's either, once this one is forgotten.
  const last = Math.max(...used.values());
  const words = new Set(all.filter((s) => !out.includes(s)).map((s) => s.draft.text.trim()));
  return out.map((s) =>
    words.has(s.draft.text.trim()) ? { ...s, after: Math.max(s.after, last) } : s,
  );
}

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
