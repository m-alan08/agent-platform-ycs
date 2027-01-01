import type { AppAis, AppBridge, AppUpdate, ConnectState } from '@ycs/protocol';
import { useEffect, useState } from 'react';

/** What the Agentycs app gives its window. In a browser there is none. */
export const theApp = (): AppBridge | null =>
  typeof window === 'undefined' ? null : ((window as { agentycs?: AppBridge }).agentycs ?? null);

/** Undefined until the page runs, so that nothing flashes. */
export function useApp(): AppBridge | null | undefined {
  const [app, setApp] = useState<AppBridge | null>();
  useEffect(() => setApp(theApp()), []);
  return app;
}

/** The AIs of this computer, as they are now. */
export function useAppAis(app: AppBridge | null | undefined): AppAis | undefined {
  const [ais, setAis] = useState<AppAis>();
  useEffect(() => {
    if (!app) return;
    void app.ais().then(setAis, () => {});
    return app.onChange(setAis);
  }, [app]);
  return ais;
}

export const APP_FILE =
  'https://github.com/m-alan08/agent-platform-ycs/releases/latest/download/Agentycs.dmg';
const NEWEST = 'https://api.github.com/repos/m-alan08/agent-platform-ycs/releases/latest';
const plain = (v: unknown) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v))?.slice(1).map(Number);

/** The newest version, when it is newer than `mine`. Null also when nobody can say. */
export async function newerThan(mine: string, get: typeof fetch = fetch): Promise<string | null> {
  try {
    const r = await get(NEWEST);
    const tag = r.ok ? ((await r.json()) as { tag_name?: unknown }).tag_name : null;
    const [a, b] = [plain(tag), plain(mine)];
    const at = a && b ? a.findIndex((n, i) => n !== b[i]) : -1;
    return at >= 0 && a![at]! > b![at]! ? a!.join('.') : null;
  } catch {
    return null;
  }
}

/**
 * A newer version of the app. None in a browser. An app before 0.4.4 only asks when it starts, and has
 * nothing left after "Later": for it the page looks itself.
 */
export function useAppUpdate(app: AppBridge | null | undefined): AppUpdate | null {
  const [update, setUpdate] = useState<AppUpdate | null>(null);
  useEffect(() => {
    if (!app) return;
    if (!app.update || !app.onUpdate) {
      let here = true;
      void newerThan(app.version).then(
        (v) => here && v && setUpdate({ version: v, loading: null }),
      );
      return () => void (here = false);
    }
    void app.update().then(
      (u) => setUpdate(u ?? null),
      () => {},
    );
    return app.onUpdate(setUpdate);
  }, [app]);
  return update;
}

/** Why connecting ended, in one sentence. */
export const connectProblem = (s: ConnectState | undefined, name: string): string | null => {
  const p = s && 'problem' in s ? s.problem : undefined;
  return p
    ? {
        code: 'That code did not work. Connect again for a new one.',
        expired: 'The sign-in took too long.',
        plan: `This account needs a plan that includes ${name}.`,
        install: `${name} could not be installed.`,
        network: 'No connection.',
        failed: `${name} did not start.`,
      }[p]
    : null;
};

/** What happens while somebody waits. */
export const connectNote = (s: ConnectState | undefined): string =>
  s?.state === 'installing'
    ? 'Installing'
    : s?.state === 'opening' || s?.state === 'agreeing'
      ? 'Starting'
      : s?.state === 'waiting'
        ? 'Finish in your browser'
        : s?.state === 'checking'
          ? 'Checking'
          : '';
