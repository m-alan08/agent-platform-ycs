/**
 * A project's Slack channel, given by an owner as an "Incoming Webhook" address. The server posts
 * there and reads nothing: the line of the day, and, when the owner says so, that something waits
 * for somebody.
 *
 * Slack is outside of who may read what here. So a line never holds a chat's title or text: counts,
 * or a person's name with "has something waiting". The address is a secret: whoever has it can
 * write to the channel. It is stored, never given back by a route and never written to a log.
 */
import { type Project, type SlackLink, SetSlackLinkRequest } from '@ycs/protocol';
import {
  type Ctx,
  assertActor,
  conflict,
  doc,
  forbidden,
  invalid,
  iso,
  resolveProject,
} from '@ycs/storage';
import { isFounder } from './files';
import type { Post } from './outbound';

type Saved = { needs: boolean; by: string; at: string; failed?: number };
type Row = { webhook_url: string; doc: string };

/** Nothing but Slack's own address for these, so that the server cannot be made to write elsewhere. */
export function isSlackWebhook(v: string): boolean {
  const url = URL.canParse(v) ? new URL(v) : null;
  return (
    !!url &&
    url.protocol === 'https:' &&
    url.hostname === 'hooks.slack.com' &&
    !url.port &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    /^\/services\/[A-Za-z0-9_/-]+$/.test(url.pathname)
  );
}

const rowOf = (ctx: Ctx, projectId: string) =>
  ctx.db.get<Row>('SELECT webhook_url, doc FROM slack_links WHERE project_id = ?', projectId);

function view(ctx: Ctx, projectId: string): SlackLink {
  const saved = doc<Saved>(rowOf(ctx, projectId));
  return saved
    ? {
        connected: true,
        needs: saved.needs,
        ...(saved.failed ? { failed: true } : {}),
        at: saved.at,
      }
    : { connected: false, needs: false };
}

const owner = () => {
  if (!isFounder()) throw forbidden('Only the owner of the organization connects Slack.');
};

export function slackLink(ctx: Ctx, project: string): SlackLink {
  const { id } = resolveProject(ctx, project);
  owner();
  return view(ctx, id);
}

/** After so many lines in a row that did not arrive, no more are sent until the address is saved anew. */
const GIVES_UP = 3;
const HOUR_MS = 3_600_000;
/** What one project says in an hour at the most, whatever happens in it. */
const PER_HOUR = 20;
/** One person is named once in this time. */
const PERSON_MS = 10 * 60_000;

const sent = new WeakMap<Ctx, Map<string, number[]>>();
const named = new WeakMap<Ctx, Map<string, number>>();
const of = <V>(all: WeakMap<Ctx, Map<string, V>>, ctx: Ctx) =>
  all.get(ctx) ?? (all.set(ctx, new Map()), all.get(ctx)!);

/** One try. What Slack answers is kept as "arrived" or not, and nothing is tried again. */
async function say(ctx: Ctx, post: Post, projectId: string, text: string): Promise<void> {
  const row = rowOf(ctx, projectId);
  const saved = doc<Saved>(row);
  if (!row || !saved || (saved.failed ?? 0) >= GIVES_UP) return;
  const now = ctx.now().getTime();
  const times = (of(sent, ctx).get(projectId) ?? []).filter((t) => t > now - HOUR_MS);
  if (times.length >= PER_HOUR) return;
  of(sent, ctx).set(projectId, [...times, now]);
  let ok = false;
  try {
    const res = await post(row.webhook_url, {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    ok = res.status >= 200 && res.status < 300;
  } catch {
    // Its words may hold the address: not kept.
  }
  const failed = ok ? 0 : (saved.failed ?? 0) + 1;
  if (failed === (saved.failed ?? 0)) return;
  // Only if it is still the same address: the owner may have changed it meanwhile.
  ctx.db.run(
    `UPDATE slack_links SET doc = json_set(doc, '$.failed', ?) WHERE project_id = ? AND webhook_url = ?`,
    failed,
    projectId,
    row.webhook_url,
  );
  ctx.emit('project.created', projectId, projectId);
}

/** Slack reads `<…>` as a link or a mention of everybody: a name is only a name. */
const plain = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The project's line of the day: counts, as in its own channel. */
export const slackDaily = (ctx: Ctx, post: Post, projectId: string, words: string) =>
  say(ctx, post, projectId, plain(words));

/** That something waits for this person, and where. Not what. */
export async function slackNeeds(
  ctx: Ctx,
  post: Post,
  projectId: string,
  person: { id: string; name: string },
  dashboardUrl: string,
): Promise<void> {
  if (!doc<Saved>(rowOf(ctx, projectId))?.needs) return;
  const key = `${projectId}:${person.id}`;
  const now = ctx.now().getTime();
  if ((of(named, ctx).get(key) ?? -Infinity) > now - PERSON_MS) return;
  of(named, ctx).set(key, now);
  const where = /^https?:\/\/[^\s<>|]+$/.test(dashboardUrl)
    ? `<${dashboardUrl}|Agentycs>`
    : 'Agentycs';
  await say(ctx, post, projectId, `${plain(person.name)} has something waiting in ${where}`);
}

/** Projects whose channel is told when something waits for somebody. */
export const needsProjects = (ctx: Ctx): string[] =>
  ctx.db
    .all<{ project_id: string }>(
      `SELECT project_id FROM slack_links WHERE json_extract(doc, '$.needs') = 1
         AND coalesce(json_extract(doc, '$.failed'), 0) < ?`,
      GIVES_UP,
    )
    .map((r) => r.project_id);

export async function setSlackLink(
  ctx: Ctx,
  post: Post,
  project: string,
  input: unknown,
): Promise<SlackLink> {
  const req = SetSlackLinkRequest.parse(input);
  const { id, name } = ctx.db.tx((): Project => {
    assertActor(ctx, req.as);
    const p = resolveProject(ctx, project);
    if (req.as.kind !== 'human')
      throw forbidden('Only the owner of the organization connects Slack.');
    owner();
    const before = doc<Saved>(rowOf(ctx, p.id));
    if (req.webhookUrl === null) {
      ctx.db.run('DELETE FROM slack_links WHERE project_id = ?', p.id);
      return p;
    }
    // Said without the address itself: what was typed may be another secret.
    if (req.webhookUrl !== undefined && !isSlackWebhook(req.webhookUrl))
      throw invalid(
        'That is not a Slack webhook address. It begins with https://hooks.slack.com/services/',
      );
    if (req.webhookUrl === undefined && !before) throw conflict('Connect Slack first.');
    const next: Saved = {
      needs: req.needs ?? before?.needs ?? false,
      by: req.as.id,
      at: iso(ctx),
      // A new address starts anew.
      ...(req.webhookUrl === undefined && before?.failed ? { failed: before.failed } : {}),
    };
    if (req.webhookUrl === undefined)
      ctx.db.run('UPDATE slack_links SET doc = ? WHERE project_id = ?', JSON.stringify(next), p.id);
    else
      ctx.db.run(
        `INSERT INTO slack_links (project_id, webhook_url, doc) VALUES (?, ?, ?)
         ON CONFLICT (project_id) DO UPDATE SET webhook_url = excluded.webhook_url, doc = excluded.doc`,
        p.id,
        req.webhookUrl,
        JSON.stringify(next),
      );
    return p;
  });
  // So that the owner sees at once whether the address works.
  if (typeof req.webhookUrl === 'string')
    await say(ctx, post, id, `Agentycs posts here for ${plain(name)}.`);
  ctx.emit('project.created', id, id);
  return view(ctx, id);
}
