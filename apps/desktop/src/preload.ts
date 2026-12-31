import { contextBridge, ipcRenderer } from 'electron';
import type { AppAis, AppBridge, AppUpdate, Dictation } from '@ycs/protocol';
import { CALLS } from './bridge';

const version = process.argv.find((a) => a.startsWith('--agentycs='))?.slice(11) ?? '0';
contextBridge.exposeInMainWorld('agentycs', {
  version,
  ...Object.fromEntries(
    CALLS.map((name) => [name, (...args: unknown[]) => ipcRenderer.invoke(name, ...args)]),
  ),
  onChange: (f: (ais: AppAis) => void) => {
    const say = (_: unknown, ais: AppAis) => f(ais);
    ipcRenderer.on('changed', say);
    return () => void ipcRenderer.off('changed', say);
  },
  onDictation: (f: (d: Dictation) => void) => {
    const say = (_: unknown, d: Dictation) => f(d);
    ipcRenderer.on('dictation', say);
    return () => void ipcRenderer.off('dictation', say);
  },
  onUpdate: (f: (u: AppUpdate | null) => void) => {
    const say = (_: unknown, u: AppUpdate | null) => f(u);
    ipcRenderer.on('update', say);
    return () => void ipcRenderer.off('update', say);
  },
} as AppBridge);

// The page learns how its window looks before it is drawn.
if (process.argv.includes('--inset')) {
  let now = 'inset';
  const mark = () => {
    if (!document.documentElement) return false;
    document.documentElement.dataset.window = now;
    return true;
  };
  if (!mark()) {
    const seen = new MutationObserver(() => mark() && seen.disconnect());
    seen.observe(document, { childList: true });
  }
  ipcRenderer.on('window', (_, how: string) => {
    now = how;
    mark();
  });
}
