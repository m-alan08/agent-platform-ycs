import type { AppAis, AppBridge, ConnectState } from '@ycs/protocol';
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
