export type Theme = 'dark' | 'light';

export const storedTheme = (): Theme =>
  localStorage.getItem('ycs.theme') === 'light' ? 'light' : 'dark';

export function applyTheme(theme: Theme = storedTheme()) {
  document.documentElement.classList.toggle('dark', theme === 'dark');
}

export function setTheme(theme: Theme) {
  localStorage.setItem('ycs.theme', theme);
  applyTheme(theme);
}
