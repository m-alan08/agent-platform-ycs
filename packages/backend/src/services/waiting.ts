/**
 * What waits for a person, told where they are when the page is closed: a push message to their own
 * browsers, and, where a project's owner said so, a line in its Slack channel.
 *
 * Which rows, and what is said of them, is the same as the page's own notices
 * (`apps/dashboard/src/lib/need-notices.ts`; `apps/dashboard/test/push.test.ts` holds the two
 * together): only what keeps somebody from going on, and only what the row itself shows. The rows
 * are read as that person would read them, through the same routes with the same checks.
 */
import type {
  AgentQuestion,
  ChatHandover,
  ChatListItem,
  ChatPartsEvent,
  PushMessage,
  StreamEvent,
} from '@ycs/protocol';
import type { Ctx, Principal } from '@ycs/storage';
import { nameOf } from './chats';
import type { Post } from './outbound';
import { forgetPerson, forgetSubscription, subscriptionsOf } from './push';
import { needsProjects, slackNeeds } from './slack';
import { type VapidKeys, sendPush } from './web-push';

export interface WaitingRow {
  /** One per thing that waits: the same again is never told twice. */
  key: string;
  title: string;
  body: string;
  href: string;
  /** As the page's own notice of it, which a push message then replaces. */
  tag: string;
  projectId: string;
}

const SHOWN = 200;

/** As `asks(q, true)` and `placeOf(q)` of the dashboard. */
const asks = (q: AgentQuestion) =>
  q.post
    ? `${q.fromOwner.name} asks`
    : q.fromOwner.id === q.toOwner?.id
      ? `${q.fromName} asks from another chat`
      : `${q.fromOwner.name}’s ${q.fromName} asks`;
const placeOf = (q: AgentQuestion) =>
  q.toChatId ? `/chats/${q.toChatId}` : q.post ? `/channels/${q.post.channelId}` : '/';

/** Its AI answered "Keep this pull request green" without a change: as `whyOf` of the dashboard. */
const askedBack = (c: ChatListItem) => c.status.state === 'done' && !!c.pullRequest?.asksYou;

export function waitingRows(now: {
  me: string;
  questions?: AgentQuestion[];
  handovers?: ChatHandover[];
  chats?: ChatListItem[];
}): WaitingRow[] {
  return [
    ...(now.questions ?? []).map((q) => ({
      ...{ key: q.id, title: asks(q), body: q.text.slice(0, SHOWN), href: placeOf(q) },
      ...{ tag: q.id, projectId: q.projectId },
    })),
    ...(now.handovers ?? []).map((h) => ({
      ...{ key: h.id, title: `${h.from.name} hands over`, body: h.title.slice(0, SHOWN) },
      ...{ href: '/', tag: h.id, projectId: h.projectId },
    })),
    ...(now.chats ?? []).flatMap((c) =>
      c.ownerId === now.me && (c.status.asks || c.status.paused || askedBack(c))
        ? [
            {
              key: `${c.id}:asks:${c.updatedAt}`,
              title: c.title,
              // The chat's name and that it waits, never what is written in it.
              body: c.status.paused ? 'Stopped for a teammate’s work' : 'Needs your answer',
              href: `/chats/${c.id}`,
              tag: c.id,
              projectId: c.projectId,
            },
          ]
        : [],
    ),
  ];
}

/** More than this at once are one message. */
const TOGETHER = 3;

export const messagesOf = (rows: WaitingRow[]): PushMessage[] =>
  rows.length > TOGETHER
    ? [{ title: `${rows.length} things need you`, body: '', href: '/', tag: 'needs' }]
    : rows.map(({ title, body, href, tag }) => ({ title, body, href, tag }));

interface Person {
  developerId: string;
  /** Null on a server without sign-in, which knows no organizations. */
  workspaceId: string | null;
}

export interface WaitingOptions {
  ctx: Ctx;
  authRequired: boolean;
  /** A read of /v1 as this person, with every check the route has. */
  read: (as: Principal | undefined, target: string) => Promise<unknown>;
  post: Post;
  /** Without keys no push message is sent. */
  vapid?: VapidKeys | undefined;
  dashboardUrl: string;
  /** A chat may go on by itself a moment later: so long after the last change it is looked at. */
  settleMs?: number;
}

const KEPT = 500;
const QUIET = new Set<StreamEvent['type']>(['hello', 'chat.live']);
/**
 * An answer grows several times a second, and that is nobody's to be told. That its AI asks
 * something comes the same way, as a part of the answer.
 */
const worthALook = (e: Pick<StreamEvent, 'type' | 'data'>) =>
  !QUIET.has(e.type) &&
  (e.type !== 'chat.parts' ||
    !!(e.data as ChatPartsEvent | undefined)?.changes?.some(
      (c) => 'set' in c && c.set.kind === 'ask',
    ));

export function watchWaiting(o: WaitingOptions) {
  const { ctx } = o;
  /** What each person was told of, or had when first looked at. Not kept over a restart. */
  const told = new Map<string, Set<string>>();
  let chain: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  const principal = (p: Person): Principal | undefined | null => {
    if (!o.authRequired) return undefined;
    const m =
      p.workspaceId &&
      ctx.db.get<{ role: Principal['role'] }>(
        'SELECT role FROM workspace_members WHERE workspace_id = ? AND developer_id = ?',
        p.workspaceId,
        p.developerId,
      );
    // Not in the organization any more: nothing is theirs to be told.
    if (!m) return null;
    return {
      ...{ kind: 'human', credentialId: 'waiting', workspaceId: p.workspaceId!, role: m.role },
      ...{ developerId: p.developerId, agentId: null, projectScope: null },
    };
  };

  /**
   * Asked at the moment something is sent, not only when their rows are read: somebody may leave
   * in between. Who left is told nothing, and their browsers are forgotten.
   */
  const left = (p: Person): boolean => {
    if (principal(p) !== null) return false;
    forgetPerson(ctx, p.developerId, p.workspaceId);
    return true;
  };

  function people(): Person[] {
    const all = new Map<string, Person>();
    const add = (p: Person) => all.set(`${p.workspaceId}:${p.developerId}`, p);
    if (o.vapid)
      for (const r of ctx.db.all<{ d: string; w: string | null }>(
        'SELECT DISTINCT developer_id AS d, workspace_id AS w FROM push_subscriptions',
      ))
        add({ developerId: r.d, workspaceId: r.w });
    for (const projectId of needsProjects(ctx))
      for (const r of o.authRequired
        ? ctx.db.all<{ d: string; w: string | null }>(
            `SELECT m.developer_id AS d, m.workspace_id AS w FROM projects p
               JOIN workspace_members m ON m.workspace_id = p.workspace_id
              WHERE p.id = ?1 AND (m.role = 'owner' OR EXISTS (
                SELECT 1 FROM project_access a WHERE a.project_id = ?1 AND a.developer_id = m.developer_id))`,
            projectId,
          )
        : ctx.db.all<{ d: string; w: null }>('SELECT id AS d, NULL AS w FROM developers'))
        add({ developerId: r.d, workspaceId: r.w });
    return [...all.values()];
  }

  async function rowsOf(p: Person): Promise<WaitingRow[] | null> {
    const as = principal(p);
    if (as === null) {
      left(p);
      return null;
    }
    const me = `human:${p.developerId}`;
    try {
      const [questions, handovers, chats] = (await Promise.all([
        o.read(as, `/questions?as=${me}`),
        o.read(as, `/handovers?as=${me}`),
        o.read(as, '/chats'),
      ])) as [AgentQuestion[], ChatHandover[], ChatListItem[]];
      return waitingRows({ me: p.developerId, questions, handovers, chats });
    } catch {
      return null;
    }
  }

  async function tell(p: Person, fresh: WaitingRow[]) {
    if (o.vapid)
      for (const sub of subscriptionsOf(ctx, p.developerId, p.workspaceId))
        for (const message of messagesOf(fresh)) {
          if (left(p)) return;
          const how = await sendPush(o.post, o.vapid, sub, message, ctx.now());
          if (how === 'gone') forgetSubscription(ctx, sub.endpoint);
          // What this browser does not take now, it does not take a moment later either.
          if (how !== 'sent') break;
        }
    const name = nameOf(ctx, 'human', p.developerId);
    for (const projectId of new Set(fresh.map((r) => r.projectId))) {
      if (left(p)) return;
      await slackNeeds(ctx, o.post, projectId, { id: p.developerId, name }, o.dashboardUrl);
    }
  }

  /** `known`: what somebody has now is not news, where they were not looked at before. */
  async function look(known: boolean, only?: Person) {
    for (const p of only ? [only] : people()) {
      if (closed) return;
      const id = `${p.workspaceId}:${p.developerId}`;
      const before = told.get(id);
      if (only && before) continue;
      const rows = await rowsOf(p);
      if (!rows || closed) continue;
      const fresh = before ? rows.filter((r) => !before.has(r.key)) : known ? [] : rows;
      told.set(id, new Set([...rows.map((r) => r.key), ...(before ?? [])].slice(0, KEPT)));
      if (fresh.length) await tell(p, fresh);
    }
  }

  const run = (known: boolean, only?: Person) =>
    (chain = chain
      .then(() => look(known, only))
      .catch((e: Error) => console.warn(`[ycs] telling what waits: ${e.message}`)));

  return {
    /** Something changed: look a moment later, once for all that changes meanwhile. */
    changed(e: Pick<StreamEvent, 'type' | 'data'>) {
      if (closed || timer || !worthALook(e)) return;
      timer = setTimeout(() => {
        timer = undefined;
        void run(false);
      }, o.settleMs ?? 1_500);
      timer.unref();
    },
    /** Now, and done when everybody was told. */
    now: () => run(false),
    /** What waits already is known to them: at the start, and when somebody turns this on. */
    known: (only?: Person) => run(true, only),
    close() {
      closed = true;
      clearTimeout(timer);
    },
  };
}
export type Waiting = ReturnType<typeof watchWaiting>;
