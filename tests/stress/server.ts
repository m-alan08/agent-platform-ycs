/** The throwaway server of the stress test, in a process of its own: it is measured, and killed. */
import { type AppOptions, createApp } from '../../packages/backend/src/app';
import type { StreamEvent } from '../../packages/protocol/src/index';

export type Told = Pick<StreamEvent, 'seq' | 'type' | 'projectId' | 'entityId'>;
export interface Size {
  /** After the memory was tidied, in bytes. */
  heap: number;
  /** Sockets, timers and whatever else keeps a process busy. */
  handles: number;
  /** Who listens to events: open streams and requests that are held. */
  listeners: number;
}
export type FromServer = { port?: number; events?: Told[]; answer?: number; size?: Size };

const { port, ...options } = JSON.parse(process.argv[2]!) as AppOptions & { port: number };
const app = createApp(options);
const tell = (m: FromServer) => void process.send?.(m);

// What every reader is held against. It goes out at once, so that none of it is kept here.
let events: Told[] = [];
const flush = () => {
  if (events.length) tell({ events });
  events = [];
};
app.bus.subscribe(({ seq, type, projectId, entityId }) =>
  events.push({ seq, type, projectId, entityId }),
);
setInterval(flush, 100);

process.on('message', ({ ask, size }: { ask: number; size: boolean }) => {
  flush();
  if (!size) return tell({ answer: ask });
  globalThis.gc?.();
  tell({
    answer: ask,
    size: {
      heap: process.memoryUsage().heapUsed,
      handles: process.getActiveResourcesInfo().length,
      listeners: app.bus.size,
    },
  });
});
process.on('SIGTERM', () => void app.close().then(() => process.exit(0)));
// Never left behind.
process.on('disconnect', () => process.exit(1));
app.server.listen(port, '127.0.0.1', () => {
  const at = app.server.address();
  tell({ port: typeof at === 'object' && at ? at.port : port });
});
