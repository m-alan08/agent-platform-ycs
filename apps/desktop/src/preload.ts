import { contextBridge, ipcRenderer } from 'electron';
import type { AppAis, AppBridge } from '@ycs/protocol';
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
} as AppBridge);
