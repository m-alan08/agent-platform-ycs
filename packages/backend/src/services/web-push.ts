/**
 * Web Push with Node's own crypto: the message is encrypted for one browser (RFC 8291, aes128gcm of
 * RFC 8188) and the request is signed with this server's VAPID key (RFC 8292). The push service in
 * between reads nothing of it.
 */
import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  hkdfSync,
  randomBytes,
  sign,
} from 'node:crypto';
import type { Post } from './outbound';

export interface VapidKeys {
  /** The P-256 point, 65 bytes, base64url: what a browser subscribes with. */
  publicKey: string;
  /** Its 32 bytes, base64url. */
  privateKey: string;
  /** Whom a push service writes to about this server: `mailto:` or an https address. */
  subject: string;
}

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url');
const raw = (s: string) => Buffer.from(s, 'base64url');
const hkdf = (salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number) =>
  Buffer.from(hkdfSync('sha256', ikm, salt, info, length));

/** One record holds all of it: what a push service takes at the least (RFC 8030) is 4096 bytes. */
const RECORD = 4096;
/** Salt, record size, key length, key, and the cipher's tag with the one byte that ends the text. */
export const MAX_PUSH_TEXT = RECORD - 16 - 4 - 1 - 65 - 16 - 1;

/** Whether these are a browser's keys: a point on P-256 and sixteen bytes. */
export function validTarget(t: Pick<PushTarget, 'p256dh' | 'auth'>): boolean {
  try {
    if (raw(t.auth).length !== 16 || raw(t.p256dh).length !== 65) return false;
    const any = createECDH('prime256v1');
    any.generateKeys();
    any.computeSecret(raw(t.p256dh));
    return true;
  } catch {
    return false;
  }
}

/** Whether these are a VAPID pair: the public key is the private one's. */
export function validVapid(k: Pick<VapidKeys, 'publicKey' | 'privateKey'>): boolean {
  try {
    const own = createECDH('prime256v1');
    own.setPrivateKey(raw(k.privateKey));
    return raw(k.privateKey).length === 32 && own.getPublicKey().equals(raw(k.publicKey));
  } catch {
    return false;
  }
}

/** A new pair, for whoever sets the server up (`scripts/push-keys.mjs` prints one). */
export function newVapidKeys(): Pick<VapidKeys, 'publicKey' | 'privateKey'> {
  const own = createECDH('prime256v1');
  own.generateKeys();
  return { publicKey: b64(own.getPublicKey()), privateKey: b64(own.getPrivateKey()) };
}

/**
 * The body of the request. `fixed` is for the example of RFC 8291 only: every message has a salt
 * and a key of its own.
 */
export function encryptPush(
  text: Uint8Array,
  to: Pick<PushTarget, 'p256dh' | 'auth'>,
  fixed?: { salt: Uint8Array; privateKey: Uint8Array },
): Buffer {
  if (text.length > MAX_PUSH_TEXT) throw new Error('too long for one push message');
  const theirs = raw(to.p256dh);
  const own = createECDH('prime256v1');
  if (fixed) own.setPrivateKey(fixed.privateKey);
  else own.generateKeys();
  const ours = own.getPublicKey();
  const shared = own.computeSecret(theirs);
  const ikm = hkdf(
    raw(to.auth),
    shared,
    Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ours]),
    32,
  );
  const salt = fixed?.salt ?? randomBytes(16);
  const key = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  // 2 ends the last record, which is the only one.
  const sealed = Buffer.concat([
    cipher.update(Buffer.concat([text, Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const head = Buffer.alloc(21);
  Buffer.from(salt).copy(head);
  head.writeUInt32BE(RECORD, 16);
  head[20] = ours.length;
  return Buffer.concat([head, ours, sealed]);
}

const HALF_DAY_S = 12 * 3600;

/** Says to the push service who sends: a token for its address only, good for twelve hours. */
export function vapidHeader(keys: VapidKeys, endpoint: string, now: Date): string {
  const pub = raw(keys.publicKey);
  const key = createPrivateKey({
    format: 'jwk',
    key: {
      ...{ kty: 'EC', crv: 'P-256', d: keys.privateKey },
      ...{ x: b64(pub.subarray(1, 33)), y: b64(pub.subarray(33, 65)) },
    },
  });
  const part = (o: object) => b64(Buffer.from(JSON.stringify(o)));
  const said = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now.getTime() / 1000) + HALF_DAY_S,
    sub: keys.subject,
  })}`;
  const signature = sign('sha256', Buffer.from(said), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${said}.${b64(signature)}, k=${keys.publicKey}`;
}

/** A day: a phone that was off gets it when it is on again, and not what waited a week ago. */
const KEPT_S = 24 * 3600;

/**
 * One try, never a second. `gone`: the push service says this browser is not subscribed any more.
 * `failed`: it did not take the message, or could not be reached.
 */
export async function sendPush(
  post: Post,
  keys: VapidKeys,
  to: PushTarget,
  message: unknown,
  now: Date,
): Promise<'sent' | 'gone' | 'failed'> {
  try {
    const { status } = await post(to.endpoint, {
      headers: {
        Authorization: vapidHeader(keys, to.endpoint, now),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(KEPT_S),
        Urgency: 'high',
      },
      body: encryptPush(Buffer.from(JSON.stringify(message)), to),
    });
    return status === 404 || status === 410
      ? 'gone'
      : status >= 200 && status < 300
        ? 'sent'
        : 'failed';
  } catch {
    return 'failed';
  }
}

/** The push services of the makers of browsers. No other address is written to. */
const SERVICES = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)notify\.windows\.com$/,
];

export const isPushService = (url: URL): boolean =>
  url.protocol === 'https:' &&
  !url.port &&
  !url.username &&
  !url.password &&
  SERVICES.some((s) => s.test(url.hostname));
