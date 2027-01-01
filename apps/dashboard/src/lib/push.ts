/**
 * Push messages from the server, for when the page is closed: a row that lands in "Needs you"
 * reaches this browser all the same. Per person and browser, turned on by a click and off again in
 * Settings. Only on a server that has keys for it.
 */
import { api } from './api';
import { theApp } from './desktop';

export type Push =
  /** Nothing to offer: the server sends none, or this browser cannot take any. */
  | 'impossible'
  /** An iPhone or iPad shows them only for a page that was added to the Home Screen. */
  | 'home-screen'
  | 'refused'
  | 'off'
  | 'on';

/** Which of them it is: from what the server and the browser say, and nothing else. */
export function pushNow(o: {
  /** The server's key, or null when it sends none. */
  key: string | null;
  /** Inside the Agentycs app, which tells by itself. */
  app: boolean;
  ios: boolean;
  /** Opened from the home screen. */
  standalone: boolean;
  /** The browser has a worker, push messages and notices, on a safe address. */
  able: boolean;
  permission: 'default' | 'denied' | 'granted';
  subscribed: boolean;
}): Push {
  if (!o.key || o.app) return 'impossible';
  if (o.ios && !o.standalone) return 'home-screen';
  if (!o.able) return 'impossible';
  if (o.permission === 'denied') return 'refused';
  return o.permission === 'granted' && o.subscribed ? 'on' : 'off';
}

/** An iPad says it is a Mac, but a Mac has no touch screen. */
export const isIos = (n: { userAgent: string; platform?: string; maxTouchPoints?: number }) =>
  /iPhone|iPad|iPod/.test(n.userAgent) ||
  (n.platform === 'MacIntel' && (n.maxTouchPoints ?? 0) > 1);

/** The server's key as the browser wants it. */
export function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const plain = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(new ArrayBuffer(plain.length));
  for (let i = 0; i < plain.length; i++) bytes[i] = plain.charCodeAt(i);
  return bytes;
}

/** Whether a subscription was made with this key. What the browser does not tell counts as the same. */
export function sameBytes(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return true;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

/** Where a tap on a notice may lead: a place inside these pages, never another address. */
export const placeIn = (href: unknown): string =>
  typeof href === 'string' && /^\/(?!\/)/.test(href) ? href : '/';

// --- in the browser

/** Whom this browser was subscribed for, and where: so that it is said again only when it changed. */
const SENT = 'ycs.push';
const WORKER = '/sw.js';

const able = () =>
  typeof window !== 'undefined' &&
  window.isSecureContext &&
  'serviceWorker' in navigator &&
  'PushManager' in window &&
  typeof Notification !== 'undefined';

const standalone = () =>
  matchMedia('(display-mode: standalone)').matches ||
  (navigator as { standalone?: boolean }).standalone === true;

const worker = async () =>
  (await navigator.serviceWorker.getRegistration(WORKER)) ??
  (await navigator.serviceWorker.register(WORKER));

const current = async () => {
  if (!able()) return null;
  const registration = await navigator.serviceWorker.getRegistration(WORKER);
  return (await registration?.pushManager.getSubscription()) ?? null;
};

const sent = (): string | null => {
  try {
    return localStorage.getItem(SENT);
  } catch {
    return null;
  }
};
const mark = (me: string, endpoint: string) => `${api.baseUrl}|${me}|${endpoint}`;

export async function pushState(): Promise<Push> {
  if (typeof window === 'undefined') return 'impossible';
  const key = await api
    .pushInfo()
    .then((i) => i.publicKey)
    .catch(() => null); // an older server has none
  const subscribed = key ? !!(await current().catch(() => null)) && !!sent() : false;
  return pushNow({
    ...{ key, app: !!theApp(), ios: isIos(navigator), standalone: standalone(), able: able() },
    permission: typeof Notification === 'undefined' ? 'default' : Notification.permission,
    subscribed,
  });
}

async function subscribe(me: string, key: string) {
  const registration = await worker();
  await navigator.serviceWorker.ready;
  const applicationServerKey = keyBytes(key);
  let sub = await registration.pushManager.getSubscription();
  // One made with another key, of a server before this one, is of no use here.
  if (sub && !sameBytes(sub.options.applicationServerKey, applicationServerKey)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
  const { endpoint, keys } = sub.toJSON();
  if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error('This browser gave no address.');
  if (sent() === mark(me, endpoint)) return;
  await api.subscribePush({
    as: { kind: 'human', id: me },
    endpoint,
    keys: { p256dh: keys.p256dh, auth: keys.auth },
  });
  localStorage.setItem(SENT, mark(me, endpoint));
}

/** On a click: the browser asks the person, once. */
export async function turnPushOn(me: string): Promise<Push> {
  const key = (await api.pushInfo()).publicKey;
  if (key && able() && (await Notification.requestPermission()) === 'granted')
    await subscribe(me, key);
  return pushState();
}

/** "Turn off on this device": the server forgets this browser, and the browser its subscription. */
export async function turnPushOff(me: string): Promise<Push> {
  const sub = await current();
  if (sub) {
    await api
      .unsubscribePush({ as: { kind: 'human', id: me }, endpoint: sub.endpoint })
      .catch((e: { status?: number }) => {
        if (e.status !== 404) throw e; // not there any more is off as well
      });
    await sub.unsubscribe();
  }
  localStorage.removeItem(SENT);
  return pushState();
}

/**
 * When the page opens: the browser may have a new address, or somebody else may be signed in. Then
 * it is said to the server again. Never asks anybody anything.
 */
export async function keepPush(me: string): Promise<void> {
  if (!sent() || !able() || theApp() || Notification.permission !== 'granted') return;
  const key = (await api.pushInfo()).publicKey;
  if (key) await subscribe(me, key);
}

/** Before signing out: what waits for this person is not shown on this device any more. */
export async function leavePush(me: string | undefined): Promise<void> {
  if (me && sent()) await turnPushOff(me);
}

/** A tap on a notice, while a page is open: that page goes there. Returns how to stop listening. */
export function onPushOpen(open: (href: string) => void): () => void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return () => {};
  const heard = (e: MessageEvent) => {
    const d = e.data as { type?: string; href?: unknown } | null;
    if (d?.type === 'agentycs:open') open(placeIn(d.href));
  };
  navigator.serviceWorker.addEventListener('message', heard);
  return () => navigator.serviceWorker.removeEventListener('message', heard);
}
