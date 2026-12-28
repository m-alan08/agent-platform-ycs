import { contextBridge, ipcRenderer } from 'electron';
import type { AppAis, AppBridge, Dictation } from '@ycs/protocol';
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
} as AppBridge);
