/** Who comes to the front page, and what it offers them. */

const KNOWN = 'ycs.known';

/** Whether somebody was signed in here last. Only a hint: the server decides. */
export const known = (): boolean => {
  try {
    return localStorage.getItem(KNOWN) === '1';
  } catch {
    return false;
  }
};
export function setKnown(yes: boolean) {
  try {
    if (yes) localStorage.setItem(KNOWN, '1');
    else localStorage.removeItem(KNOWN);
  } catch {
    /* storage is not allowed */
  }
}

/** Of those who are signed out: strangers in a browser. The others are on their way in already. */
export const showsFront = (o: {
  path: string;
  search: string;
  /** In the Mac app, which they have then. */
  app: boolean;
  /** Just back from signing in. */
  arrived: boolean;
}) => o.path === '/' && !o.app && !o.arrived && !new URLSearchParams(o.search).has('setup_action');

/** Whether the app runs there. An iPad says that it is a Mac, and that it can be touched. */
export const isMac = (userAgent: string, touchPoints: number) =>
  /Macintosh/.test(userAgent) && touchPoints < 2;
