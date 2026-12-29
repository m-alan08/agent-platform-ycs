/** `auto`: as the computer is. */
export type Theme = 'auto' | 'dark' | 'light';

const wanted = (stored: string | null): Theme =>
  stored === 'light' || stored === 'dark' ? stored : 'auto';

export const storedTheme = (): Theme => {
  try {
    return wanted(localStorage.getItem('ycs.theme'));
  } catch {
    return 'auto'; // storage is not allowed
  }
};

/**
 * Runs before the first picture of the page, so that nothing flashes. As text, because it comes before
 * every other script. Who may be a stranger here sees nothing until the server has said so. Apple's devices have Apple's font, for which Inter's own settings are wrong.
 */
export const FIRST = `(function(){var c=document.documentElement.classList,t=null,k=null;try{t=localStorage.getItem('ycs.theme');k=localStorage.getItem('ycs.known')}catch(e){}c.toggle('stranger',!k&&/^\\/(sign-in)?$/.test(location.pathname));c.toggle('dark',t==='dark'||t!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches);c.toggle('apple',/Mac|iPhone|iPad/.test(navigator.platform))})()`;

export function applyTheme(theme: Theme = storedTheme()) {
  const dark =
    theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
}

/** Also when the computer changes in the evening. */
export function followTheme() {
  applyTheme();
  const computer = matchMedia('(prefers-color-scheme: dark)');
  const look = () => applyTheme();
  computer.addEventListener('change', look);
  return () => computer.removeEventListener('change', look);
}

export function setTheme(theme: Theme) {
  applyTheme(theme);
  try {
    localStorage.setItem('ycs.theme', theme);
  } catch {
    // until the page is loaded again
  }
}
