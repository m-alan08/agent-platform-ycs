/**
 * The browsers of a person that get a push message when something waits for them: one row per
 * person and browser, put there and removed by that person only. The address a browser gives is
 * written to and never given back.
 */
import { SubscribePushRequest, UnsubscribePushRequest } from '@ycs/protocol';
import {
  type Ctx,
  assertActor,
  currentPrincipal,
  forbidden,
  invalid,
  iso,
  notFound,
} from '@ycs/storage';
import { isPushService, validTarget } from './web-push';

/** A person has a phone, a tablet and a few browsers, not a hundred. The oldest give way. */
const MOST = 10;

export interface PushRow {
  endpoint: string;
  developer_id: string;
  workspace_id: string | null;
  p256dh: string;
  auth: string;
}

function person(ctx: Ctx, as: { kind: string; id: string }): string {
  assertActor(ctx, as as Parameters<typeof assertActor>[1]);
  const p = currentPrincipal();
  if (as.kind !== 'human' || (p && (p.kind !== 'human' || p.developerId !== as.id)))
    throw forbidden('Only a person turns notifications on, for themselves.');
  return as.id;
}

export function subscribePush(
  ctx: Ctx,
  input: unknown,
  allowed: (url: URL) => boolean = isPushService,
): { ok: true } {
  const req = SubscribePushRequest.parse(input);
  const id = person(ctx, req.as);
  const url = URL.canParse(req.endpoint) ? new URL(req.endpoint) : null;
  // Only the makers of browsers: otherwise this server could be made to write to any address.
  if (!url || !allowed(url) || !validTarget(req.keys))
    throw invalid('This browser’s notifications cannot be reached from here.');
  const workspace = currentPrincipal()?.workspaceId ?? null;
  ctx.db.tx(() => {
    // A browser that somebody else signed in to is theirs from now on.
    ctx.db.run(
      `INSERT INTO push_subscriptions (endpoint, developer_id, workspace_id, p256dh, auth, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (endpoint) DO UPDATE SET developer_id = excluded.developer_id,
         workspace_id = excluded.workspace_id, p256dh = excluded.p256dh, auth = excluded.auth`,
      url.href,
      id,
      workspace,
      req.keys.p256dh,
      req.keys.auth,
      iso(ctx),
    );
    ctx.db.run(
      `DELETE FROM push_subscriptions WHERE developer_id = ?1 AND endpoint NOT IN (
         SELECT endpoint FROM push_subscriptions WHERE developer_id = ?1
          ORDER BY created_at DESC, rowid DESC LIMIT ?2)`,
      id,
      MOST,
    );
  });
  return { ok: true };
}

/** "Turn off on this device". Somebody else's is not found, as if it were not there. */
export function unsubscribePush(ctx: Ctx, input: unknown): { ok: true } {
  const req = UnsubscribePushRequest.parse(input);
  const id = person(ctx, req.as);
  const endpoint = URL.canParse(req.endpoint) ? new URL(req.endpoint).href : req.endpoint;
  const mine = ctx.db.get(
    'SELECT 1 AS x FROM push_subscriptions WHERE endpoint = ? AND developer_id = ?',
    endpoint,
    id,
  );
  if (!mine) throw notFound('subscription', 'this device');
  ctx.db.run(
    'DELETE FROM push_subscriptions WHERE endpoint = ? AND developer_id = ?',
    endpoint,
    id,
  );
  return { ok: true };
}

export const subscriptionsOf = (ctx: Ctx, developerId: string, workspaceId: string | null) =>
  ctx.db.all<PushRow>(
    'SELECT * FROM push_subscriptions WHERE developer_id = ? AND workspace_id IS ? ORDER BY rowid',
    developerId,
    workspaceId,
  );

/** The push service said that this browser is not subscribed any more. */
export const forgetSubscription = (ctx: Ctx, endpoint: string) =>
  void ctx.db.run('DELETE FROM push_subscriptions WHERE endpoint = ?', endpoint);

/** They left the organization: nothing of it is told to their browsers any more. */
export const forgetPerson = (ctx: Ctx, developerId: string, workspaceId: string | null) =>
  void ctx.db.run(
    'DELETE FROM push_subscriptions WHERE developer_id = ? AND workspace_id IS ?',
    developerId,
    workspaceId,
  );
