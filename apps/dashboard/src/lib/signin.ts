import { useRouter } from 'next/navigation';
import { setKnown } from './front';
import { forgetLast } from './last';
import { forgetRecents } from './recents';
import { useEffect, useRef, useState } from 'react';
import { api, loadConnection, preferCookie, rememberServer } from './api';
import { theApp } from './desktop';
import { useIdentity } from './identity';
import { leavePush } from './push';

/**
 * Sign-in with GitHub happens on the server's own pages, which leave a cookie that no script can
 * read. The browser comes back to a new chat, or to the page it left.
 */
const BACK = 'ycs.back';
/** On the window, in the app: the person signs in in their browser now. Carries how to do it again. */
export const SIGNING_IN = 'agentycs:signing-in';

export function startSignIn(url: string, back?: string) {
  const app = theApp();
  if (app) {
    const go = () => void app.signIn(url, back);
    go();
    window.dispatchEvent(new CustomEvent(SIGNING_IN, { detail: go }));
    return;
  }
  if (back) sessionStorage.setItem(BACK, back);
  else sessionStorage.removeItem(BACK);
  const to = new URL(url);
  // The cookie belongs to this name, which can differ from the one used so far (localhost, 127.0.0.1).
  if (!loadConnection().token) rememberServer(new URL('/v1', to).href);
  to.searchParams.set('return', '/');
  window.location.assign(to);
}

export async function signOut(me?: string) {
  // First, while the server still knows who asks: this device is told nothing more.
  await leavePush(me).catch(() => {});
  await theApp()?.signOut();
  await api.signOut();
  sessionStorage.clear(); // what was being written is theirs
  forgetRecents();
  forgetLast();
  setKnown(false);
  window.location.assign('/');
}

/** Once per page load. True when the browser comes from signing in. */
export function useArrival(): boolean {
  const { signInUrl, reloadSession } = useIdentity();
  const router = useRouter();
  const [arrived, setArrived] = useState(false);
  const [installed, setInstalled] = useState(false);
  const done = useRef(false);
  useEffect(() => {
    if (done.current) return;
    done.current = true;
    const signedIn = window.location.hash === '#signed-in';
    // GitHub adds this when it sends somebody back from installing the app.
    if (new URLSearchParams(window.location.search).has('setup_action')) setInstalled(true);
    if (signedIn) {
      setArrived(true);
      const back = sessionStorage.getItem(BACK);
      router.replace(back ?? window.location.pathname);
    }
    sessionStorage.removeItem(BACK);
    if (loadConnection().token) void preferCookie(signedIn).then(reloadSession);
  }, [router, reloadSession]);
  // Only a new sign-in shows us the repositories that were just added.
  useEffect(() => {
    if (installed && signInUrl) startSignIn(signInUrl, '/connect');
  }, [installed, signInUrl]);
  return arrived;
}
