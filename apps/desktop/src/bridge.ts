/** Who may use what the app gives its window (`AppBridge` in packages/protocol/src/desktop.ts). */
import type { AppBridge } from '@ycs/protocol';

export const CALLS = [
  'ais',
  'connect',
  'code',
  'cancel',
  'disconnect',
  'signIn',
  'signInCode',
  'signOut',
  'startsAtLogin',
  'follows',
  'follow',
  'earlier',
  'bringIn',
  'openIn',
  'dictates',
  'dictationLanguage',
  'dictate',
  'dictated',
  'microphoneSettings',
  'waiting',
  'front',
  'update',
  'updateNow',
] as const satisfies ReadonlyArray<keyof AppBridge>;
export type Call = (typeof CALLS)[number];

/** Whether the frame that asks shows the server, and not something inside of it. */
export const mayAsk = (
  frame: { url: string; parent: unknown } | null | undefined,
  server: string,
): boolean => !!frame && frame.parent === null && URL.parse(frame.url)?.origin === server;

/** The server that a build or a developer names: never in clear text over a network. */
export function serverOf(address: string): string {
  const url = new URL(address);
  const here = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(here && url.protocol === 'http:'))
    throw new Error('The address of the server must begin with https://');
  return url.origin;
}
