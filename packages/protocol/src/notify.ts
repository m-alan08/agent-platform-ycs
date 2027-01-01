/**
 * (additive) Telling somebody outside the open page that something waits for them: a push message
 * to a browser of theirs, and a line in a Slack channel of the project.
 *
 * Push: a message holds what the person's own row of "Needs you" shows, and is encrypted for their
 * browser. Slack is outside of who may read what: it gets counts, and a name with "has something
 * waiting", never a title or a text.
 */
import { z } from 'zod';
import { ActorRef, Timestamp } from './common';

/** `GET /push`. Without a key the server sends none, and nothing offers it. */
export const PushInfo = z.object({
  /** The server's VAPID key, which a browser subscribes with. */
  publicKey: z.string().nullable(),
});
export type PushInfo = z.infer<typeof PushInfo>;

/** `POST /push/subscriptions`: what the browser's `PushSubscription` holds, for this person. */
export const SubscribePushRequest = z.object({
  as: ActorRef,
  endpoint: z.string().min(1).max(2000),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) }),
});
export type SubscribePushRequest = z.infer<typeof SubscribePushRequest>;

/** `POST /push/unsubscribe`: this browser of this person gets none any more. */
export const UnsubscribePushRequest = z.object({
  as: ActorRef,
  endpoint: z.string().min(1).max(2000),
});
export type UnsubscribePushRequest = z.infer<typeof UnsubscribePushRequest>;

/** What a push message holds, and what the page's service worker shows of it. */
export const PushMessage = z.object({
  title: z.string(),
  body: z.string(),
  /** Where a tap on it goes, inside the dashboard. */
  href: z.string(),
  /** The same thing told again replaces the first notice. */
  tag: z.string(),
});
export type PushMessage = z.infer<typeof PushMessage>;

/**
 * `GET /projects/:project/slack`, for an owner. The address of the channel is never given back:
 * only that there is one.
 */
export const SlackLink = z.object({
  connected: z.boolean(),
  /** Also a line when something waits for somebody. Off until the owner says so. */
  needs: z.boolean(),
  /** The last line did not arrive. */
  failed: z.boolean().optional(),
  at: Timestamp.optional(),
});
export type SlackLink = z.infer<typeof SlackLink>;

/** `PUT /projects/:project/slack`. Only an owner. What is left out stays as it is. */
export const SetSlackLinkRequest = z.object({
  as: ActorRef,
  /** A Slack "Incoming Webhook" address. Null: disconnect. */
  webhookUrl: z.string().max(500).nullable().optional(),
  needs: z.boolean().optional(),
});
export type SetSlackLinkRequest = z.infer<typeof SetSlackLinkRequest>;
